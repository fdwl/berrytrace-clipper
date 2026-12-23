import { describe, expect, it } from 'vitest';
import { KEEP_ALIVE_PAGE, KeepAlivePage, needsKeepAlivePage } from './swKeepAlive';

const ua = (major: number) => `Mozilla/5.0 (Windows NT 6.1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

function api() {
  const calls: string[] = [];
  return {
    calls,
    createDocument: async (o: { url: string }) => { await Promise.resolve(); calls.push(`open ${o.url}`); },
    closeDocument: async () => { await Promise.resolve(); await Promise.resolve(); calls.push('close'); },
  };
}

describe('service worker keep-alive page', () => {
  it('is needed only from 109 (offscreen exists) to 115 (WebSocket traffic does not count yet)', () => {
    expect([108, 109, 115, 116, 149].map((v) => needsKeepAlivePage(ua(v)))).toEqual([false, true, true, false, false]);
    expect(needsKeepAlivePage('Firefox/120.0')).toBe(false);
  });

  it('a quick reconnect ends with the page open', async () => {
    const a = api();
    const page = new KeepAlivePage(a, ua(109));
    void page.open(); void page.close(); await page.open();
    expect(a.calls).toEqual([`open ${KEEP_ALIVE_PAGE}`, 'close', `open ${KEEP_ALIVE_PAGE}`]);
  });

  it('an error (already open) does not block later steps', async () => {
    const a = api();
    let first = true;
    const page = new KeepAlivePage({ ...a, createDocument: async () => { if (first) { first = false; throw new Error('Only a single offscreen document'); } a.calls.push('open'); } }, ua(109));
    await page.open(); await page.close(); await page.open();
    expect(a.calls).toEqual(['close', 'open']);
  });

  it('does nothing on new Chrome or without the API', async () => {
    const a = api();
    await new KeepAlivePage(a, ua(149)).open();
    await new KeepAlivePage(undefined, ua(109)).open();
    expect(a.calls).toEqual([]);
  });
});
