import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CLIConfig } from '../src/types.js';

const mocks = vi.hoisted(() => ({
  navigateMenu: vi.fn(),
  cancel: vi.fn(),
  confirm: vi.fn(),
  spinner: vi.fn(() => ({
    start: vi.fn(),
    stop: vi.fn(),
    message: vi.fn(),
    error: vi.fn(),
  })),
  updateSettings: vi.fn(),
  isCancel: vi.fn((_value: unknown): boolean => false),
  text: vi.fn(),
}));

vi.mock('../src/runtime/render-menu.js', () => ({
  navigateMenu: mocks.navigateMenu,
}));

vi.mock('@clack/prompts', () => ({
  cancel: mocks.cancel,
  confirm: mocks.confirm,
  spinner: mocks.spinner,
  updateSettings: mocks.updateSettings,
  isCancel: mocks.isCancel,
  text: mocks.text,
  select: vi.fn(),
  multiselect: vi.fn(),
}));

const { run } = await import('../src/runtime/run.js');

const noop = () => undefined;

let stderr: ReturnType<typeof vi.spyOn>;
let stdout: ReturnType<typeof vi.spyOn>;

// Interactivity is decided by TTY flags AND the absence of CI / FORCE_NO_TTY.
// The runner sets CI=true, which would force the "non-interactive" branch even
// when a test stubs isTTY=true. Neutralize those flags here so interactivity is
// driven solely by the isTTY stubs each test sets; restore afterwards.
let savedCi: string | undefined;
let savedForceNoTty: string | undefined;

beforeEach(() => {
  Object.values(mocks).forEach((m) => {
    if (typeof m === 'function' && 'mockReset' in m) m.mockReset();
  });
  stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  savedCi = process.env.CI;
  savedForceNoTty = process.env.FORCE_NO_TTY;
  delete process.env.CI;
  delete process.env.FORCE_NO_TTY;
});

afterEach(() => {
  stderr.mockRestore();
  stdout.mockRestore();
  if (savedCi === undefined) delete process.env.CI;
  else process.env.CI = savedCi;
  if (savedForceNoTty === undefined) delete process.env.FORCE_NO_TTY;
  else process.env.FORCE_NO_TTY = savedForceNoTty;
});

describe('run — config validation', () => {
  it('returns 2 with explanation on invalid config (duplicate command)', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      menu: [
        { label: 'A', command: 'a', action: noop },
        { label: 'B', command: 'a', action: noop },
      ],
    };
    const code = await run(cfg, []);
    expect(code).toBe(2);
    const stderrCalls = stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    expect(stderrCalls).toContain('duplicate_command');
  });
});

describe('run — argv routing (argv-only mode forces this path even in TTY)', () => {
  it('runs matched leaf action and returns 0', async () => {
    const action = vi.fn();
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      menu: [{ label: 'Build', command: 'build', action }],
    };
    const code = await run(cfg, ['build']);
    expect(code).toBe(0);
    expect(action).toHaveBeenCalledOnce();
  });

  it('returns 1 on unknown command', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    const code = await run(cfg, ['bogus']);
    expect(code).toBe(1);
  });

  it('returns 1 on arg error (required missing)', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      menu: [
        {
          label: 'Convert',
          command: 'convert',
          args: { file: { type: 'string', required: true } },
          action: noop,
        },
      ],
    };
    const code = await run(cfg, ['convert']);
    expect(code).toBe(1);
    const stderrCalls = stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    expect(stderrCalls).toContain('obrigatório');
  });

  it('prints help and returns 0 on empty argv (argv-only mode)', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    const code = await run(cfg, []);
    expect(code).toBe(0);
    const stdoutCalls = stdout.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    expect(stdoutCalls).toContain('Uso: mycli');
  });
});

describe('run — interactive-only without TTY', () => {
  it('returns 2 with TTY error', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'interactive-only',
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    // process.stdin.isTTY likely false in vitest environment
    const code = await run(cfg, []);
    expect(code).toBe(2);
    const stderrCalls = stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    expect(stderrCalls).toContain('TTY');
  });
});

describe('run — interactive menu mode', () => {
  it('returns 130 when navigateMenu resolves cancelled', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'interactive-only',
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    // Force interactive: stub process.stdin.isTTY and process.stdout.isTTY
    const origStdin = process.stdin.isTTY;
    const origStdout = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

    mocks.navigateMenu.mockResolvedValueOnce({ kind: 'cancelled' });
    const code = await run(cfg, []);

    expect(code).toBe(130);
    expect(mocks.cancel).toHaveBeenCalled();

    Object.defineProperty(process.stdin, 'isTTY', { value: origStdin, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: origStdout, configurable: true });
  });

  it('returns 0 when navigateMenu resolves completed', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'interactive-only',
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    const origStdin = process.stdin.isTTY;
    const origStdout = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

    mocks.navigateMenu.mockResolvedValueOnce({ kind: 'completed', command: 'x' });
    const code = await run(cfg, []);

    expect(code).toBe(0);

    Object.defineProperty(process.stdin, 'isTTY', { value: origStdin, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: origStdout, configurable: true });
  });

  it('passes argv and strict through to navigateMenu', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'interactive-only',
      strict: false,
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    const origStdin = process.stdin.isTTY;
    const origStdout = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

    mocks.navigateMenu.mockResolvedValueOnce({ kind: 'exited' });
    await run(cfg, ['x', '--path', 'p']);

    const passed = mocks.navigateMenu.mock.calls[0]?.[0] as {
      argv: readonly string[];
      strict: boolean;
    };
    expect(passed.argv).toEqual(['x', '--path', 'p']);
    expect(passed.strict).toBe(false);

    Object.defineProperty(process.stdin, 'isTTY', { value: origStdin, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: origStdout, configurable: true });
  });
});

