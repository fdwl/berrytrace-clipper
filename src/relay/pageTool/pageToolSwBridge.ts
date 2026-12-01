/**
 * 网页调插件工具 · service worker 这一跳：页面转发脚本 ↔ 这里 ↔ 中继 ↔ 宿主 `berrytrace.pageTool.call`。
 *
 * 不设超时：插件查数据慢就等，判失败只看连接断开 / 宿主回错（李博 2026-10-22「等待就是等待」）。
 * NO_DEADLINE 是 setTimeout 能接受的最大值（约 24 天），因为 sendToHost 的第三个参数必须是数。
 * 失效条件：sendToHost 支持「不设超时」之后，改成那个写法并删 NO_DEADLINE。
 */
import type { HostChannel } from '../recordSwBridge';
import { PAGE_TOOL_HOST_METHOD, PAGE_TOOL_SW_MESSAGE, buildHostCall } from './pageToolCore';

const NO_DEADLINE = 2_147_483_647;
let channel: HostChannel | null = null;

export function rebindPageToolChannel(ch: HostChannel): void {
  channel = ch;
}

/** 宿主让往某个标签注入转发脚本（重复注入安全：脚本顶上有安装标记）。 */
export async function injectPageToolScript(tabId: number): Promise<{ ok: true }> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['relay-page-tool.js'] });
  return { ok: true };
}

/** 在 service worker 顶层同步调。 */
export function installPageToolSwBridge(ch: HostChannel): void {
  channel = ch;
  chrome.runtime.onMessage.addListener((msg: { type?: string; tool?: unknown; args?: unknown }, sender, sendResponse) => {
    if (msg?.type !== PAGE_TOOL_SW_MESSAGE) return undefined;
    const call = buildHostCall(msg, sender);
    if (!call.ok) { sendResponse({ ok: false, error: call.error }); return undefined; }
    const ch2 = channel;
    if (!ch2) { sendResponse({ ok: false, error: 'NOT_CONNECTED: 扩展还没连上客户端' }); return undefined; }
    ch2.sendToHost(PAGE_TOOL_HOST_METHOD, [call.params], NO_DEADLINE)
      .then((value) => sendResponse({ ok: true, value }))
      .catch((e: Error) => {
        const m = String(e?.message ?? e);
        sendResponse({ ok: false, error: m.startsWith('RELAY_NOT_CONNECTED') ? 'NOT_CONNECTED: 扩展没连上客户端' : m });
      });
    return true;
  });
}
