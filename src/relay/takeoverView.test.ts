// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { captureTabView, dispatchPageInput } from './takeoverView';

describe('captureTabView', () => {
  const deps = (o: { active?: boolean[]; state?: string } = {}) => {
    const active = [...(o.active ?? [true, true])];
    return {
      tabs: {
        get: vi.fn(async () => ({ active: active.shift(), windowId: 4 })),
        captureVisibleTab: vi.fn(async () => 'data:image/jpeg;base64,QUJD'),
      },
      windows: { get: vi.fn(async () => ({ state: o.state ?? 'normal' })) },
      scripting: { executeScript: vi.fn(async () => [{ result: { w: 1280, h: 720, sx: 0, sy: 300 } }]) },
    };
  };

  it('前台标签 ⇒ 回去掉前缀的 base64 和视口尺寸、滚动量', async () => {
    const d = deps();
    expect(await captureTabView(d, 9, { quality: 50 })).toEqual({ ok: true, data: 'QUJD', width: 1280, height: 720, scrollX: 0, scrollY: 300 });
    expect(d.tabs.captureVisibleTab).toHaveBeenCalledWith(4, { format: 'jpeg', quality: 50 });
  });

  it('标签不在前台 ⇒ not_active，不截（截了就是别的标签的画面）', async () => {
    const d = deps({ active: [false] });
    expect(await captureTabView(d, 9)).toEqual({ ok: false, reason: 'not_active' });
    expect(d.tabs.captureVisibleTab).not.toHaveBeenCalled();
  });

  it('截图途中用户切走了标签 ⇒ 这一帧作废', async () => {
    const d = deps({ active: [true, false] });
    expect(await captureTabView(d, 9)).toEqual({ ok: false, reason: 'not_active' });
  });

  it('窗口最小化 ⇒ minimized', async () => {
    expect(await captureTabView(deps({ state: 'minimized' }), 9)).toEqual({ ok: false, reason: 'minimized' });
  });

  it('给了 maxWidth 才缩图', async () => {
    const shrink = vi.fn(async () => 'data:image/jpeg;base64,U01BTEw=');
    expect((await captureTabView({ ...deps(), shrink }, 9)) as { data: string }).toMatchObject({ data: 'QUJD' });
    expect(shrink).not.toHaveBeenCalled();
    expect((await captureTabView({ ...deps(), shrink }, 9, { maxWidth: 800 })) as { data: string }).toMatchObject({ data: 'U01BTEw=' });
  });
});

/** 假 scripting：每个 frameId 对应一份 jsdom 文档，func 真的在那份文档上跑（同 chrome 的注入语义：只传 args）。 */
function fakeTab(frames: Record<number, { win: Window & typeof globalThis; path?: number[] }>) {
  const calls: number[] = [];
  return {
    calls,
    async executeScript(inj: { target: { frameIds?: number[]; allFrames?: boolean }; func: (...a: any[]) => unknown; args?: unknown[] }) {
      if (inj.target.allFrames) {
        return Object.entries(frames).map(([id, f]) => ({ frameId: Number(id), result: { url: '', name: '', depth: (f.path ?? []).length, path: f.path ?? [] } }));
      }
      const id = inj.target.frameIds?.[0] ?? 0;
      calls.push(id);
      const f = frames[id];
      // 注入的函数只用全局的 window/document：临时换成这一帧的
      const g = globalThis as any;
      const saved = { window: g.window, document: g.document, getComputedStyle: g.getComputedStyle };
      g.window = f.win; g.document = f.win.document; g.getComputedStyle = f.win.getComputedStyle.bind(f.win);
      try { return [{ frameId: id, result: inj.func(...(inj.args ?? [])) }]; } finally { Object.assign(g, saved); }
    },
  };
}

