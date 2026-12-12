import { describe, expect, it } from 'vitest';
import { buildHostCall, injectTarget, shouldReportLoaded } from './pageToolCore';

describe('buildHostCall', () => {
  it('tabId / origin 取 sender，不取页面报的', () => {
    const r = buildHostCall({ tool: 'pms_guest_search', args: { q: '张', tabId: 1 } }, { tab: { id: 7 }, frameId: 0, origin: 'https://ebooking.ctrip.com' });
    expect(r).toEqual({ ok: true, params: { tabId: 7, frameId: 0, origin: 'https://ebooking.ctrip.com', tool: 'pms_guest_search', args: { q: '张', tabId: 1 } } });
  });
  it('没有 origin 时用 url 算', () => {
    const r = buildHostCall({ tool: 't' }, { tab: { id: 7 }, url: 'https://a.example/x?y' });
    expect(r).toMatchObject({ ok: true, params: { origin: 'https://a.example', args: {} } });
  });
  it('iframe 来的调用收下，origin 是 iframe 自己的来源，frameId 带上', () => {
    const r = buildHostCall({ tool: 't' }, { tab: { id: 7 }, frameId: 3, origin: 'https://inv.example', url: 'https://inv.example/form' });
    expect(r).toEqual({ ok: true, params: { tabId: 7, frameId: 3, origin: 'https://inv.example', tool: 't', args: {} } });
  });
  it('非网页、没有标签、没有工具名：拒', () => {
    expect(buildHostCall({ tool: 't' }, { tab: { id: 7 }, origin: 'chrome-extension://abc' }).ok).toBe(false);
    expect(buildHostCall({ tool: 't' }, { origin: 'https://a.example' }).ok).toBe(false);
    expect(buildHostCall({}, { tab: { id: 7 }, origin: 'https://a.example' }).ok).toBe(false);
  });
});

describe('injectTarget / shouldReportLoaded', () => {
  it('frameId 只注入那个 frame，allFrames 注入整标签，都不给 = 顶层', () => {
    expect(injectTarget(7, {})).toEqual({ tabId: 7 });
    expect(injectTarget(7, { frameId: 0 })).toEqual({ tabId: 7, frameIds: [0] });
    expect(injectTarget(7, { frameId: 5 })).toEqual({ tabId: 7, frameIds: [5] });
    expect(injectTarget(7, { frameId: 5, allFrames: true })).toEqual({ tabId: 7, allFrames: true });
  });
  it('只在被盯着的标签 complete 时报', () => {
    const w = new Set([7]);
    expect(shouldReportLoaded(w, 7, 'complete')).toBe(true);
    expect(shouldReportLoaded(w, 7, 'loading')).toBe(false);
    expect(shouldReportLoaded(w, 8, 'complete')).toBe(false);
  });
});
