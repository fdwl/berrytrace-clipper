import { describe, expect, it, vi } from 'vitest';
import { runInterpreted } from './interpRun';

describe('runInterpreted', () => {
  it('不调 eval / Function 也能拿到完成值', async () => {
    const spy = vi.spyOn(globalThis, 'eval').mockImplementation(() => { throw new Error('禁了 eval'); });
    try {
      expect(await runInterpreted('var a = 1; a + 41')).toEqual({ ok: true, value: 42 });
    } finally {
      spy.mockRestore();
    }
  });

  it('立即执行函数、带外层括号、末尾分号和行注释', async () => {
    expect(await runInterpreted('(() => { const x = [1,2,3]; return x.map(n => n * 2) })(); // 尾注释')).toEqual({ ok: true, value: [2, 4, 6] });
    expect(await runInterpreted('({ a: 1 })')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('等 Promise 落定，拒绝时带原文', async () => {
    expect(await runInterpreted('(async () => { const v = await Promise.resolve(5); return { ...{ v }, w: v?.toFixed(1) ?? 0 } })()'))
      .toEqual({ ok: true, value: { v: 5, w: '5.0' } });
    expect(await runInterpreted('(async () => { throw new Error("boom") })()')).toEqual({ ok: false, error: 'Error: boom' });
  });

  it('语法错和同步抛错回原文', async () => {
    expect((await runInterpreted('this is not js')).ok).toBe(false);
    expect(await runInterpreted('throw new TypeError("bad")')).toEqual({ ok: false, error: 'TypeError: bad' });
  });
});
