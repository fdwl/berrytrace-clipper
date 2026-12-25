/**
 * berrytrace.pageEval 的执行：在标签页的主世界里跑一段宿主发来的 JS 字符串，等它（含 Promise）出结果。
 *
 * 三条路，调用方不用选（李博 2026-12-07：默认 eval，失败了插件自己换，外面不多一个参数）：
 *   1. eval：`chrome.scripting.executeScript` 注入一个函数，函数里间接 eval。语义和调试器的
 *      Runtime.evaluate 一样，任何 Chrome 都能用。但页面的 CSP 不带 'unsafe-eval'（或开了 Trusted Types）时，
 *      eval 当场被拦（2026-12-07 无头 Chromium 149 实测，报 EvalError … 'unsafe-eval' is not an allowed source）。
 *   2. userScripts：`chrome.userScripts.execute` 把字符串当脚本注入主世界，不受页面 CSP 管（同日实测）。
 *      要 Chrome 135+，而且用户要在扩展详情页打开「允许用户脚本」，开着才走这条。
 *   3. interp：开关没开时，往主世界注入扩展自带的 JS 解释器执行（见 interpRun.ts）。
 *      用户什么都不用设置（李博 2026-12-25：不能让用户去开开关）。
 *
 * 换路的判据是**先探再跑**：eval 那一路先在页面里求值 `'0'`，被拦就整段不跑用户代码、直接回 evalBlocked。
 * 不拿「用户代码报了 EvalError」当判据 —— 用户代码自己里面调 eval 报错时，前半段可能已经点过按钮，换路重跑会做两遍。
 *
 * userScripts 那一路的两个实测性质（同日 Chromium 149）决定了下面的包法：
 *   - 结果会等 Promise 落定；取的是整段脚本的完成值（`var a=1; a+41` 得 42）。
 *   - 脚本抛错、Promise 被拒、语法错，一律只回 `result: null`，没有错误原文。
 * 所以先按「表达式」包一层自己抓错（拿得到值和错误原文）；那一层不认（得 null）说明代码不是单个表达式，
 * 再按「语句」包：try/catch 保住完成值和同步错误，finally 打一个标记，跑完回读标记分辨「真得 null」和「没跑起来」。
 * 语句形式下 Promise 被拒只能得到 null（拿不到原文），已如实写在返回的 note 里。
 */

import { INTERP_GLOBAL } from './interpName';

export type PageEvalVia = 'eval' | 'userScripts' | 'interp';

/** webpack 里 interpEntry 的产物名。 */
const INTERP_FILE = 'relay-interp.js';

export interface PageEvalResult {
  ok: boolean;
  value?: unknown;
  error?: string;
  /** 走的是哪条路。宿主只看 ok/value/error 就够用；这个字段给日志和排查。 */
  via?: PageEvalVia;
  /** 页面禁了 eval（这次走的是备用执行方式）。 */
  evalBlocked?: boolean;
  userScriptsAvailable?: boolean;
  note?: string;
}

export interface PageEvalTarget {
  tabId: number;
  frameIds?: number[];
}

/** 用到的那几个 chrome 接口，测试里换成假的。 */
export interface PageEvalDeps {
  executeScript(opts: {
    target: PageEvalTarget;
    world: 'MAIN';
    args: [string];
    func: (code: string) => unknown;
  }): Promise<Array<{ result?: unknown }>>;
  /** 用扩展自带的解释器在主世界执行。 */
  interpExecute(target: PageEvalTarget, code: string): Promise<Array<{ result?: unknown }>>;
  /** 没有（API 不存在、开关没开）就传 undefined。 */
  userScriptsExecute?: (opts: {
    target: PageEvalTarget;
    world: 'MAIN';
    js: Array<{ code: string }>;
  }) => Promise<Array<{ result?: unknown; error?: string }>>;
}

/** 被注入页面的函数。🔴 不能写 async/await：tsconfig target es6 会编译出引用外部 __awaiter 的代码，注入页面后找不到（2026-11-12 实测）。 */
export function evalInPage(c: string): unknown {
  const fail = (e: any) => ({ ok: false, error: String((e && (e.stack || e.message)) || e) });
  try {
    (0, eval)('0');
  } catch (e: any) {
    return { ok: false, evalBlocked: true, error: String((e && e.message) || e) };
  }
  try {
    // 间接 eval：在全局作用域求值，和调试器的 Runtime.evaluate 同一个语义
    return Promise.resolve((0, eval)(c)).then(
      (v: unknown) => ({ ok: true, value: v === undefined ? null : JSON.parse(JSON.stringify(v)) }),
      fail,
    );
  } catch (e: any) {
    return fail(e);
  }
}

const ERR = "function(e){return String((e&&(e.stack||e.message))||e)}";

/** 表达式形式：值和错误都在页面里抓好，回一个固定形状的对象。代码不是单个表达式时整段语法错，什么都不会执行。 */
export function wrapAsExpression(code: string): string {
  return `(function(){var __btErr=${ERR};try{return Promise.resolve((\n${code}\n)).then(function(v){return {__btPageEval:1,ok:true,value:v===undefined?null:JSON.parse(JSON.stringify(v))}},function(e){return {__btPageEval:1,ok:false,error:__btErr(e)}})}catch(e){return {__btPageEval:1,ok:false,error:__btErr(e)}}})()`;
}

