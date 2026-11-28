import type { EventEmitter } from 'node:events';

const EXIT_CANCELLED = 130;

interface KeyInfo {
  readonly name?: string;
  readonly ctrl?: boolean;
  readonly sequence?: string;
}

export interface KeyCancelGuardOptions {
  /** Where `@clack/core` reads keys from (process.stdin). */
  readonly input: EventEmitter & { readonly isTTY?: boolean };
  /** The process whose `exit` event and `exitCode` are adjusted. */
  readonly proc: EventEmitter & { exitCode?: number | string | null | undefined };
  /** True while a spinner (and therefore clack's input `block()`) is active. */
  readonly isArmed: () => boolean;
  /** Called synchronously when Ctrl+C is pressed while armed. */
  readonly onCancel: () => void;
}

/**
 * While a `@clack/prompts` spinner runs, `@clack/core`'s `block()` puts stdin in
 * raw mode, so Ctrl+C arrives as a keypress (no SIGINT) and `block()` calls
 * `process.exit(0)` itself — a cancelled CLI would report success.
 *
 * This guard sees that keypress first (prepended listener), runs `onCancel`
 * (abort the action's signal), and on the `exit` that follows sets the exit code
 * to 130. Node uses `process.exitCode` as changed by `exit` listeners.
 *
 * Returns a function that removes both listeners.
 */
export function installKeyCancelGuard(opts: KeyCancelGuardOptions): () => void {
  if (opts.input.isTTY !== true) return () => undefined;

  let cancelled = false;
  const onKey = (str: unknown, key: KeyInfo | undefined): void => {
    if (!opts.isArmed()) return;
    const isCtrlC = (key?.ctrl === true && key.name === 'c') || str === '\x03';
    if (!isCtrlC) return;
    cancelled = true;
    opts.onCancel();
  };
  const onExit = (): void => {
    if (cancelled) opts.proc.exitCode = EXIT_CANCELLED;
  };

  opts.input.prependListener('keypress', onKey);
  opts.proc.on('exit', onExit);
  return () => {
    opts.input.removeListener('keypress', onKey);
    opts.proc.removeListener('exit', onExit);
  };
}
