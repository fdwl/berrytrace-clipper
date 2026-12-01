/**
 * 网页调插件工具 · 纯判定（service worker 这一跳要做的事，拆出来好测）。
 * 宿主那头：宿主仓 electron/services/page-tool-bridge.ts（方法名两边必须一字不差）。
 */
export const PAGE_TOOL_MSG_SOURCE = 'berrytrace-page-tool';
export const PAGE_TOOL_SW_MESSAGE = 'berrytrace-page-tool-call';
export const PAGE_TOOL_HOST_METHOD = 'berrytrace.pageTool.call';

export interface PageToolSender {
  tab?: { id?: number };
  frameId?: number;
  origin?: string;
  url?: string;
}

/**
 * 把页面发来的一次调用变成给宿主的参数。tabId / origin 只取 sender（浏览器给的），不信页面报的。
 * 只认顶层页面（frameId 0）：转发脚本只注入顶层，iframe 里来的消息不该出现。
 */
export function buildHostCall(msg: { tool?: unknown; args?: unknown }, sender: PageToolSender):
  { ok: true; params: { tabId: number; origin: string; tool: string; args: Record<string, unknown> } } | { ok: false; error: string } {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') return { ok: false, error: '不是从标签页里发来的' };
  if (sender.frameId !== undefined && sender.frameId !== 0) return { ok: false, error: '只接受顶层页面的调用' };
  let origin = sender.origin ?? '';
  if (!origin && sender.url) {
    try { origin = new URL(sender.url).origin; } catch { origin = ''; }
  }
  if (!/^https?:\/\//.test(origin)) return { ok: false, error: `页面来源不是网页：${origin || '未知'}` };
  if (typeof msg.tool !== 'string' || !msg.tool) return { ok: false, error: '要工具名' };
  const args = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args) ? (msg.args as Record<string, unknown>) : {};
  return { ok: true, params: { tabId, origin, tool: msg.tool, args } };
}
