import { describe, expect, it, vi } from 'vitest';
import { goBackInTab, keepTabLoaded, raceDocumentReplaced } from './tabDocument';

function watch(documentIds: Array<string | Error | undefined>) {
  const listeners = new Set<(id: number, info: { status?: string }) => void>();
  const documentIdOf = vi.fn(async () => {
    const v = documentIds.length > 1 ? documentIds.shift() : documentIds[0];
    if (v instanceof Error) throw v;
    return v as string | undefined;
  });
  return {
    deps: { onUpdated: { addListener: (f: never) => { listeners.add(f); }, removeListener: (f: never) => { listeners.delete(f); } }, documentIdOf },
    emit: async (id: number, status: string) => { [...listeners].forEach((f) => f(id, { status })); for (let i = 0; i < 8; i++) await Promise.resolve(); },
    listeners,
  };
}
const never = () => new Promise<string>(() => {});
const target = { tabId: 7 };

/** 落定了回它的值，没落定回 'pending'。 */
async function stateOf(p: Promise<string>): Promise<string> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  return Promise.race([p, Promise.resolve('pending')]);
}

describe('raceDocumentReplaced', () => {
  it('answers when the document is replaced while the script is still waiting', async () => {
    const w = watch(['doc-a', 'doc-b']);
    const p = raceDocumentReplaced(w.deps, target, never, () => 'replaced');
    await w.emit(7, 'loading');
    expect(await stateOf(p)).toBe('replaced');
    expect(w.listeners.size).toBe(0);
  });

  it('keeps waiting on pushState (loading event, same document) and on other tabs', async () => {
    const w = watch(['doc-a']);
    let answer: (v: string) => void = () => {};
    const p = raceDocumentReplaced(w.deps, target, () => new Promise<string>((r) => { answer = r; }), () => 'replaced');
    await w.emit(7, 'loading');
    await w.emit(7, 'complete');
    expect(await stateOf(p)).toBe('pending');
    answer('value');
    expect(await p).toBe('value');
  });

  it('another tab navigating does not count', async () => {
    const w = watch(['doc-a', 'doc-b']);
    const p = raceDocumentReplaced(w.deps, target, never, () => 'replaced');
    await w.emit(8, 'loading');
    expect(await stateOf(p)).toBe('pending');
  });

  it('a new page that refuses the extension still counts as replaced', async () => {
    const w = watch(['doc-a', new Error('Cannot access contents of the page')]);
    const p = raceDocumentReplaced(w.deps, target, never, () => 'replaced');
    await w.emit(7, 'loading');
    expect(await stateOf(p)).toBe('replaced');
  });

  it('does not judge when the browser has no documentId', async () => {
    const w = watch([undefined]);
    const p = raceDocumentReplaced(w.deps, target, never, () => 'replaced');
    await w.emit(7, 'loading');
    expect(await stateOf(p)).toBe('pending');
  });

  it('passes a failure through and unsubscribes', async () => {
    const w = watch(['doc-a']);
    await expect(raceDocumentReplaced(w.deps, target, () => Promise.reject(new Error('gone')), () => 'replaced')).rejects.toThrow('gone');
    expect(w.listeners.size).toBe(0);
  });
});

it('goes back without waiting for the old page to finish loading', async () => {
  const executeScript = vi.fn(async () => []);
  await goBackInTab({ executeScript }, 7);
  expect(executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 7 }, world: 'MAIN', injectImmediately: true }));
});

it('keeps a long-lived tab from being discarded', async () => {
  const update = vi.fn(async () => ({}));
  await keepTabLoaded({ update }, 7);
  expect(update).toHaveBeenCalledWith(7, { autoDiscardable: false });
});
