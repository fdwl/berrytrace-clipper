import { describe, expect, it } from 'vitest';
import { buildHostCall } from './pageToolCore';

describe('buildHostCall', () => {
  it('tabId / origin 取 sender，不取页面报的', () => {
    const r = buildHostCall({ tool: 'pms_guest_search', args: { q: '张', tabId: 1 } }, { tab: { id: 7 }, frameId: 0, origin: 'https://ebooking.ctrip.com' });
    expect(r).toEqual({ ok: true, params: { tabId: 7, origin: 'https://ebooking.ctrip.com', tool: 'pms_guest_search', args: { q: '张', tabId: 1 } } });
  });
  it('没有 origin 时用 url 算', () => {
    const r = buildHostCall({ tool: 't' }, { tab: { id: 7 }, url: 'https://a.example/x?y' });
    expect(r).toMatchObject({ ok: true, params: { origin: 'https://a.example', args: {} } });
  });
  it('iframe、非网页、没有标签、没有工具名：拒', () => {
    expect(buildHostCall({ tool: 't' }, { tab: { id: 7 }, frameId: 3, origin: 'https://a.example' }).ok).toBe(false);
    expect(buildHostCall({ tool: 't' }, { tab: { id: 7 }, origin: 'chrome-extension://abc' }).ok).toBe(false);
    expect(buildHostCall({ tool: 't' }, { origin: 'https://a.example' }).ok).toBe(false);
    expect(buildHostCall({}, { tab: { id: 7 }, origin: 'https://a.example' }).ok).toBe(false);
  });
});
