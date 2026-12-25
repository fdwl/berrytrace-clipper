import { describe, expect, it, vi } from 'vitest';
import { runPageEval, wrapAsExpression, wrapAsStatements, type PageEvalDeps } from './pageEval';

const target = { tabId: 7 };

function deps(evalResult: unknown, us?: PageEvalDeps['userScriptsExecute']): PageEvalDeps & { executeScript: ReturnType<typeof vi.fn> } {
  return {
    executeScript: vi.fn(async () => [{ result: evalResult }]),
    userScriptsExecute: us,
    interpExecute: vi.fn(async () => [{ result: { ok: true, value: 'by-interp' } }]),
  } as never;
}

describe('runPageEval', () => {
  it('页面准 eval：只走 eval，不碰 userScripts', async () => {
    const us = vi.fn();
    const r = await runPageEval(deps({ ok: true, value: 3 }, us), target, '1+2');
    expect(r).toEqual({ ok: true, value: 3, via: 'eval' });
    expect(us).not.toHaveBeenCalled();
  });

  it('用户代码自己报错（不是 eval 被拦）：照实回错，不换路重跑', async () => {
    const us = vi.fn();
    const r = await runPageEval(deps({ ok: false, error: 'EvalError: x' }, us), target, 'eval("x")');
    expect(r.ok).toBe(false);
    expect(r.via).toBe('eval');
    expect(us).not.toHaveBeenCalled();
  });

  it('eval 被拦 + 备用路可用：改走 userScripts，表达式形式拿到值', async () => {
    const us = vi.fn(async () => [{ result: { __btPageEval: 1, ok: true, value: 'hi' } }]);
    const r = await runPageEval(deps({ ok: false, evalBlocked: true, error: 'CSP' }, us), target, 'document.title');
    expect(r).toMatchObject({ ok: true, value: 'hi', via: 'userScripts', evalBlocked: true });
    expect(us).toHaveBeenCalledTimes(1);
    expect((us.mock.calls[0] as unknown[])[0]).toMatchObject({ target, world: 'MAIN' });
  });

  it('表达式形式回 null（多条语句）：改按语句形式跑，拿完成值', async () => {
    const us = vi.fn()
      .mockResolvedValueOnce([{ result: null }])
      .mockResolvedValueOnce([{ result: 42 }]);
    const r = await runPageEval(deps({ ok: false, evalBlocked: true }, us), target, 'var a=1; a+41');
    expect(r).toMatchObject({ ok: true, value: 42, via: 'userScripts' });
    expect(us.mock.calls[1][0].js[0].code).toContain('var a=1; a+41');
  });

  it('语句形式抛错：回错误原文', async () => {
    const us = vi.fn()
      .mockResolvedValueOnce([{ result: null }])
      .mockResolvedValueOnce([{ result: { __btPageEvalError: 'Error: boom' } }]);
    const r = await runPageEval(deps({ ok: false, evalBlocked: true }, us), target, 'throw new Error("boom")');
    expect(r).toMatchObject({ ok: false, error: 'Error: boom' });
  });

  it('语句形式得 null 且标记没写上：判成没执行（语法错），不当成功', async () => {
    const us = vi.fn()
      .mockResolvedValueOnce([{ result: null }])
      .mockResolvedValueOnce([{ result: null }])
      .mockResolvedValueOnce([{ result: false }]);
    const r = await runPageEval(deps({ ok: false, evalBlocked: true }, us), target, 'this is not js');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('没有执行');
  });

  it('语句形式得 null 且标记写上了：就是 null', async () => {
    const us = vi.fn()
      .mockResolvedValueOnce([{ result: null }])
      .mockResolvedValueOnce([{ result: null }])
      .mockResolvedValueOnce([{ result: true }]);
    const r = await runPageEval(deps({ ok: false, evalBlocked: true }, us), target, 'var x; x');
    expect(r).toMatchObject({ ok: true, value: null });
  });

  it('eval 被拦 + 没开「允许用户脚本」：自动走解释器，不要求用户做任何事', async () => {
    const d = deps({ ok: false, evalBlocked: true, error: 'unsafe-eval' });
    const r = await runPageEval(d, target, '1');
    expect(r).toMatchObject({ ok: true, value: 'by-interp', via: 'interp', evalBlocked: true });
    expect(d.interpExecute).toHaveBeenCalledWith(target, '1');
  });
});

describe('包装', () => {
  it('末尾是行注释也不吞掉右括号', () => {
    expect(wrapAsExpression('1 // c')).toContain('1 // c\n))');
    expect(wrapAsStatements('1 // c', 'm')).toContain('1 // c\n}catch');
  });
});
