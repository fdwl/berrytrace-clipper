/**
 * 请人接管时，不挂调试器也能把标签画面推到手机、把手机上的点击和键入送回页面。
 *
 * 为什么要有：宿主原来靠临时挂 chrome.debugger 投屏。可浏览器的规矩是，标签里只要有别家扩展的框架
 * （chrome-extension:// 开头），调试器就挂不上，或挂上一两秒就被摘掉。密码管理器（例如 Bitwarden）
 * 恰好在登录表单上插自己的框架，而请人接管几乎都发生在登录页 ⇒ 手机点开接管只剩空白。
 * 2026-12-01 Mac Edge 实测：美团商家后台、github、gitlab 登录页挂上约 2 秒就被摘掉（target_closed），
 * 非登录页（美团首页、example.com）不摘；挂调试器失败时报
 * 「Cannot access a chrome-extension:// URL of different extension」。
 *
 * 这里两件事都不碰调试器：
 *  - 画面：chrome.tabs.captureVisibleTab 截这个标签（它必须是窗口里的活动标签；接管时宿主会先把它亮到前台）。
 *  - 输入：chrome.scripting 在页面里派发事件。跨域 iframe 按 listPageFrames 给的下标链找到 frameId 再派发。
 *    页面收到的事件 isTrusted 为 false：普通表单、按钮、链接能用；只认可信事件的滑块验证码可能不认。
 *
 * 失效条件：宿主不再在接管时用 `berrytrace.captureTab` / `berrytrace.pageInput`
 * （宿主仓 `git grep -n "berrytrace.captureTab" -- electron` 零命中）后删本文件。
 */

import { listPageFrames } from './injectFrames';

// ─── 画面 ───────────────────────────────────────────────────────────────────

export interface CaptureTabOptions {
  /** JPEG 质量 1..100，缺省 60。 */
  quality?: number;
  /** 画面最宽多少像素，超了等比缩小；缺省不缩。 */
  maxWidth?: number;
  maxHeight?: number;
}

export type CaptureTabResult =
  | {
    ok: true;
    /** base64 的 JPEG（不带 data: 前缀）。 */
    data: string;
    /** 可视区域的 CSS 像素宽高与滚动位置（宿主据此把手机坐标换成页面坐标）。 */
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
  }
  /** not_active：这个标签不是窗口里的活动标签（截出来会是别的标签）；minimized：窗口最小化了。 */
  | { ok: false; reason: 'not_active' | 'minimized' };

interface CaptureDeps {
  tabs: {
    get(tabId: number): Promise<{ active?: boolean; windowId: number }>;
    captureVisibleTab(windowId: number, opts: { format: 'jpeg'; quality: number }): Promise<string>;
  };
  windows: { get(windowId: number): Promise<{ state?: string }> };
  scripting: {
    executeScript(inj: { target: { tabId: number }; world: 'ISOLATED'; func: () => unknown }): Promise<Array<{ result?: unknown }>>;
  };
  /** 缩图（service worker 里用 OffscreenCanvas）；测试给假的。 */
  shrink?(dataUrl: string, maxWidth: number | undefined, maxHeight: number | undefined, quality: number): Promise<string>;
}

export async function captureTabView(deps: CaptureDeps, tabId: number, opts: CaptureTabOptions = {}): Promise<CaptureTabResult> {
  const quality = Math.min(100, Math.max(1, Math.round(opts.quality ?? 60)));
  const tab = await deps.tabs.get(tabId);
  if (!tab.active) return { ok: false, reason: 'not_active' };
  const win = await deps.windows.get(tab.windowId);
  if (win.state === 'minimized') return { ok: false, reason: 'minimized' };
  const [vp] = await deps.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    func: () => ({ w: window.innerWidth, h: window.innerHeight, sx: window.scrollX, sy: window.scrollY }),
  });
  let dataUrl = await deps.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality });
  // 截的是「窗口里此刻的活动标签」：截图前后用户可能切了标签，切了就作废这一帧。
  if (!(await deps.tabs.get(tabId)).active) return { ok: false, reason: 'not_active' };
  if (deps.shrink && (opts.maxWidth || opts.maxHeight)) dataUrl = await deps.shrink(dataUrl, opts.maxWidth, opts.maxHeight, quality);
  const v = (vp?.result ?? {}) as { w?: number; h?: number; sx?: number; sy?: number };
  return {
    ok: true,
    data: dataUrl.slice(dataUrl.indexOf(',') + 1),
    width: v.w ?? 0,
    height: v.h ?? 0,
    scrollX: v.sx ?? 0,
    scrollY: v.sy ?? 0,
  };
}

