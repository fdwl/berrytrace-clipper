// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { PANEL_ATTR, type ScriptingLike } from './pagePanel';
import { mountPagePanel } from './pagePanelView';

/** 把注入函数直接在本页跑，等于「网页里执行」。 */
const scripting: ScriptingLike = {
  async executeScript({ func, args }) {
    return [{ frameId: 0, result: await (func as (...a: unknown[]) => unknown)(...(args ?? [])) }];
  },
};

function elements() {
  const make = <T extends HTMLElement>(tag = 'div') => document.createElement(tag) as T;
  const el = { root: make(), title: make(), toggle: make<HTMLInputElement>('input'), logButton: make(), clearButton: make(), logBox: make(), list: make(), error: make() };
  el.root.hidden = el.logBox.hidden = el.error.hidden = true;
  return el;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('网页自带的开关和日志', () => {
  it('网页没声明就整块不显示', async () => {
    document.documentElement.removeAttribute(PANEL_ATTR);
    const el = elements();
    await mountPagePanel(scripting, 1, el);
    expect(el.root.hidden).toBe(true);
  });

  it('声明了就读状态、能关、能看和清日志', async () => {
    document.documentElement.setAttribute(PANEL_ATTR, JSON.stringify({ tool: 't', title: '网页辅助' }));
    let enabled = true;
    let log = [{ t: 1, page: '姓名', message: '查不到', count: 2 }];
    const run = vi.fn(async (_tool: string, a: { action: string; enabled?: boolean }) => {
      if (a.action === 'set') enabled = a.enabled === true;
      if (a.action === 'clear') log = [];
      return { enabled, log };
    });
    (window as unknown as Record<string, unknown>).berrytracePageTool = run;
    const el = elements();
    await mountPagePanel(scripting, 1, el);
    expect(el.root.hidden).toBe(false);
    expect(el.title.textContent).toBe('网页辅助');
    expect(el.toggle.checked).toBe(true);
    expect(el.list.textContent).toContain('查不到');

    el.toggle.checked = false;
    el.toggle.dispatchEvent(new Event('change'));
    await settle();
    expect(run).toHaveBeenCalledWith('t', { action: 'set', enabled: false });
    expect(enabled).toBe(false);

    el.clearButton.click();
    await settle();
    expect(el.list.textContent).toBe('没有出错记录');
  });

  it('客户端报错照实显示', async () => {
    document.documentElement.setAttribute(PANEL_ATTR, JSON.stringify({ tool: 't' }));
    (window as unknown as Record<string, unknown>).berrytracePageTool = async () => { throw new Error('没有授权'); };
    const el = elements();
    await mountPagePanel(scripting, 1, el);
    expect(el.error.textContent).toBe('没有授权');
  });
});
