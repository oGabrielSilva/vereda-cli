import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuLeaf } from '../src/types.js';

const mocks = vi.hoisted(() => {
  const spinnerApi = {
    start: vi.fn(),
    stop: vi.fn(),
    message: vi.fn(),
    error: vi.fn(),
    cancel: vi.fn(),
    clear: vi.fn(),
    isCancelled: false,
  };
  return {
    spinnerApi,
    spinner: vi.fn(() => spinnerApi),
    confirm: vi.fn(),
    isCancel: vi.fn(() => false),
  };
});

vi.mock('@clack/prompts', () => ({
  updateSettings: vi.fn(),
  spinner: mocks.spinner,
  confirm: mocks.confirm,
  isCancel: mocks.isCancel,
  text: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
}));

const { executeAction } = await import('../src/runtime/execute.js');
const { applyTheme } = await import('../src/theme/apply.js');

const theme = applyTheme(undefined);
let stderr: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Object.values(mocks.spinnerApi).forEach((v) => {
    if (typeof v === 'function' && 'mockReset' in v) v.mockReset();
  });
  mocks.spinner.mockClear();
  stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  stderr.mockRestore();
});

function leaf(action: MenuLeaf['action']): MenuLeaf {
  return { label: 'X', command: 'x', action };
}

const stderrText = (): string => stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');

describe('executeAction — spinner cleanup', () => {
  it('clears a spinner left running when the action throws', async () => {
    const outcome = await executeAction({
      leaf: leaf((ctx) => {
        ctx.spinner('Trabalhando...');
        throw new Error('boom');
      }),
      args: {},
      theme,
    });

    expect(outcome.kind).toBe('error');
    expect(mocks.spinnerApi.clear).toHaveBeenCalledOnce();
    expect(stderrText()).toContain('Algo deu errado.');
  });

  it('stops a spinner the action forgot to stop on success', async () => {
    const outcome = await executeAction({
      leaf: leaf((ctx) => {
        ctx.spinner('Trabalhando...');
      }),
      args: {},
      theme,
    });

    expect(outcome.kind).toBe('ok');
    expect(mocks.spinnerApi.stop).toHaveBeenCalledOnce();
    expect(mocks.spinnerApi.clear).not.toHaveBeenCalled();
  });

  it('leaves alone a spinner the action already finished', async () => {
    await executeAction({
      leaf: leaf((ctx) => {
        const s = ctx.spinner('Trabalhando...');
        s.success('Pronto.');
        throw new Error('depois do spinner');
      }),
      args: {},
      theme,
    });

    expect(mocks.spinnerApi.stop).toHaveBeenCalledOnce();
    expect(mocks.spinnerApi.clear).not.toHaveBeenCalled();
  });
});

describe('executeAction — Ctrl+C (SIGINT) during the action', () => {
  it('resolves cancelled, aborts ctx.signal and clears active spinners', async () => {
    let seenSignal: AbortSignal | undefined;
    const pending = executeAction({
      leaf: leaf(async (ctx) => {
        seenSignal = ctx.signal;
        ctx.spinner('Baixando...');
        await new Promise(() => undefined); // never settles
      }),
      args: {},
      theme,
    });

    await new Promise((r) => setTimeout(r, 0));
    process.emit('SIGINT');
    const outcome = await pending;

    expect(outcome.kind).toBe('cancelled');
    expect(seenSignal?.aborted).toBe(true);
    expect(mocks.spinnerApi.clear).toHaveBeenCalledOnce();
  });

  it('removes its SIGINT listener once the action settles', async () => {
    const before = process.listenerCount('SIGINT');
    await executeAction({ leaf: leaf(() => undefined), args: {}, theme });
    expect(process.listenerCount('SIGINT')).toBe(before);
  });

  it('does not call onActionError on cancel', async () => {
    const onActionError = vi.fn();
    const pending = executeAction({
      leaf: leaf(() => new Promise<void>(() => undefined)),
      args: {},
      theme,
      onActionError,
    });
    await new Promise((r) => setTimeout(r, 0));
    process.emit('SIGINT');
    await pending;
    expect(onActionError).not.toHaveBeenCalled();
  });
});

describe('executeAction — error reporting', () => {
  it('calls onActionError instead of printing the generic message', async () => {
    const onActionError = vi.fn();
    const err = new Error('secret');
    const outcome = await executeAction({
      leaf: leaf(() => {
        throw err;
      }),
      args: { a: 1 },
      theme,
      onActionError,
    });

    expect(outcome).toEqual({ kind: 'error', error: err });
    expect(onActionError).toHaveBeenCalledWith(err, { command: 'x', args: { a: 1 } });
    expect(stderrText()).not.toContain('Algo deu errado.');
    expect(stderrText()).not.toContain('secret');
  });

  it('swallows a throwing onActionError', async () => {
    const outcome = await executeAction({
      leaf: leaf(() => {
        throw new Error('a');
      }),
      args: {},
      theme,
      onActionError: () => {
        throw new Error('b');
      },
    });
    expect(outcome.kind).toBe('error');
  });
});

describe('executeAction — Ctrl+C as a keypress while a spinner blocks stdin', () => {
  it('aborts ctx.signal (exit code is fixed up by the key-cancel guard)', async () => {
    const origTty = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    let seen: AbortSignal | undefined;
    let release: () => void = () => undefined;
    const pending = executeAction({
      leaf: leaf(async (ctx) => {
        seen = ctx.signal;
        ctx.spinner('Baixando...');
        await new Promise<void>((r) => (release = r));
      }),
      args: {},
      theme,
    });
    await new Promise((r) => setTimeout(r, 0));
    process.stdin.emit('keypress', '\u0003', { name: 'c', ctrl: true });
    expect(seen?.aborted).toBe(true);
    release();
    await pending;
    expect(process.stdin.listenerCount('keypress')).toBe(0);
    Object.defineProperty(process.stdin, 'isTTY', { value: origTty, configurable: true });
  });
});