describe('run — action throws', () => {
  it('returns 1 and writes generic error message (not the raw err.message)', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      menu: [
        {
          label: 'Boom',
          command: 'boom',
          action: () => {
            throw new Error('kaboom internal secret');
          },
        },
      ],
    };
    const code = await run(cfg, ['boom']);
    expect(code).toBe(1);
    const stderrCalls = stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    // The raw error must not be exposed to end users by default.
    expect(stderrCalls).not.toContain('kaboom');
    // The generic themed error message is what surfaces.
    expect(stderrCalls).toContain('Algo deu errado');
  });

  it('calls onActionError handler with the original error and context', async () => {
    const handler = vi.fn();
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      onActionError: handler,
      menu: [
        {
          label: 'Boom',
          command: 'boom',
          args: { x: { type: 'string', required: true } },
          action: () => {
            throw new Error('internal failure');
          },
        },
      ],
    };
    const code = await run(cfg, ['boom', '--x', 'value']);
    expect(code).toBe(1);
    expect(handler).toHaveBeenCalledOnce();
    const call = handler.mock.calls[0] as [unknown, { command: string; args: Record<string, unknown> }];
    expect(call[0]).toBeInstanceOf(Error);
    expect((call[0] as Error).message).toBe('internal failure');
    expect(call[1]).toEqual({ command: 'boom', args: { x: 'value' } });

    // Handler suppresses default stderr output.
    const stderrCalls = stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');
    expect(stderrCalls).not.toContain('Algo deu errado');
  });
});

describe('run — theme is applied (updateSettings called)', () => {
  it('forwards messages and aliases when theme is set', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      theme: { messages: { cancel: 'Pare!' } },
      menu: [{ label: 'X', command: 'x', action: noop }],
    };
    await run(cfg, ['x']);
    expect(mocks.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ messages: { cancel: 'Pare!', error: 'Algo deu errado.' } }),
    );
  });
});

const stdoutText = (): string => stdout.mock.calls.map((c: unknown[]) => String(c[0])).join('');
const stderrText = (): string => stderr.mock.calls.map((c: unknown[]) => String(c[0])).join('');

function withTty<T>(fn: () => Promise<T>): Promise<T> {
  const origStdin = process.stdin.isTTY;
  const origStdout = process.stdout.isTTY;
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  return fn().finally(() => {
    Object.defineProperty(process.stdin, 'isTTY', { value: origStdin, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: origStdout, configurable: true });
  });
}

describe('run — auto mode in a TTY routes a known command directly', () => {
  it('runs the leaf without opening the menu', async () => {
    const action = vi.fn();
    const cfg: CLIConfig = {
      name: 'mycli',
      menu: [
        { label: 'Build', command: 'build', args: { watch: { type: 'boolean' } }, action },
      ],
    };
    const code = await withTty(() => run(cfg, ['build', '--watch']));
    expect(code).toBe(0);
    expect(mocks.navigateMenu).not.toHaveBeenCalled();
    expect(action.mock.calls[0]?.[0].args).toEqual({ watch: true });
  });

  it('prompts for a missing required arg instead of failing', async () => {
    const action = vi.fn();
    mocks.text.mockResolvedValueOnce('dist');
    const cfg: CLIConfig = {
      name: 'mycli',
      menu: [
        {
          label: 'Build',
          command: 'build',
          args: { out: { type: 'string', required: true } },
          action,
        },
      ],
    };
    const code = await withTty(() => run(cfg, ['build']));
    expect(code).toBe(0);
    expect(mocks.text).toHaveBeenCalledOnce();
    expect(action.mock.calls[0]?.[0].args).toEqual({ out: 'dist' });
  });

  it('returns 130 when the missing-arg prompt is cancelled', async () => {
    const cancelValue = Symbol('cancel');
    mocks.text.mockResolvedValueOnce(cancelValue);
    mocks.isCancel.mockImplementation((v: unknown) => v === cancelValue);
    const action = vi.fn();
    const cfg: CLIConfig = {
      name: 'mycli',
      menu: [
        {
          label: 'Build',
          command: 'build',
          args: { out: { type: 'string', required: true } },
          action,
        },
      ],
    };
    const code = await withTty(() => run(cfg, ['build']));
    expect(code).toBe(130);
    expect(action).not.toHaveBeenCalled();
  });

  it('still fails a required arg with prompt:false', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      menu: [
        {
          label: 'Build',
          command: 'build',
          args: { token: { type: 'string', required: true, prompt: false } },
          action: noop,
        },
      ],
    };
    const code = await withTty(() => run(cfg, ['build']));
    expect(code).toBe(1);
    expect(mocks.text).not.toHaveBeenCalled();
  });

  it('returns 1 on unknown command instead of silently opening the menu', async () => {
    const cfg: CLIConfig = { name: 'mycli', menu: [{ label: 'X', command: 'x', action: noop }] };
    const code = await withTty(() => run(cfg, ['bogus']));
    expect(code).toBe(1);
    expect(mocks.navigateMenu).not.toHaveBeenCalled();
    expect(stderrText()).toContain('Comando desconhecido: bogus');
  });

  it('opens the menu when argv has no command', async () => {
    mocks.navigateMenu.mockResolvedValueOnce({ kind: 'exited' });
    const cfg: CLIConfig = { name: 'mycli', menu: [{ label: 'X', command: 'x', action: noop }] };
    const code = await withTty(() => run(cfg, []));
    expect(code).toBe(0);
    expect(mocks.navigateMenu).toHaveBeenCalledOnce();
  });
});