describe('dispatchPageInput', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('点在输入框上 ⇒ mousedown/mouseup/click 都发到它，并让它获得焦点', async () => {
    document.body.innerHTML = '<form><input id="u"></form>';
    const input = document.getElementById('u') as HTMLInputElement;
    const seen: string[] = [];
    for (const t of ['mousedown', 'mouseup', 'click']) input.addEventListener(t, () => seen.push(t));
    document.elementFromPoint = () => input;
    const tab = fakeTab({ 0: { win: window } });
    await dispatchPageInput(tab, 1, { type: 'mousePressed', x: 10, y: 10, button: 'left' });
    const r = await dispatchPageInput(tab, 1, { type: 'mouseReleased', x: 10, y: 10, button: 'left' });
    expect(seen).toEqual(['mousedown', 'mouseup', 'click']);
    expect(document.activeElement).toBe(input);
    expect(r).toEqual({ frameId: 0, target: 'input' });
  });

  it('键入：execCommand 不可用时改 value 并发 input 事件（框架才认得）', async () => {
    document.body.innerHTML = '<input id="u" value="ab">';
    const input = document.getElementById('u') as HTMLInputElement;
    input.focus(); input.setSelectionRange(2, 2);
    document.execCommand = () => false;
    let inputs = 0;
    input.addEventListener('input', () => inputs++);
    const tab = fakeTab({ 0: { win: window } });
    await dispatchPageInput(tab, 1, { type: 'insertText', text: 'cd' });
    expect(input.value).toBe('abcd');
    await dispatchPageInput(tab, 1, { type: 'key', key: 'Backspace' });
    expect(input.value).toBe('abc');
    expect(inputs).toBe(2);
  });

  it('键入送到宿主记下的那个 frame', async () => {
    const tab = fakeTab({ 0: { win: window }, 7: { win: window, path: [0] } });
    document.execCommand = () => true;
    expect(await dispatchPageInput(tab, 1, { type: 'insertText', text: 'x' }, 7)).toMatchObject({ frameId: 7 });
    expect(tab.calls).toEqual([7]);
  });

  it('点在 iframe 上 ⇒ 按下标链找到它的 frameId，换成框内坐标接着派发', async () => {
    document.body.innerHTML = '<iframe id="f"></iframe>';
    const iframe = document.getElementById('f') as HTMLIFrameElement;
    iframe.getBoundingClientRect = () => ({ left: 100, top: 50 } as DOMRect);
    document.elementFromPoint = () => iframe;
    const child = iframe.contentWindow as Window & typeof globalThis;
    child.document.body.innerHTML = '<button id="b">登录</button>';
    const btn = child.document.getElementById('b')!;
    let at: [number, number] | null = null;
    child.document.elementFromPoint = (x: number, y: number) => { at = [x, y]; return btn; };
    let clicked = 0;
    btn.addEventListener('click', () => clicked++);
    const tab = fakeTab({ 0: { win: window }, 12: { win: child, path: [0] } });
    await dispatchPageInput(tab, 1, { type: 'mousePressed', x: 130, y: 70, button: 'left' });
    const r = await dispatchPageInput(tab, 1, { type: 'mouseReleased', x: 130, y: 70, button: 'left' });
    expect(at).toEqual([30, 20]);
    expect(clicked).toBe(1);
    expect(r).toEqual({ frameId: 12, target: 'button' });
    expect(tab.calls).toEqual([0, 12, 0, 12]);
  });

  it('进不去的 iframe（浏览器不让注入，列表里没有）⇒ 停在 iframe 上，不乱派发', async () => {
    document.body.innerHTML = '<iframe id="f"></iframe>';
    const iframe = document.getElementById('f') as HTMLIFrameElement;
    iframe.getBoundingClientRect = () => ({ left: 0, top: 0 } as DOMRect);
    document.elementFromPoint = () => iframe;
    const tab = fakeTab({ 0: { win: window } });
    expect(await dispatchPageInput(tab, 1, { type: 'mousePressed', x: 5, y: 5 })).toEqual({ frameId: 0, target: 'iframe' });
  });

  it('回车在表单输入框里 ⇒ 点提交按钮', async () => {
    document.body.innerHTML = '<form><input id="u"><button id="s">登录</button></form>';
    const input = document.getElementById('u') as HTMLInputElement;
    const form = input.form!;
    form.addEventListener('submit', (e) => e.preventDefault());
    let clicked = 0;
    document.getElementById('s')!.addEventListener('click', () => clicked++);
    input.focus();
    await dispatchPageInput(fakeTab({ 0: { win: window } }), 1, { type: 'key', key: 'Enter' });
    expect(clicked).toBe(1);
  });
});
