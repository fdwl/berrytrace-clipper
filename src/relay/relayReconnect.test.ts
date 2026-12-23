import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class FakeSocket {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null; onclose: ((e: unknown) => void) | null = null; onmessage: unknown = null; onerror: unknown = null;
  sent: string[] = [];
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(s: string) { this.sent.push(s); }
  close() { this.readyState = 2; }
  addEventListener() {} removeEventListener() {}
}
const event = () => ({ addListener() {}, removeListener() {} });

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('chrome', {
    debugger: { onEvent: event(), onDetach: event() }, tabs: { onCreated: event(), onRemoved: event(), onUpdated: event(), onActivated: event(), query: async () => [] },
    runtime: { getURL: (p: string) => p, getManifest: () => ({ version: '0' }), onMessage: event() },
    storage: { local: { get: async () => ({ btRelayToken: 'x'.repeat(20) }), set: async () => {} } },
  });
  vi.stubGlobal('fetch', async () => ({ ok: false }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('a late close from the old socket leaves the new connection alone', async () => {
  const { BerrytraceRelay } = await vi.importActual<typeof import('./berrytraceRelay')>('./berrytraceRelay');
  const relay = new BerrytraceRelay();
  await relay.start();
  const [old] = FakeSocket.all;
  old.readyState = 1; old.onopen!();
  old.readyState = 2;                       // 正在关，关闭通知还没到
  await relay.start();
  const next = FakeSocket.all[1];
  next.readyState = 1; next.onopen!();
  old.onclose!({ code: 1006 });
  expect(relay.connected).toBe(true);
  const before = next.sent.length;
  await vi.advanceTimersByTimeAsync(21_000);
  expect(next.sent.slice(before).some((s) => s.includes('heartbeat'))).toBe(true);
  expect(FakeSocket.all).toHaveLength(2);   // 没有再开一条去顶掉它

  // 对照：当前这条断了，照样重连
  next.readyState = 3; next.onclose!({ code: 1001 });
  expect(relay.connected).toBe(false);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(FakeSocket.all).toHaveLength(3);

  // 被宿主换下来（同名浏览器又连上一个）：不许马上重连去互相顶
  const third = FakeSocket.all[2];
  third.readyState = 1; third.onopen!();
  third.readyState = 3; third.onclose!({ code: 1005 });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(FakeSocket.all).toHaveLength(3);
  relay.stop();
});
