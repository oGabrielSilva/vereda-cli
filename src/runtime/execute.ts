import type { ResolvedTheme } from '../theme/apply.js';
import type { ActionErrorHandler, ArgsSchema, MenuLeaf, ThemeConfig } from '../types.js';
import { createCtx, createSpinnerRegistry } from './action-ctx.js';
import { installKeyCancelGuard } from './key-cancel-guard.js';
import { restoreTerminal } from './terminal.js';

export type ExecuteOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'cancelled' };

export interface ExecuteOptions {
  readonly leaf: MenuLeaf<ArgsSchema>;
  readonly args: Readonly<Record<string, unknown>>;
  readonly positionals?: readonly string[];
  readonly rest?: Readonly<Record<string, unknown>>;
  readonly theme: ResolvedTheme;
  readonly themeConfig?: ThemeConfig;
  readonly onActionError?: ActionErrorHandler;
}

/**
 * Run one leaf action safely. Shared by argv routing and the interactive menu.
 *
 * - Spinners the action left running are stopped (success) or erased (throw /
 *   cancel), so no animation keeps drawing over the next screen or keeps the
 *   process alive.
 * - Ctrl+C while the action runs aborts `ctx.signal` and resolves `cancelled`
 *   right away (the caller maps it to exit code 130). Without this listener,
 *   a running `@clack/prompts` spinner swallows SIGINT and the CLI exits 0.
 * - Errors go to `onActionError` when given, else a generic themed message;
 *   the raw error is never printed.
 * - The terminal (cursor, raw mode) is restored afterwards in every case.
 */
export async function executeAction(opts: ExecuteOptions): Promise<ExecuteOutcome> {
  const spinners = createSpinnerRegistry();
  const controller = new AbortController();
  const ctx = createCtx({
    command: opts.leaf.command,
    args: opts.args,
    positionals: opts.positionals ?? [],
    rest: opts.rest ?? {},
    spinners,
    signal: controller.signal,
    ...(opts.themeConfig !== undefined ? { theme: opts.themeConfig } : {}),
  });

  let onSigint: (() => void) | undefined;
  const cancelled = new Promise<ExecuteOutcome>((resolve) => {
    onSigint = () => {
      // Clear synchronously: a clack spinner's own SIGINT listener runs right
      // after this one and would print its (untranslated) cancel line.
      spinners.finish('clear');
      controller.abort();
      resolve({ kind: 'cancelled' });
    };
    process.on('SIGINT', onSigint);
  });

  // With a spinner running, clack's input block() turns Ctrl+C into a keypress
  // followed by process.exit(0); the guard aborts the signal and makes that
  // exit report 130. The spinner's own exit handler prints the cancel message.
  const disposeKeyGuard = installKeyCancelGuard({
    input: process.stdin,
    proc: process,
    isArmed: () => spinners.size > 0,
    onCancel: () => controller.abort(),
  });

  const settled = Promise.resolve()
    .then(() => opts.leaf.action(ctx))
    .then(
      (): ExecuteOutcome => ({ kind: 'ok' }),
      (error: unknown): ExecuteOutcome => ({ kind: 'error', error }),
    );

  let outcome: ExecuteOutcome;
  try {
    outcome = await Promise.race([settled, cancelled]);
  } finally {
    if (onSigint !== undefined) process.removeListener('SIGINT', onSigint);
    disposeKeyGuard();
  }

  spinners.finish(outcome.kind === 'ok' ? 'stop' : 'clear');
  restoreTerminal();

  if (outcome.kind === 'error') {
    await reportError(outcome.error, opts);
  }
  return outcome;
}

async function reportError(error: unknown, opts: ExecuteOptions): Promise<void> {
  if (opts.onActionError === undefined) {
    process.stderr.write(`${opts.theme.messages.error}\n`);
    return;
  }
  try {
    await opts.onActionError(error, { command: opts.leaf.command, args: opts.args });
  } catch {
    // A throwing handler must not mask the original failure or crash the menu.
  }
}