/** 语句形式：try 块的完成值就是整段的完成值；finally 写标记，回读它分辨「没跑起来（语法错）」。 */
export function wrapAsStatements(code: string, mark: string): string {
  return `try{\n${code}\n}catch(__btE){({__btPageEvalError:String((__btE&&(__btE.stack||__btE.message))||__btE)})}finally{window.__btPageEvalMark=${JSON.stringify(mark)}}`;
}

function isWrapped(v: unknown): v is { __btPageEval: 1; ok: boolean; value?: unknown; error?: string } {
  return !!v && typeof v === 'object' && (v as { __btPageEval?: unknown }).__btPageEval === 1;
}

async function runViaUserScripts(
  run: NonNullable<PageEvalDeps['userScriptsExecute']>,
  target: PageEvalTarget,
  code: string,
  mark: string,
): Promise<PageEvalResult> {
  const first = (await run({ target, world: 'MAIN', js: [{ code: wrapAsExpression(code) }] }))[0];
  if (first?.error) return { ok: false, error: first.error, via: 'userScripts' };
  const r = first?.result;
  if (isWrapped(r)) return r.ok ? { ok: true, value: r.value, via: 'userScripts' } : { ok: false, error: r.error, via: 'userScripts' };

  const second = (await run({ target, world: 'MAIN', js: [{ code: wrapAsStatements(code, mark) }] }))[0];
  if (second?.error) return { ok: false, error: second.error, via: 'userScripts' };
  const v = second?.result;
  if (v && typeof v === 'object' && '__btPageEvalError' in (v as object)) {
    return { ok: false, error: String((v as { __btPageEvalError: unknown }).__btPageEvalError), via: 'userScripts' };
  }
  if (v === null || v === undefined) {
    const check = (await run({ target, world: 'MAIN', js: [{ code: `window.__btPageEvalMark===${JSON.stringify(mark)}` }] }))[0];
    if (check?.result !== true) {
      return { ok: false, error: '脚本没有执行（多半是语法错误；备用执行方式拿不到浏览器的原始报错）', via: 'userScripts' };
    }
    return { ok: true, value: null, via: 'userScripts', note: '多条语句的写法下，返回的 Promise 被拒绝也会得到 null' };
  }
  return { ok: true, value: v, via: 'userScripts' };
}

export async function runPageEval(deps: PageEvalDeps, target: PageEvalTarget, code: string): Promise<PageEvalResult> {
  const [injected] = await deps.executeScript({ target, world: 'MAIN', args: [code], func: evalInPage });
  const r = (injected?.result ?? { ok: false, error: 'executeScript 没有返回' }) as PageEvalResult;
  if (!r.evalBlocked) return { ...r, via: 'eval' };

  if (!deps.userScriptsExecute) {
    try {
      const [hit] = await deps.interpExecute(target, code);
      const out = (hit?.result ?? { ok: false, error: '解释器没有返回' }) as PageEvalResult;
      return { ...out, via: 'interp', evalBlocked: true, userScriptsAvailable: false };
    } catch (e) {
      return { ok: false, evalBlocked: true, userScriptsAvailable: false, via: 'interp', error: String((e as Error)?.message ?? e) };
    }
  }
  const mark = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    return { ...(await runViaUserScripts(deps.userScriptsExecute, target, code, mark)), evalBlocked: true, userScriptsAvailable: true };
  } catch (e) {
    return { ok: false, evalBlocked: true, userScriptsAvailable: true, via: 'userScripts', error: String((e as Error)?.message ?? e) };
  }
}

/** 从真实的 chrome 对象取依赖。userScripts 开关没开时 chrome.userScripts 是 undefined。 */
export function chromePageEvalDeps(): PageEvalDeps {
  const us = (chrome as unknown as { userScripts?: { execute?: PageEvalDeps['userScriptsExecute'] } }).userScripts;
  return {
    executeScript: (opts) => chrome.scripting.executeScript(opts as never) as unknown as Promise<Array<{ result?: unknown }>>,
    interpExecute: async (target, code) => {
      await chrome.scripting.executeScript({ target, world: 'MAIN', files: [INTERP_FILE] });
      return chrome.scripting.executeScript({
        target,
        world: 'MAIN',
        args: [code, INTERP_GLOBAL],
        // 会被序列化后注入页面，不能引用外部变量
        func: (c: string, name: string) => (window as unknown as Record<string, (c: string) => unknown>)[name](c),
      }) as unknown as Promise<Array<{ result?: unknown }>>;
    },
    userScriptsExecute: us && typeof us.execute === 'function' ? (opts) => us.execute!(opts) : undefined,
  };
}

/** berrytrace.env 用：现在能不能走备用路。 */
export function userScriptsAvailable(): boolean {
  const us = (chrome as unknown as { userScripts?: { execute?: unknown } }).userScripts;
  return !!us && typeof us.execute === 'function';
}
