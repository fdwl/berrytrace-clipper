/** 菜单页上画 pagePanel.ts 的开关和日志。没声明的网页整块不显示。 */
import { clearPanelLog, findPanel, readPanel, setPanelEnabled, type PagePanel, type PanelState, type ScriptingLike } from './pagePanel';

export interface PanelElements {
  root: HTMLElement;
  title: HTMLElement;
  toggle: HTMLInputElement;
  logButton: HTMLElement;
  clearButton: HTMLElement;
  logBox: HTMLElement;
  list: HTMLElement;
  error: HTMLElement;
}

export async function mountPagePanel(scripting: ScriptingLike, tabId: number, el: PanelElements): Promise<void> {
  // 浏览器自带页面、商店页不许注入：按没声明处理。
  const panel: PagePanel | null = await findPanel(scripting, tabId).catch(() => null);
  if (!panel) return;
  el.root.hidden = false;
  el.title.textContent = panel.title;

  const fail = (e: unknown): void => {
    el.error.textContent = String((e as Error)?.message ?? e);
    el.error.hidden = false;
  };
  const render = (state: PanelState): void => {
    el.toggle.checked = state.enabled;
    el.toggle.disabled = false;
    el.list.replaceChildren(...state.log.map((entry) => {
      const item = document.createElement('li');
      const head = document.createElement('small');
      head.textContent = `${new Date(entry.t).toLocaleString()} · ${entry.page}${entry.count > 1 ? ` · ${entry.count} 次` : ''}`;
      item.append(head, document.createTextNode(entry.message));
      return item;
    }));
    if (!state.log.length) el.list.textContent = '没有出错记录';
  };
  const refresh = async (): Promise<void> => {
    el.error.hidden = true;
    render(await readPanel(scripting, tabId, panel));
  };

  el.toggle.addEventListener('change', () => {
    el.toggle.disabled = true;
    setPanelEnabled(scripting, tabId, panel, el.toggle.checked).then(refresh).catch((e) => {
      el.toggle.checked = !el.toggle.checked;
      el.toggle.disabled = false;
      fail(e);
    });
  });
  el.logButton.addEventListener('click', () => {
    el.logBox.hidden = !el.logBox.hidden;
    if (!el.logBox.hidden) refresh().catch(fail);
  });
  el.clearButton.addEventListener('click', () => {
    clearPanelLog(scripting, tabId, panel).then(refresh).catch(fail);
  });
  await refresh().catch(fail);
}