/** service worker 里按最长边缩图（没有 DOM，用 OffscreenCanvas）。不用缩时原样返回。 */
export async function shrinkJpeg(dataUrl: string, maxWidth: number | undefined, maxHeight: number | undefined, quality: number): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, maxWidth ? maxWidth / bmp.width : 1, maxHeight ? maxHeight / bmp.height : 1);
  if (scale >= 1) { bmp.close(); return dataUrl; }
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: quality / 100 });
  const buf = new Uint8Array(await out.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

// ─── 输入 ───────────────────────────────────────────────────────────────────

/** 宿主送来的一次输入。坐标是相对可视区域左上角的 CSS 像素（同 CDP Input.dispatchMouseEvent）。 */
export type PageInputEvent =
  | { type: 'mousePressed' | 'mouseReleased' | 'mouseMoved'; x: number; y: number; button?: string; buttons?: number; modifiers?: number }
  | { type: 'mouseWheel'; x: number; y: number; deltaX?: number; deltaY?: number; modifiers?: number }
  | { type: 'insertText'; text: string }
  | { type: 'key'; key: string; modifiers?: number };

export interface PageInputResult {
  /** 事件最后落在哪个 frame（0 = 顶层页面）。宿主把点击落点的 frameId 记下，之后的键入送到这里。 */
  frameId: number;
  /** 命中的元素标签名（诊断用）；键入时是获得焦点的元素。 */
  target: string;
  /** 仅 mousePressed 带：这一下按下之后页面里的焦点元素换了没有（可选字段，旧宿主忽略即可）。 */
  focusChanged?: boolean;
}

interface InputScripting {
  executeScript(inj: {
    target: { tabId: number; frameIds?: number[]; allFrames?: boolean };
    world?: 'MAIN' | 'ISOLATED';
    func: (...args: any[]) => unknown;
    args?: unknown[];
  }): Promise<Array<{ frameId?: number; result?: unknown }>>;
}

/** 在一个 frame 里命中测试并派发；命中的是 iframe 时不派发，回它在 window.frames 里的下标和换算后的坐标。 */
type FrameHit = { done: true; target: string; focusChanged?: boolean } | { done: false; childIndex: number; x: number; y: number };

/**
 * 🔴 会被序列化后注入页面：不能引用外部变量，也不能写 async/await（见 berrytraceRelay.ts 的 pageEval 注释）。
 * 跑在扩展的隔离环境里（ISOLATED）：页面脚本改不了这里的函数，派发的事件照样进页面的监听器。
 */
export function pointerInFrame(ev: PageInputEvent & { x: number; y: number }): FrameHit {
  const deepHit = (x: number, y: number): Element | null => {
    let el = document.elementFromPoint(x, y);
    // 开放的 shadow root 往里钻（封闭的钻不进去，落在宿主元素上）
    for (let i = 0; i < 16 && el && el.shadowRoot; i++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const el = deepHit(ev.x, ev.y);
  if (!el) return { done: true, target: '' };
  if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
    const f = el as HTMLIFrameElement;
    let idx = -1;
    for (let i = 0; i < window.frames.length; i++) { if (window.frames[i] === f.contentWindow) { idx = i; break; } }
    if (idx >= 0) {
      const r = f.getBoundingClientRect();
      const cs = getComputedStyle(f);
      const left = r.left + f.clientLeft + (parseFloat(cs.paddingLeft) || 0);
      const top = r.top + f.clientTop + (parseFloat(cs.paddingTop) || 0);
      return { done: false, childIndex: idx, x: ev.x - left, y: ev.y - top };
    }
  }
  const mods = (ev as { modifiers?: number }).modifiers ?? 0;
  const keyMods = { altKey: !!(mods & 1), ctrlKey: !!(mods & 2), metaKey: !!(mods & 4), shiftKey: !!(mods & 8) };
  const base = { bubbles: true, cancelable: true, composed: true, clientX: ev.x, clientY: ev.y, ...keyMods };
  const btn = (ev as { button?: string }).button;
  const button = btn === 'right' ? 2 : btn === 'middle' ? 1 : 0;
  const buttons = (ev as { buttons?: number }).buttons ?? 0;
  const ptr = (type: string, extra: Record<string, unknown>) => {
    try { el.dispatchEvent(new PointerEvent(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...extra })); } catch { /* 老浏览器没有 PointerEvent */ }
  };
  const mouse = (type: string, extra: Record<string, unknown>) => el.dispatchEvent(new MouseEvent(type, { ...base, ...extra }));
  const store = window as unknown as { __btTakeoverDown?: Element | null };
  let focusChanged: boolean | undefined;
  if (ev.type === 'mousePressed') {
    ptr('pointerdown', { button, buttons: buttons || 1 });
    const go = mouse('mousedown', { button, buttons: buttons || 1, detail: 1 });
    store.__btTakeoverDown = el;
    if (go) {
      // 浏览器原生按下会把焦点交给最近的可聚焦祖先；合成事件不会，这里补上。
      const deepActive = (): Element | null => {
        let a = document.activeElement;
        for (let i = 0; i < 16 && a && a.shadowRoot && a.shadowRoot.activeElement; i++) a = a.shadowRoot.activeElement;
        return a;
      };
      const before = deepActive();
      // 窗口没有系统焦点时（手机接管的常态）el.focus()/blur() 只换 activeElement，浏览器不发 focus/blur/focusin/focusout，
      // 页面的失焦校验（Element Plus 表单项的 blur 触发）就永远不重新检查。先挂一次性监听看有没有原生事件，没有再手工补。
      let native = false;
      const seeNative = () => { native = true; };
      const names = ['focus', 'blur', 'focusin', 'focusout'];
      for (const n of names) window.addEventListener(n, seeNative, true);
      const focusable = el.closest('input,textarea,select,button,a[href],[tabindex],[contenteditable=""],[contenteditable="true"]') as HTMLElement | null;
      if (focusable) focusable.focus();
      else if (before && before !== document.body) {
        (before as HTMLElement).blur?.();
        // 无焦点窗口里 blur() 可能没把焦点换走（实测点输入框之间的缝后 activeElement 还是旧框）⇒ 让 body 接过焦点再还原。
        if (deepActive() === before) {
          const body = document.body;
          const had = body.getAttribute('tabindex');
          body.setAttribute('tabindex', '-1');
          body.focus();
          if (had === null) body.removeAttribute('tabindex'); else body.setAttribute('tabindex', had);
        }
      }
      for (const n of names) window.removeEventListener(n, seeNative, true);
      const after = deepActive();
      focusChanged = after !== before;
      if (focusChanged && !native && !document.hasFocus()) {
        const fire = (type: string, target: Element, related: Element | null, bubbles: boolean) => {
          try { target.dispatchEvent(new FocusEvent(type, { bubbles, composed: true, relatedTarget: related })); } catch { /* 老浏览器 */ }
        };
        const prev = before && before !== document.body ? before : null;
        const next = after && after !== document.body ? after : null;
        if (prev) { fire('blur', prev, next, false); fire('focusout', prev, next, true); }
        if (next) { fire('focus', next, prev, false); fire('focusin', next, prev, true); }
      }
    }
  } else if (ev.type === 'mouseReleased') {
    ptr('pointerup', { button, buttons: 0 });
    mouse('mouseup', { button, buttons: 0, detail: 1 });
    const down = store.__btTakeoverDown;
    store.__btTakeoverDown = null;
    // 同一个元素上按下又抬起才算一次点击（同浏览器原生规则：取两者的公共祖先）
    let clickTarget: Element | null = el;
    if (down && down !== el) {
      clickTarget = null;
      for (let n: Element | null = el; n; n = n.parentElement) { if (n.contains(down)) { clickTarget = n; break; } }
    }
    if (clickTarget && button === 0) clickTarget.dispatchEvent(new MouseEvent('click', { ...base, button: 0, buttons: 0, detail: 1 }));
    else if (clickTarget && button === 2) clickTarget.dispatchEvent(new MouseEvent('contextmenu', { ...base, button: 2, buttons: 0 }));
  } else if (ev.type === 'mouseMoved') {
    ptr('pointermove', { button: -1, buttons });
    mouse('mousemove', { button: 0, buttons });
  } else if (ev.type === 'mouseWheel') {
    const w = ev as { deltaX?: number; deltaY?: number };
    const go = el.dispatchEvent(new WheelEvent('wheel', { ...base, deltaX: w.deltaX ?? 0, deltaY: w.deltaY ?? 0, deltaMode: 0 }));
    if (go) {
      // 合成的 wheel 不会滚动页面：找最近一个能滚的祖先自己滚。
      let n: Element | null = el;
      for (; n && n !== document.documentElement; n = n.parentElement) {
        const s = getComputedStyle(n);
        const canY = /(auto|scroll|overlay)/.test(s.overflowY) && n.scrollHeight > n.clientHeight;
        const canX = /(auto|scroll|overlay)/.test(s.overflowX) && n.scrollWidth > n.clientWidth;
        if ((canY && w.deltaY) || (canX && w.deltaX)) break;
      }
      const scroller = n && n !== document.documentElement ? n : (document.scrollingElement || document.documentElement);
      scroller.scrollBy(w.deltaX ?? 0, w.deltaY ?? 0);
    }
  }
  return focusChanged === undefined ? { done: true, target: el.tagName.toLowerCase() } : { done: true, target: el.tagName.toLowerCase(), focusChanged };
}

/** 🔴 同 pointerInFrame：会被序列化注入，不许引用外部变量、不许 async。在焦点所在的 frame 里键入。 */
export function keyboardInFrame(ev: PageInputEvent): { target: string; handled: boolean } {
  let el = document.activeElement as HTMLElement | null;
  for (let i = 0; i < 16 && el && el.shadowRoot && el.shadowRoot.activeElement; i++) el = el.shadowRoot.activeElement as HTMLElement;
  if (!el || el.tagName === 'IFRAME' || el.tagName === 'FRAME') return { target: el ? el.tagName.toLowerCase() : '', handled: false };
  const isText = (n: HTMLElement): n is HTMLInputElement | HTMLTextAreaElement =>
    n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|file|image|range|color)$/i.test((n as HTMLInputElement).type));
  // 改 value 要走原生 setter，React 这类框架才认（直接赋值会被它当成没变）。
  const setValue = (n: HTMLInputElement | HTMLTextAreaElement, v: string, caret: number, inputType: string, data: string | null) => {
    const proto = n.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(n, v);
    try { n.setSelectionRange(caret, caret); } catch { /* email/number 之类不支持选区 */ }
    n.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType, data }));
  };
  const sel = (n: HTMLInputElement | HTMLTextAreaElement): [number, number] => {
    try { return [n.selectionStart ?? n.value.length, n.selectionEnd ?? n.value.length]; } catch { return [n.value.length, n.value.length]; }
  };
  const tag = el.tagName.toLowerCase();
  // 焦点不在可编辑元素上（body、点了空隙之后）时不许插入：execCommand 会落进上一个框的选区里。
  const editable = isText(el) || el.isContentEditable === true || !!el.closest('[contenteditable=""],[contenteditable="true"]');
  if (ev.type === 'insertText') {
    if (!editable) return { target: tag, handled: false };
    // execCommand 走浏览器自己的编辑路径（会发 beforeinput/input，撤销栈也对）；窗口不在前台等情况下它可能返回 false，再退回改 value。
    if (document.execCommand('insertText', false, ev.text)) return { target: tag, handled: true };
    if (isText(el)) {
      const [s, e] = sel(el);
      setValue(el, el.value.slice(0, s) + ev.text + el.value.slice(e), s + ev.text.length, 'insertText', ev.text);
      return { target: tag, handled: true };
    }
    return { target: tag, handled: false };
  }
  if (ev.type !== 'key') return { target: tag, handled: false };
  const mods = ev.modifiers ?? 0;
  const codes: Record<string, number> = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
  const init = {
    key: ev.key, code: ev.key, keyCode: codes[ev.key] ?? 0, which: codes[ev.key] ?? 0, bubbles: true, cancelable: true, composed: true,
    altKey: !!(mods & 1), ctrlKey: !!(mods & 2), metaKey: !!(mods & 4), shiftKey: !!(mods & 8),
  };
  const go = el.dispatchEvent(new KeyboardEvent('keydown', init));
  if (go) {
    if (ev.key === 'Backspace' || ev.key === 'Delete') {
      if (!(editable && document.execCommand(ev.key === 'Backspace' ? 'delete' : 'forwardDelete', false)) && isText(el)) {
        const [s, e] = sel(el);
        if (s !== e) setValue(el, el.value.slice(0, s) + el.value.slice(e), s, 'deleteContentBackward', null);
        else if (ev.key === 'Backspace' && s > 0) setValue(el, el.value.slice(0, s - 1) + el.value.slice(s), s - 1, 'deleteContentBackward', null);
        else if (ev.key === 'Delete' && s < el.value.length) setValue(el, el.value.slice(0, s) + el.value.slice(s + 1), s, 'deleteContentForward', null);
      }
    } else if (ev.key === 'Enter') {
      el.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: 13 }));
      if (el.tagName === 'TEXTAREA') document.execCommand('insertLineBreak', false);
      else if (el.tagName === 'INPUT' && (el as HTMLInputElement).form) {
        // 浏览器原生回车会提交表单（有提交按钮时等于点它）
        const form = (el as HTMLInputElement).form!;
        const submit = form.querySelector('button[type=submit],input[type=submit],button:not([type])') as HTMLElement | null;
        if (submit) submit.click(); else form.requestSubmit();
      } else if (el.tagName === 'BUTTON' || el.tagName === 'A') el.click();
    } else if (ev.key === 'Tab') {
      const all = Array.from(document.querySelectorAll<HTMLElement>('input,textarea,select,button,a[href],[tabindex]'))
        .filter((n) => n.tabIndex >= 0 && !(n as HTMLInputElement).disabled && n.getClientRects().length > 0);
      const i = all.indexOf(el);
      const next = all[(i + (init.shiftKey ? -1 : 1) + all.length) % all.length];
      next?.focus();
    }
  }
  el.dispatchEvent(new KeyboardEvent('keyup', init));
  return { target: tag, handled: true };
}

