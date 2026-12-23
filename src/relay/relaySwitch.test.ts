import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RELAY_ENABLED_KEY, SET_RELAY_ENABLED } from './relaySwitch';

type Listener = (...args: any[]) => any;
const event = () => {
  const listeners: Listener[] = [];
  return { addListener: (l: Listener) => { listeners.push(l); }, removeListener: () => {}, listeners };
};

class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
  static opened: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  onopen?: () => void; onclose?: (e: unknown) => void; onmessage?: Listener; onerror?: Listener;
  constructor(public url: string) { FakeWebSocket.opened.push(this); }
  send(): void {}
  accept(): void { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  // 真浏览器里 onclose 是稍后才派发的，这里照做：旧连接的 onclose 不许影响新连接
  close(): void { this.readyState = FakeWebSocket.CLOSED; queueMicrotask(() => this.onclose?.({ code: 1000 })); }
}
const live = () => FakeWebSocket.opened.filter((ws) => ws.readyState !== FakeWebSocket.CLOSED);

let store: Record<string, unknown>;
let events: Record<string, ReturnType<typeof event>>;
let beforeStorageRead: () => Promise<void>;

/** 起一个全新的后台（等于 service worker / 浏览器重启）；store 跨次保留。 */
async function startWorker() {
  FakeWebSocket.opened = [];
  events = {};
  const ev = (name: string) => (events[name] ??= event());
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('chrome', {
    debugger: { onEvent: ev('dbgEvent'), onDetach: ev('dbgDetach'), attach: async () => {}, detach: async () => {} },
    tabs: { onActivated: ev('activated'), onUpdated: ev('updated'), onRemoved: ev('removed'), onCreated: ev('created'), query: async () => [], sendMessage: async () => {} },
    windows: { WINDOW_ID_NONE: -1, onFocusChanged: ev('focus') },
    alarms: { create: () => {}, onAlarm: ev('alarm') },
    commands: { onCommand: ev('command') },
    contextMenus: { onClicked: ev('menu'), create: () => {}, removeAll: () => {} },
    scripting: { executeScript: async () => [] },
    runtime: {
      onMessage: ev('message'), onStartup: ev('startup'), onConnect: ev('connect'), onInstalled: ev('installed'),
      getURL: (p: string) => `chrome-extension://test/${p}`, getManifest: () => ({ version: '1.0.0' }),
    },
    storage: { local: {
      get: async () => { await beforeStorageRead(); return { ...store }; },
      set: async (v: Record<string, unknown>) => { Object.assign(store, v); },
    }, onChanged: ev('changed') },
  });
  vi.stubGlobal('fetch', async () => { throw new Error('no pairing.json'); });
  vi.resetModules();
  const mod = await import('./berrytraceRelay');
  mod.initBerrytraceRelay();
  await vi.advanceTimersByTimeAsync(0);
  return mod;
}
function send(message: Record<string, unknown>): Promise<any> {
  return new Promise((resolve) => { for (const l of events.message.listeners) l(message, {}, resolve); });
}
const setEnabled = async (enabled: boolean) => {
  const reply = await send({ type: SET_RELAY_ENABLED, enabled });
  await vi.advanceTimersByTimeAsync(0);
  return reply;
};

beforeEach(() => {
  vi.useFakeTimers();
  store = { btRelayToken: 'token' };
  beforeStorageRead = async () => {};
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('断开 / 重新连接客户端', () => {
  it('默认（没有这个开关的已装用户）照旧自动连接', async () => {
    await startWorker();
    expect(RELAY_ENABLED_KEY in store).toBe(false);
    expect(live()).toHaveLength(1);
  });

  it('断开后连接关掉；闹钟、切标签、打开页面、手动唤醒都不会连回来', async () => {
    await startWorker();
    live()[0].accept();
    expect(await setEnabled(false)).toEqual({ ok: true });
    expect(live()).toHaveLength(0);

    for (const l of events.alarm.listeners) l({ name: 'berrytrace-relay-keepalive' });
    await vi.advanceTimersByTimeAsync(60_000);
    for (const l of events.activated.listeners) l({ tabId: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    for (const l of events.message.listeners) l({ type: 'berrytrace-relay-wake' }, {}, () => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await send({ type: 'berrytrace-recording-wake' })).code).toBe('disabled');
    expect(live()).toHaveLength(0);
  });

  it('断开后重启浏览器仍是断开；点重新连接才连上，且只有一条连接', async () => {
    await startWorker();
    await setEnabled(false);
    await startWorker();
    expect(live()).toHaveLength(0);
    await setEnabled(true);
    expect(live()).toHaveLength(1);
    live()[0].accept();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(live()).toHaveLength(1);
    expect((await send({ type: 'berrytrace-relay-status' })).handshaken).toBe(true);
  });

  it('正在读设置准备连接时点了断开，也不会漏开一条', async () => {
    const { BerrytraceRelay } = await startWorker();
    FakeWebSocket.opened = [];
    let release = () => {};
    beforeStorageRead = () => new Promise<void>((r) => { release = r; });
    const relay = new BerrytraceRelay();
    const starting = relay.start();
    relay.stop();
    release();
    await starting;
    expect(FakeWebSocket.opened).toHaveLength(0);
  });

  it('断开时在途的请求立刻得到「没连上」，不会一直挂着', async () => {
    await startWorker();
    live()[0].accept();
    const status = send({ type: 'berrytrace-client-status' });
    await setEnabled(false);
    expect(await status).toEqual({ connected: false });
  });
});