describe('run — flags without a command (non-TTY)', () => {
  it('returns 1 and prints help to stderr', async () => {
    const cfg: CLIConfig = { name: 'mycli', menu: [{ label: 'X', command: 'x', action: noop }] };
    const code = await run(cfg, ['--verbose']);
    expect(code).toBe(1);
    expect(stderrText()).toContain('Uso: mycli');
  });
});

describe('run — --help', () => {
  const cfg: CLIConfig = {
    name: 'mycli',
    menu: [
      {
        label: 'Deploy',
        hint: 'sobe a build',
        command: 'deploy',
        args: {
          env: { type: 'enum', options: ['prod', 'staging'], required: true },
          region: { type: 'string', default: 'us-east-1' },
          dry: { type: 'boolean', alias: 'd' },
        },
        action: vi.fn(),
      },
    ],
  };

  it.each([['--help'], ['-h']])('%s with no command prints the command list (exit 0)', async (flag) => {
    const code = await run(cfg, [flag]);
    expect(code).toBe(0);
    expect(stdoutText()).toContain('Uso: mycli <comando>');
    expect(stdoutText()).toContain('deploy');
  });

  it('<command> --help prints that leaf’s options and does not run it', async () => {
    const code = await run(cfg, ['deploy', '--help']);
    expect(code).toBe(0);
    const out = stdoutText();
    expect(out).toContain('Uso: mycli deploy');
    expect(out).toContain('--env <prod|staging>');
    expect(out).toContain('obrigatório');
    expect(out).toContain('--region <texto>');
    expect(out).toContain('padrão: us-east-1');
    expect(out).toContain('-d, --dry');
    const leaf = cfg.menu[0] as unknown as { action: ReturnType<typeof vi.fn> };
    expect(leaf.action).not.toHaveBeenCalled();
  });

  it('works in a TTY too (does not open the menu)', async () => {
    const code = await withTty(() => run(cfg, ['--help']));
    expect(code).toBe(0);
    expect(mocks.navigateMenu).not.toHaveBeenCalled();
  });

  it('unknown command with --help is an error', async () => {
    const code = await run(cfg, ['nope', '--help']);
    expect(code).toBe(1);
  });
});

describe('run — --version', () => {
  it.each([['--version'], ['-v']])('%s prints config.version (exit 0)', async (flag) => {
    const cfg: CLIConfig = { name: 'mycli', version: '1.2.3', menu: [{ label: 'X', command: 'x', action: noop }] };
    const code = await run(cfg, [flag]);
    expect(code).toBe(0);
    expect(stdoutText()).toBe('1.2.3\n');
  });

  it('is an error when no version was configured', async () => {
    const cfg: CLIConfig = { name: 'mycli', menu: [{ label: 'X', command: 'x', action: noop }] };
    const code = await run(cfg, ['--version']);
    expect(code).toBe(1);
  });
});

describe('run — Ctrl+C during an argv-routed action', () => {
  it('returns 130 and prints the cancel message', async () => {
    const cfg: CLIConfig = {
      name: 'mycli',
      mode: 'argv-only',
      menu: [{ label: 'Long', command: 'long', action: () => new Promise<void>(() => undefined) }],
    };
    const pending = run(cfg, ['long']);
    await new Promise((r) => setTimeout(r, 0));
    process.emit('SIGINT');
    expect(await pending).toBe(130);
    expect(mocks.cancel).toHaveBeenCalledWith('Operação cancelada.');
  });
});

describe('run — default pt-BR messages reach @clack/prompts', () => {
  it('calls updateSettings even without a theme', async () => {
    const cfg: CLIConfig = { name: 'mycli', mode: 'argv-only', menu: [{ label: 'X', command: 'x', action: noop }] };
    await run(cfg, ['x']);
    expect(mocks.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: { cancel: 'Operação cancelada.', error: 'Algo deu errado.' },
      }),
    );
  });
});
