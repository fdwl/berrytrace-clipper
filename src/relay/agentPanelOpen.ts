/**
 * 打开「Agent 对话框」：有浏览器右侧栏就用右侧栏，没有就开一个贴着浏览器右边的小窗口。
 *
 * `chrome.sidePanel.open` 是 Chrome 116 才有的，Windows 7 最高只能装 Chrome 109。
 *
 * 失效条件：manifest 的 minimum_chrome_version 提到 116 及以上后，删掉小窗口分支。
 */

export const PANEL_PAGE = 'agent-panel.html';
/** 小窗口里的对话页靠这个参数知道自己不在右侧栏里（「当前页」要去普通窗口找）。 */
export const PANEL_WINDOW_QUERY = '?window=1';
const PANEL_WIDTH = 420;
const WINDOW_KEY = 'btAgentPanelWindowId';

interface WindowLike { id?: number; left?: number; top?: number; width?: number; height?: number }

export interface PanelChrome {
  sidePanel?: {
    setOptions?(o: { path: string; enabled: boolean }): Promise<void>;
    open?(o: { tabId: number }): Promise<void>;
  };
  runtime: { getURL(path: string): string };
  /** 记住小窗口号。按网址去查扩展自己的页面查不到（没有 tabs 权限，实测 Chromium 109）。 */
  storage: { session: { get(key: string): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void> } };
  windows: {
    getLastFocused(q: { windowTypes: ['normal'] }): Promise<WindowLike>;
    create(o: { url: string; type: 'popup'; width: number; height?: number; left?: number; top?: number }): Promise<{ id?: number } | undefined>;
    update(id: number, o: { focused: boolean }): Promise<unknown>;
  };
}

export function hasSidePanel(c: Pick<PanelChrome, 'sidePanel'>): boolean {
  return typeof c.sidePanel?.open === 'function';
}

export async function openAgentPanel(c: PanelChrome, tabId: number): Promise<void> {
  if (hasSidePanel(c)) {
    // 不带 tabId：对所有标签页生效。只对当前标签设的话，换到别的页面侧栏就会回到默认的剪藏面板
    // （side-panel.html），在新页面上提示「This page cannot be clipped.」。
    await c.sidePanel!.setOptions!({ path: PANEL_PAGE, enabled: true });
    await c.sidePanel!.open!({ tabId });
    return;
  }
  const openedId = (await c.storage.session.get(WINDOW_KEY))[WINDOW_KEY];
  // 窗口已经被用户关掉时 update 会报错，接着开新的。
  if (typeof openedId === 'number' && await c.windows.update(openedId, { focused: true }).then(() => true, () => false)) return;
  const win = await c.windows.getLastFocused({ windowTypes: ['normal'] });
  const left = win.left != null && win.width != null ? Math.max(0, win.left + win.width - PANEL_WIDTH) : undefined;
  const created = await c.windows.create({ url: c.runtime.getURL(PANEL_PAGE) + PANEL_WINDOW_QUERY, type: 'popup', width: PANEL_WIDTH, height: win.height, left, top: win.top });
  if (created?.id != null) await c.storage.session.set({ [WINDOW_KEY]: created.id });
}
