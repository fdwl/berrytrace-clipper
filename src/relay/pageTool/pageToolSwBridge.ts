/**
 * 网页调插件工具 · service worker 这一跳：页面转发脚本 ↔ 这里 ↔ 中继 ↔ 宿主 `berrytrace.pageTool.call`。
 *
 * 不设超时：插件查数据慢就等，判失败只看连接断开 / 宿主回错（李博 2026-10-22「等待就是等待」）。
 * NO_DEADLINE 是 setTimeout 能接受的最大值（约 24 天），因为 sendToHost 的第三个参数必须是数。
 * 失效条件：sendToHost 支持「不设超时」之后，改成那个写法并删 NO_DEADLINE。
 */
import type { HostChannel } from '../recordSwBridge';
import {
  PAGE_TOOL_FRAME_LOADED,
  PAGE_TOOL_HOST_LOADED,
  PAGE_TOOL_HOST_METHOD,
  PAGE_TOOL_SW_MESSAGE,
  buildHostCall,
  injectTarget,
  shouldReportLoaded,
} from './pageToolCore';

const NO_DEADLINE = 2_147_483_647;
let channel: HostChannel | null = null;

export function rebindPageToolChannel(ch: HostChannel): void {
  channel = ch;
}

// ── 持续授权的标签（宿主 bridge 带 persist）：加载完就报宿主 ──────────────
// 存 chrome.storage.session：service worker 随时会被回收，内存里的集合会丢；浏览器关了就清，和宿主授权同寿命。
const WATCH_KEY = 'berrytracePageToolWatched';
type SessionArea = { get(k: string): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> };
const sessionArea = (): SessionArea | null => ((chrome.storage as unknown as { session?: SessionArea })?.session ?? null);
let memWatched = new Set<number>();

async function loadWatched(): Promise<Set<number>> {
  const area = sessionArea();
  if (!area) return memWatched;
  const v = (await area.get(WATCH_KEY))[WATCH_KEY];
  return new Set(Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []);
}

async function saveWatched(s: Set<number>): Promise<void> {
  memWatched = s;
  const area = sessionArea();
  if (area) await area.set({ [WATCH_KEY]: [...s] });
}

async function setWatched(tabId: number, on: boolean): Promise<void> {
  const s = await loadWatched();
  if (on === s.has(tabId)) return;
  if (on) s.add(tabId); else s.delete(tabId);
  await saveWatched(s);
}

function reportLoaded(tabId: number, url: string): void {
  const ch = channel;
  if (!ch) return;
  ch.sendToHost(PAGE_TOOL_HOST_LOADED, [{ tabId, url }], NO_DEADLINE)
    .catch((e: Error) => console.warn('[pageTool] 报加载完失败', String(e?.message ?? e)));
}

/**
 * 宿主让往标签注入转发脚本（重复注入安全：脚本顶上有安装标记）。
 * frameId：只注入那个 iframe；allFrames：整标签所有 frame；watch：之后这个标签每次加载完都报宿主。
 * 回 `frames: true` 告诉宿主这一版认得这些参数（1.7.6 起）。
 */
export async function injectPageToolScript(tabId: number, opts: { frameId?: number; allFrames?: boolean; watch?: boolean } = {}): Promise<{ ok: true; frames: true }> {
  if (opts.watch) await setWatched(tabId, true);
  await chrome.scripting.executeScript({ target: injectTarget(tabId, opts), files: ['relay-page-tool.js'] });
  return { ok: true, frames: true };
}

/** 在 service worker 顶层同步调。 */
export function installPageToolSwBridge(ch: HostChannel): void {
  channel = ch;
  chrome.runtime.onMessage.addListener((msg: { type?: string; tool?: unknown; args?: unknown }, sender, sendResponse) => {
    if (msg?.type === PAGE_TOOL_FRAME_LOADED) {
      const tabId = sender.tab?.id;
      if (typeof tabId === 'number') {
        void loadWatched().then((s) => { if (s.has(tabId)) reportLoaded(tabId, sender.tab?.url ?? ''); });
      }
      return undefined;
    }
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
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status !== 'complete') return;
    void loadWatched().then((s) => { if (shouldReportLoaded(s, tabId, info.status)) reportLoaded(tabId, tab.url ?? ''); });
  });
  chrome.tabs.onRemoved.addListener((tabId) => { void setWatched(tabId, false); });
}