/**
 * 把一次输入送进标签页。点击类从顶层页面开始命中测试，落到 iframe 上就按下标链换到那个 frame 接着找；
 * 键入送到 focusFrameId（宿主记下的上一次点击落点），没给就送顶层页面。
 */
export async function dispatchPageInput(scripting: InputScripting, tabId: number, ev: PageInputEvent, focusFrameId?: number): Promise<PageInputResult> {
  if (ev.type === 'insertText' || ev.type === 'key') {
    const frameId = typeof focusFrameId === 'number' ? focusFrameId : 0;
    const [r] = await scripting.executeScript({ target: { tabId, frameIds: [frameId] }, world: 'ISOLATED', func: keyboardInFrame, args: [ev] });
    const v = (r?.result ?? {}) as { target?: string };
    return { frameId, target: v.target ?? '' };
  }
  let frameId = 0;
  let path: number[] = [];
  let point = { x: ev.x, y: ev.y };
  let frames: Awaited<ReturnType<typeof listPageFrames>> | null = null;
  for (let depth = 0; depth < 16; depth++) {
    const [r] = await scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      world: 'ISOLATED',
      func: pointerInFrame,
      args: [{ ...ev, ...point }],
    });
    const hit = r?.result as FrameHit | undefined;
    if (!hit) return { frameId, target: '' };
    if (hit.done) return hit.focusChanged === undefined ? { frameId, target: hit.target } : { frameId, target: hit.target, focusChanged: hit.focusChanged };
    frames ??= await listPageFrames(scripting as never, tabId);
    const want = [...path, hit.childIndex];
    const child = frames.find((f) => f.path.length === want.length && f.path.every((p, i) => p === want[i]));
    // 进不去的 frame（浏览器不让注入）：点击落在 iframe 元素本身上，事件不派发。
    if (!child) return { frameId, target: 'iframe' };
    frameId = child.frameId;
    path = want;
    point = { x: hit.x, y: hit.y };
  }
  return { frameId, target: '' };
}
