/**
 * Chrome 116 以前，连着宿主的 service worker 也会在 30 秒整被回收，靠一张看不见的扩展页替它续命。
 *
 * 116 起 WebSocket 收发消息才会重置 worker 的空闲计时器（Chrome 官方文档「service worker lifecycle」）。
 * Win7 最高只能装 Chrome 109，光靠 20 秒一次的心跳保不住：2026-12-23 用 Chromium 109 实测，
 * 连上后 30.0 秒断开（code 1001）；加上 offscreen 页每 20 秒发一条消息之后，100 秒没断。
 * 客户 Win7 日志里「每段正好连 30.0 秒」就是这个形状。
 *
 * 只在连着的时候开着：断开就关掉，App 没开时不让扩展白白常驻。
 * 失效条件：不再支持 Chrome 116 以前的浏览器（含 Win7）时，删本文件和 offscreenMarkdown.ts 末尾那段。
 */

export const KEEP_ALIVE_PAGE = 'offscreen.html#keepalive';
export const KEEP_ALIVE_MS = 20_000;

export function chromeMajor(userAgent: string): number | null {
  const m = /Chrom(?:e|ium)\/(\d+)/.exec(userAgent);
  return m ? Number(m[1]) : null;
}

/** 109 起才有 offscreen，且从 109 起它发的消息会重置计时器；116 起不需要。 */
export function needsKeepAlivePage(userAgent: string): boolean {
  const major = chromeMajor(userAgent);
  return major !== null && major >= 109 && major < 116;
}

export interface OffscreenApi {
  createDocument(opts: { url: string; reasons: string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
}

/** 开关排成一队：断开又马上重连时，后来的「开」不会被先前还没做完的「关」关掉。 */
export class KeepAlivePage {
  private _queue: Promise<void> = Promise.resolve();

  constructor(private readonly _api: OffscreenApi | undefined, private readonly _userAgent: string) {}

  open(): Promise<void> {
    return this._run((api) => api.createDocument({
      url: KEEP_ALIVE_PAGE,
      reasons: ['DOM_PARSER'],
      justification: 'Convert page HTML to Markdown and keep the local app connection alive on Chrome versions before 116',
    }));
  }

  close(): Promise<void> {
    return this._run((api) => api.closeDocument());
  }

  private _run(step: (api: OffscreenApi) => Promise<void>): Promise<void> {
    const api = this._api;
    if (!api || !needsKeepAlivePage(this._userAgent)) return Promise.resolve();
    // 已经开着 / 本来就没开都会报错，结果就是想要的状态，不算失败。
    this._queue = this._queue.then(() => step(api)).catch(() => {});
    return this._queue;
  }
}
