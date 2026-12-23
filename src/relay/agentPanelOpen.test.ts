import { describe, expect, it } from 'vitest';
import { hasSidePanel, openAgentPanel, type PanelChrome } from './agentPanelOpen';

const fake = (opts: { sidePanel?: PanelChrome['sidePanel']; openedWindowId?: number; closed?: boolean } = {}) => {
  const calls: unknown[][] = [];
  const store: Record<string, unknown> = opts.openedWindowId == null ? {} : { btAgentPanelWindowId: opts.openedWindowId };
  const api: PanelChrome = {
    sidePanel: opts.sidePanel,
    runtime: { getURL: (p) => `chrome-extension://x/${p}` },
    storage: { session: { get: async () => store, set: async (v) => { Object.assign(store, v); } } },
    windows: {
      getLastFocused: async () => ({ id: 1, left: 0, top: 10, width: 1400, height: 800 }),
      create: async (o) => { calls.push(['create', o]); return { id: 50 }; },
      update: async (id, o) => { if (opts.closed) throw new Error('No window'); calls.push(['update', id, o]); },
    },
  };
  return { api, calls, store };
};

describe('openAgentPanel', () => {
  it('有右侧栏（Chrome 116+）：设页面再打开，不开窗口', async () => {
    const seen: unknown[] = [];
    const { api, calls } = fake({ sidePanel: { setOptions: async (o) => { seen.push(o); }, open: async (o) => { seen.push(o); } } });
    await openAgentPanel(api, 7);
    expect(seen).toEqual([{ path: 'agent-panel.html', enabled: true }, { tabId: 7 }]);
    expect(calls).toEqual([]);
  });

  it('没有 chrome.sidePanel（Chrome 109）：开靠右的小窗口', async () => {
    const { api, calls } = fake();
    await openAgentPanel(api, 7);
    expect(calls).toEqual([['create', { url: 'chrome-extension://x/agent-panel.html?window=1', type: 'popup', width: 420, height: 800, left: 980, top: 10 }]]);
  });

  it('Chrome 114/115 有 setOptions 没有 open：也走小窗口', () => {
    expect(hasSidePanel({ sidePanel: { setOptions: async () => {} } })).toBe(false);
  });

  it('小窗口已经开着：切过去，不再开一个', async () => {
    const { api, calls } = fake({ openedWindowId: 33 });
    await openAgentPanel(api, 7);
    expect(calls).toEqual([['update', 33, { focused: true }]]);
  });

  it('记下的小窗口已经关了：开新的并记住新窗口号', async () => {
    const { api, calls, store } = fake({ openedWindowId: 33, closed: true });
    await openAgentPanel(api, 7);
    expect(calls.map((c) => c[0])).toEqual(['create']);
    expect(store.btAgentPanelWindowId).toBe(50);
  });
});
