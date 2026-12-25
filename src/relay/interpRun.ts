/**
 * 用解释器执行一段宿主发来的 JS 字符串：页面禁了 eval（CSP 不带 unsafe-eval、Trusted Types）时的执行方式。
 *
 * sval 自己解析语法树、逐节点执行，不调 eval / new Function，所以页面的 CSP 管不到它，
 * 也不需要用户打开任何开关。它跑在页面主世界，能读到页面自己的全局变量。
 */
import Sval from 'sval';

export interface InterpResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

const RESULT = '__btResult';

/**
 * 解释器的 run 没有返回值：把末尾那条表达式语句改写成往 exports 里赋值，拿到和 eval 一样的完成值。
 * 末尾是 if / try 这类语句时拿不到值（得 null）。
 */
function captureCompletion(interpreter: Sval, code: string): string {
  const body = (interpreter.parse(code) as unknown as {
    body: Array<{ type: string; start: number; end: number; expression?: { start: number; end: number } }>;
  }).body;
  const last = body[body.length - 1];
  if (!last?.expression || last.type !== 'ExpressionStatement') return code;
  // 语句范围包含表达式外面的括号，只去掉结尾分号就是完整表达式。
  const expr = code.slice(last.start, last.end).replace(/;\s*$/, '');
  return `${code.slice(0, last.start)}\n;exports.${RESULT} = (\n${expr}\n);${code.slice(last.end)}`;
}

export function runInterpreted(code: string): Promise<InterpResult> {
  const fail = (e: any): InterpResult => ({ ok: false, error: String((e && (e.message ? `${e.name}: ${e.message}` : e)) || e) });
  try {
    // sandBox:false —— 要操作的就是真实页面的 window / document
    const interpreter = new Sval({ ecmaVer: 'latest', sourceType: 'script', sandBox: false });
    interpreter.run(captureCompletion(interpreter, code));
    return Promise.resolve((interpreter.exports as Record<string, unknown>)[RESULT]).then(
      (v) => ({ ok: true, value: v === undefined ? null : JSON.parse(JSON.stringify(v)) }),
      fail,
    ).catch(fail);
  } catch (e) {
    return Promise.resolve(fail(e));
  }
}
