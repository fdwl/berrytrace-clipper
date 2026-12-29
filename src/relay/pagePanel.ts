/**
 * 菜单页里「当前网页自带的开关和日志」。通用件，不认识任何业务。
 *
 * 网页上的脚本在 <html> 上写 `data-berrytrace-panel='{"tool":"…","title":"…"}'`，菜单页就显示
 * 一个开关和日志入口，读写都经页面里的 `window.berrytracePageTool(tool, {action})`：
 *   action=state → {enabled, log:[{t,page,message,count}]}；set {enabled}；clear。
 * 没声明的网页什么都不显示。调的是页面自己就能调的函数，菜单页不给它加任何权限。
 */

export const PANEL_ATTR = 'data-berrytrace-panel';

export interface PagePanel {
  frameId: number;
  tool: string;
  title: string;
}

export interface PanelEntry {
  t: number;
  page: string;
  message: string;
  count: number;
}

export interface PanelState {
  enabled: boolean;
  log: PanelEntry[];
}

export interface ScriptingLike {
  executeScript(injection: {
    target: { tabId: number; allFrames?: boolean; frameIds?: number[] };
    world?: 'MAIN';
    func: (...args: never[]) => unknown;
    args?: unknown[];
  }): Promise<Array<{ frameId: number; result?: unknown }>>;
}

/** 一个页面有几个框架都声明时取第一个：它们是同一个插件的同一份开关。 */
export async function findPanel(scripting: ScriptingLike, tabId: number): Promise<PagePanel | null> {
  const results = await scripting.executeScript({
    target: { tabId, allFrames: true },
    func: ((attr: string) => document.documentElement.getAttribute(attr)) as never,
    args: [PANEL_ATTR],
  });
  for (const { frameId, result } of results) {
    if (typeof result !== 'string') continue;
    try {
      const { tool, title } = JSON.parse(result) as { tool?: unknown; title?: unknown };
      if (typeof tool === 'string' && tool) return { frameId, tool, title: typeof title === 'string' && title ? title : tool };
    } catch { /* 页面写的不是 JSON：当作没声明 */ }
  }
  return null;
}

async function call(scripting: ScriptingLike, tabId: number, panel: PagePanel, args: Record<string, unknown>): Promise<unknown> {
  const [first] = await scripting.executeScript({
    target: { tabId, frameIds: [panel.frameId] },
    world: 'MAIN',
    // 这个函数整段送进页面里跑，不能引用外面的东西。
    func: (async (tool: string, input: unknown) => {
      const run = (window as unknown as { berrytracePageTool?: (t: string, a: unknown) => Promise<unknown> }).berrytracePageTool;
      if (typeof run !== 'function') return { error: '这个网页还没连上莓莓印记客户端' };
      try {
        return { value: await run(tool, input) };
      } catch (e) {
        return { error: String((e as Error)?.message ?? e) };
      }
    }) as never,
    args: [panel.tool, args],
  });
  const out = first?.result as { value?: unknown; error?: string } | undefined;
  if (!out) throw new Error('网页没有应答');
  if (out.error) throw new Error(out.error);
  return out.value;
}

export async function readPanel(scripting: ScriptingLike, tabId: number, panel: PagePanel): Promise<PanelState> {
  const value = await call(scripting, tabId, panel, { action: 'state' }) as Partial<PanelState> | undefined;
  if (typeof value?.enabled !== 'boolean') throw new Error('客户端里的功能版本旧了，更新后才能在这里开关');
  return { enabled: value.enabled, log: Array.isArray(value.log) ? value.log : [] };
}

export async function setPanelEnabled(scripting: ScriptingLike, tabId: number, panel: PagePanel, enabled: boolean): Promise<void> {
  await call(scripting, tabId, panel, { action: 'set', enabled });
}

export async function clearPanelLog(scripting: ScriptingLike, tabId: number, panel: PagePanel): Promise<void> {
  await call(scripting, tabId, panel, { action: 'clear' });
}
