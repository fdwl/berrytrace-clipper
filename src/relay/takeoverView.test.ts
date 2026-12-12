// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { captureTabView, dispatchPageInput, keyboardInFrame } from './takeoverView';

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

  describe('焦点（窗口没有系统焦点：手机接管的常态）', () => {
    const tab = () => fakeTab({ 0: { win: window } });
    const press = (t: ReturnType<typeof tab>, el: Element) => {
      document.elementFromPoint = () => el;
      return dispatchPageInput(t, 1, { type: 'mousePressed', x: 5, y: 5, button: 'left' });
    };
    /** 模拟无焦点窗口：hasFocus 为 false，且 focus()/blur() 不发原生焦点事件（可信事件在 window 捕获阶段被吞掉）。 */
    let swallow: ((e: Event) => void) | null = null;
    const unfocusedWindow = () => {
      document.hasFocus = () => false;
      swallow = (e) => { if (e.isTrusted) e.stopImmediatePropagation(); };
      for (const t of ['focus', 'blur', 'focusin', 'focusout']) window.addEventListener(t, swallow, true);
    };
    afterEach(() => {
      if (swallow) for (const t of ['focus', 'blur', 'focusin', 'focusout']) window.removeEventListener(t, swallow, true);
      swallow = null;
      delete (document as { hasFocus?: unknown }).hasFocus;
    });
    const record = (log: string[]) => {
      for (const t of ['focus', 'blur', 'focusin', 'focusout']) {
        document.addEventListener(t, (e) => log.push(`${t}:${(e.target as HTMLElement).id}>${((e as FocusEvent).relatedTarget as HTMLElement | null)?.id ?? '-'}`), true);
      }
    };

    it('a) 无焦点窗口里换输入框 ⇒ 手工补发：旧框 blur+focusout，新框 focus+focusin，relatedTarget 对上', async () => {
      document.body.innerHTML = '<input id="a"><input id="b">';
      const [a, b] = [document.getElementById('a')!, document.getElementById('b')!];
      const t = tab();
      await press(t, a);
      unfocusedWindow();
      const log: string[] = [];
      record(log);
      const r = await press(t, b);
      expect(document.activeElement).toBe(b);
      expect(log).toEqual(['blur:a>b', 'focusout:a>b', 'focus:b>a', 'focusin:b>a']);
      expect(r.focusChanged).toBe(true);
    });

    it('a) 原生已经发了焦点事件 ⇒ 不重复补发（每种恰好一次）', async () => {
      document.body.innerHTML = '<input id="a"><input id="b">';
      const [a, b] = [document.getElementById('a')!, document.getElementById('b')!];
      const t = tab();
      await press(t, a);
      document.hasFocus = () => false; // 没吞事件：jsdom 的 focus() 照常发
      const log: string[] = [];
      record(log);
      await press(t, b);
      expect(log.filter((x) => x.startsWith('focusin:')).length).toBe(1);
      expect(log.filter((x) => x.startsWith('blur:')).length).toBe(1);
      expect(log.length).toBe(4);
    });

    it('a) 点同一个已聚焦的框 ⇒ 不补发、focusChanged 为 false', async () => {
      document.body.innerHTML = '<input id="a">';
      const a = document.getElementById('a')!;
      const t = tab();
      await press(t, a);
      unfocusedWindow();
      const log: string[] = [];
      record(log);
      expect((await press(t, a)).focusChanged).toBe(false);
      expect(log).toEqual([]);
    });

    it('b) 点到不可聚焦的缝后键入 ⇒ 不插入、handled:false、不走 execCommand', async () => {
      document.body.innerHTML = '<form id="f"><input id="a"></form>';
      const a = document.getElementById('a') as HTMLInputElement;
      const t = tab();
      await press(t, a);
      unfocusedWindow();
      const exec = vi.fn(() => true);
      document.execCommand = exec;
      const gap = await press(t, document.getElementById('f')!);
      expect(gap.focusChanged).toBe(true);
      expect(document.activeElement).toBe(document.body);
      const kb = await dispatchPageInput(t, 1, { type: 'insertText', text: 'Passw0rd99' });
      expect(kb.target).toBe('body');
      expect(exec).not.toHaveBeenCalled();
      expect(a.value).toBe('');
    });

    it('b) blur() 没能把焦点换走（无焦点窗口）⇒ 点击处理里让 body 接过焦点', async () => {
      document.body.innerHTML = '<form id="f"><input id="a"></form>';
      const a = document.getElementById('a') as HTMLInputElement;
      const t = tab();
      await press(t, a);
      a.blur = () => {};
      await press(t, document.getElementById('f')!);
      expect(document.activeElement).toBe(document.body);
      expect(document.body.hasAttribute('tabindex')).toBe(false);
    });

    it('b) 键入在 body 上直接返回 handled:false；contenteditable 照常走 execCommand', async () => {
      document.body.innerHTML = '<div id="c" contenteditable="true"></div>';
      const t = tab();
      const exec = vi.fn(() => true);
      document.execCommand = exec;
      const probe = async (text: string) => {
        const [r] = await t.executeScript({ target: { frameIds: [0] }, func: keyboardInFrame, args: [{ type: 'insertText', text }] });
        return r.result as { handled: boolean };
      };
      expect((await probe('x')).handled).toBe(false);
      expect(exec).not.toHaveBeenCalled();
      (document.getElementById('c') as HTMLElement).focus();
      expect((await probe('x')).handled).toBe(true);
      expect(exec).toHaveBeenCalledTimes(1);
    });

    it('c) mousePressed 带 focusChanged，mouseReleased 不带', async () => {
      document.body.innerHTML = '<input id="a">';
      const a = document.getElementById('a')!;
      const t = tab();
      document.elementFromPoint = () => a;
      const down = await dispatchPageInput(t, 1, { type: 'mousePressed', x: 1, y: 1 });
      const up = await dispatchPageInput(t, 1, { type: 'mouseReleased', x: 1, y: 1 });
      expect(down).toEqual({ frameId: 0, target: 'input', focusChanged: true });
      expect(up).toEqual({ frameId: 0, target: 'input' });
    });
  });
});
