/**
 * 网页调插件工具 · 纯判定（service worker 这一跳要做的事，拆出来好测）。
 * 宿主那头：宿主仓 electron/services/page-tool-bridge.ts（方法名两边必须一字不差）。
 */
export const PAGE_TOOL_MSG_SOURCE = 'berrytrace-page-tool';
export const PAGE_TOOL_SW_MESSAGE = 'berrytrace-page-tool-call';
export const PAGE_TOOL_HOST_METHOD = 'berrytrace.pageTool.call';
/** 隔离世界脚本报：本页里某个 iframe 加载完了（换页、刷新、新插进来的）。 */
export const PAGE_TOOL_FRAME_LOADED = 'berrytrace-page-tool-frame-loaded';
/** 报给宿主：持续授权的标签里顶层或 iframe 加载完了，宿主据此重装帮手和 setup。 */
export const PAGE_TOOL_HOST_LOADED = 'berrytrace.pageTool.loaded';

export interface PageToolSender {
  tab?: { id?: number };
  frameId?: number;
  origin?: string;
  url?: string;
}

/**
 * 把页面发来的一次调用变成给宿主的参数。tabId / origin / frameId 只取 sender（浏览器给的），不信页面报的。
 * 顶层和 iframe 都收：origin 是发起那个 frame 自己的来源，宿主按它核授权（顶层和各 iframe 各授各的）。
 */
export function buildHostCall(msg: { tool?: unknown; args?: unknown }, sender: PageToolSender):
  { ok: true; params: { tabId: number; frameId: number; origin: string; tool: string; args: Record<string, unknown> } } | { ok: false; error: string } {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') return { ok: false, error: '不是从标签页里发来的' };
  let origin = sender.origin ?? '';
  if (!origin && sender.url) {
    try { origin = new URL(sender.url).origin; } catch { origin = ''; }
  }
  if (!/^https?:\/\//.test(origin)) return { ok: false, error: `页面来源不是网页：${origin || '未知'}` };
  if (typeof msg.tool !== 'string' || !msg.tool) return { ok: false, error: '要工具名' };
  const args = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args) ? (msg.args as Record<string, unknown>) : {};
  return { ok: true, params: { tabId, frameId: sender.frameId ?? 0, origin, tool: msg.tool, args } };
}

/** pageToolInject 的参数：给 frameId 只注入那个 frame，allFrames 注入整标签，都不给 = 顶层。 */
export function injectTarget(tabId: number, opts: { frameId?: number; allFrames?: boolean }):
  { tabId: number; frameIds?: number[]; allFrames?: boolean } {
  if (opts.allFrames) return { tabId, allFrames: true };
  if (typeof opts.frameId === 'number') return { tabId, frameIds: [opts.frameId] };
  return { tabId };
}

/** 标签更新事件里，哪一次该报「加载完了」：被盯着的标签、状态变成 complete。 */
export function shouldReportLoaded(watched: ReadonlySet<number>, tabId: number, changeStatus: string | undefined): boolean {
  return changeStatus === 'complete' && watched.has(tabId);
}
