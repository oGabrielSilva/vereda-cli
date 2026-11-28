import {
  confirm,
  isCancel,
  multiselect as clackMultiselect,
  select as clackSelect,
  spinner as clackSpinner,
  text as clackText,
} from '@clack/prompts';
import pc from 'picocolors';
import { resolveColorizer } from '../renderer/ansi.js';
import type {
  ActionContext,
  ActionLog,
  ActionSpinner,
  ArgsSchema,
  InferArgs,
  MultiselectPromptOptions,
  SelectPromptOptions,
  TextPromptOptions,
  ThemeConfig,
} from '../types.js';

export interface CreateCtxOpts {
  readonly command: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly positionals?: readonly string[];
  readonly rest?: Readonly<Record<string, unknown>>;
  readonly theme?: ThemeConfig;
  /**
   * Tracks spinners opened by the action so the runner can stop them when the
   * action settles, throws or is cancelled. Optional for standalone use.
   */
  readonly spinners?: SpinnerRegistry;
  /** Aborted when the user presses Ctrl+C while the action runs. */
  readonly signal?: AbortSignal;
}

/**
 * Set of spinners currently animating. `finish('stop')` stops them quietly
 * (action returned without stopping its spinner); `finish('clear')` erases them
 * (action threw or was cancelled, so no success/error line is printed for them).
 */
export interface SpinnerRegistry {
  finish(mode: 'stop' | 'clear'): void;
  readonly size: number;
}

interface TrackedSpinner {
  stop(): void;
  clear(): void;
}

export function createSpinnerRegistry(): SpinnerRegistry & {
  add(s: TrackedSpinner): void;
  delete(s: TrackedSpinner): void;
} {
  const active = new Set<TrackedSpinner>();
  return {
    add: (s) => active.add(s),
    delete: (s) => active.delete(s),
    get size() {
      return active.size;
    },
    finish(mode) {
      for (const s of [...active]) {
        active.delete(s);
        if (mode === 'stop') s.stop();
        else s.clear();
      }
    },
  };
}

type InternalRegistry = ReturnType<typeof createSpinnerRegistry>;

/**
 * Build the `ctx` object passed to an action callback.
 *
 * `args` is trusted to have been coerced by `route-args` against the leaf's schema —
 * the type assertion to `InferArgs<TArgs>` reflects that contract.
 */
export function createCtx<TArgs extends ArgsSchema>(opts: CreateCtxOpts): ActionContext<TArgs> {
  const colors = resolveLogColors(opts.theme);

  return {
    args: opts.args as InferArgs<TArgs>,
    command: opts.command,
    _: opts.positionals ?? [],
    rest: opts.rest ?? {},
    signal: opts.signal ?? new AbortController().signal,

    confirm: async ({ message, initialValue }) => {
      const result = await confirm(
        initialValue === undefined ? { message } : { message, initialValue },
      );
      if (isCancel(result)) return false;
      return result;
    },

    text: (opts) => clackText(toTextOpts(opts)),

    select: <T>(opts: SelectPromptOptions<T>) => clackSelect<T>(toSelectOpts(opts)),

    multiselect: <T>(opts: MultiselectPromptOptions<T>) =>
      clackMultiselect<T>(toMultiselectOpts(opts)),

    isCancel: (value): value is symbol => isCancel(value),

    spinner: (initialMessage) =>
      buildSpinner(initialMessage, opts.spinners as InternalRegistry | undefined),

    log: buildLog(colors),
  };
}

function toTextOpts(opts: TextPromptOptions): Parameters<typeof clackText>[0] {
  const out: Parameters<typeof clackText>[0] = { message: opts.message };
  if (opts.placeholder !== undefined) out.placeholder = opts.placeholder;
  if (opts.initialValue !== undefined) out.initialValue = opts.initialValue;
  if (opts.defaultValue !== undefined) out.defaultValue = opts.defaultValue;
  if (opts.validate !== undefined) {
    const validate = opts.validate;
    out.validate = (value) => validate(value ?? '') ?? undefined;
  }
  return out;
}

// @clack/prompts types `options` as a conditional `Option<Value>` that doesn't
// unify with a plain object literal under a generic `Value` + exactOptionalPropertyTypes,
// so we build the option objects and cast the array to the param type.
type SelectOpts<T> = Parameters<typeof clackSelect<T>>[0];
type MultiselectOpts<T> = Parameters<typeof clackMultiselect<T>>[0];

function toClackOptions<T>(
  options: SelectPromptOptions<T>['options'],
): SelectOpts<T>['options'] {
  return options.map((o) => {
    const opt: { value: T; label: string; hint?: string } = { value: o.value, label: o.label };
    if (o.hint !== undefined) opt.hint = o.hint;
    return opt;
  }) as SelectOpts<T>['options'];
}

function toSelectOpts<T>(opts: SelectPromptOptions<T>): SelectOpts<T> {
  const out: SelectOpts<T> = {
    message: opts.message,
    options: toClackOptions(opts.options),
  };
  if (opts.initialValue !== undefined) out.initialValue = opts.initialValue;
  if (opts.maxItems !== undefined) out.maxItems = opts.maxItems;
  return out;
}

function toMultiselectOpts<T>(opts: MultiselectPromptOptions<T>): MultiselectOpts<T> {
  const out: MultiselectOpts<T> = {
    message: opts.message,
    options: toClackOptions(opts.options),
  };
  if (opts.initialValues !== undefined) out.initialValues = [...opts.initialValues];
  if (opts.required !== undefined) out.required = opts.required;
  if (opts.maxItems !== undefined) out.maxItems = opts.maxItems;
  return out;
}

function buildSpinner(initialMessage: string | undefined, registry?: InternalRegistry): ActionSpinner {
  const s = clackSpinner();
  let running = false;
  const tracked: TrackedSpinner = {
    stop: () => {
      running = false;
      s.stop();
    },
    clear: () => {
      running = false;
      if (typeof s.clear === 'function') s.clear();
      else s.stop();
    },
  };
  const start = (msg?: string): void => {
    if (running) return;
    running = true;
    registry?.add(tracked);
    s.start(msg);
  };
  const settle = (): void => {
    running = false;
    registry?.delete(tracked);
  };

  if (initialMessage !== undefined) start(initialMessage);
  return {
    start: (msg) => start(msg),
    update: (msg) => {
      if (!running) start(msg);
      else s.message(msg);
    },
    success: (msg) => {
      settle();
      s.stop(msg);
    },
    error: (msg) => {
      settle();
      s.error(msg);
    },
    stop: () => {
      settle();
      s.stop();
    },
  };
}

interface LogColors {
  info: (text: string) => string;
  warn: (text: string) => string;
  error: (text: string) => string;
}

function buildLog(colors: LogColors): ActionLog {
  return {
    info: (msg) => {
      process.stdout.write(`${colors.info('i')} ${msg}\n`);
    },
    warn: (msg) => {
      process.stdout.write(`${colors.warn('!')} ${msg}\n`);
    },
    error: (msg) => {
      process.stderr.write(`${colors.error('x')} ${msg}\n`);
    },
  };
}

// Same resolver as the menu renderer, so NO_COLOR also disables custom
// function colorizers in ctx.log.
function resolveLogColors(theme?: ThemeConfig): LogColors {
  const c = theme?.colors;
  return {
    info: resolveColorizer(c?.primary, pc.cyan),
    warn: resolveColorizer(c?.warning, pc.yellow),
    error: resolveColorizer(c?.error, pc.red),
  };
}

