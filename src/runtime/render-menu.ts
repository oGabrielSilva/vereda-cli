import { isMenuCancel, runMenuSelect, type MenuOption } from '../renderer/menu-select.js';
import type { ResolvedTheme } from '../theme/apply.js';
import type {
  ActionErrorHandler,
  ArgsSchema,
  InteractiveBehavior,
  MenuLeaf,
  MenuNode,
  ThemeConfig,
} from '../types.js';
import { coerceArgsAgainstSchema } from './coerce-args.js';
import { executeAction } from './execute.js';
import { promptForArg, shouldPrompt } from './prompt-args.js';
import { firstPositional } from './route-args.js';

export type NavigationResult =
  | { readonly kind: 'completed'; readonly command: string }
  | { readonly kind: 'action-error'; readonly command: string; readonly error: unknown }
  | { readonly kind: 'exited' }
  | { readonly kind: 'cancelled' };

type LevelResult = NavigationResult | { readonly kind: 'back' };

const BACK = Symbol('vereda.back');
const EXIT = Symbol('vereda.exit');

type PickValue = MenuNode | typeof BACK | typeof EXIT;

/** Lines the menu frame needs besides the options (title, bar end, scroll hints). */
const MENU_CHROME_LINES = 4;
const MIN_VISIBLE_ITEMS = 5;

export interface NavigateMenuOptions {
  readonly menu: readonly MenuNode[];
  readonly theme: ResolvedTheme;
  readonly themeConfig?: ThemeConfig;
  readonly rootMessage?: string;
  readonly interactive?: InteractiveBehavior;
  readonly onActionError?: ActionErrorHandler;
  /**
   * Raw argv passed through from `run`. When a chosen leaf's command matches the
   * argv command, args already supplied there pre-fill the leaf and are not
   * prompted. Positionals/undeclared flags surface as `ctx._` / `ctx.rest`.
   */
  readonly argv?: readonly string[];
  readonly strict?: boolean;
}

interface ProvidedArgs {
  readonly command: string | undefined;
  readonly args: Record<string, unknown>;
  readonly positionals: readonly string[];
  readonly rest: Record<string, unknown>;
}

export async function navigateMenu(opts: NavigateMenuOptions): Promise<NavigationResult> {
  const result = await navigateLevel(opts.menu, opts, 0);
  if (result.kind === 'back') return { kind: 'exited' };
  return result;
}

/**
 * How many options fit on screen. Without it a menu taller than the terminal
 * scrolls the frame itself and the redraw breaks.
 */
export function visibleItems(rows: number | undefined = process.stdout.rows): number | undefined {
  if (rows === undefined || rows <= 0) return undefined;
  return Math.max(MIN_VISIBLE_ITEMS, rows - MENU_CHROME_LINES);
}

async function navigateLevel(
  level: readonly MenuNode[],
  opts: NavigateMenuOptions,
  depth: number,
): Promise<LevelResult> {
  // Remember the last pick so the cursor comes back to it after an action
  // or after returning from a submenu.
  let lastPicked: MenuNode | undefined;

  while (true) {
    const options = buildOptions(level, depth);
    const maxItems = visibleItems();
    const picked = await runMenuSelect<PickValue>({
      options,
      message: depth === 0 ? opts.rootMessage ?? 'Menu principal' : 'Submenu',
      theme: opts.theme,
      ...(maxItems !== undefined ? { maxItems } : {}),
      ...(lastPicked !== undefined ? { initialValue: lastPicked } : {}),
    });

    if (isMenuCancel(picked)) return { kind: 'cancelled' };
    if (picked === BACK) return { kind: 'back' };
    if (picked === EXIT) return { kind: 'exited' };

    const node = picked;
    lastPicked = node;
    if ('children' in node) {
      const inner = await navigateLevel(node.children, opts, depth + 1);
      if (inner.kind === 'back') continue;
      return inner;
    }

    const provided = resolveProvided(node, opts);
    const collected = await collectArgs(node, provided.args);
    if (collected === 'cancelled') {
      // User backed out of arg collection — return to this menu, do not exit.
      continue;
    }

    const mode: InteractiveBehavior = opts.interactive ?? 'loop';
    const outcome = await executeAction({
      leaf: node,
      args: collected,
      positionals: provided.positionals,
      rest: provided.rest,
      theme: opts.theme,
      ...(opts.themeConfig !== undefined ? { themeConfig: opts.themeConfig } : {}),
      ...(opts.onActionError !== undefined ? { onActionError: opts.onActionError } : {}),
    });

    // Ctrl+C during an action ends the CLI (exit 130), in any mode.
    if (outcome.kind === 'cancelled') return { kind: 'cancelled' };
    if (mode === 'one-shot') {
      return outcome.kind === 'error'
        ? { kind: 'action-error', command: node.command, error: outcome.error }
        : { kind: 'completed', command: node.command };
    }
  }
}

/**
 * If argv targeted this exact leaf, pre-fill its declared args (and surface raw
 * positionals/undeclared flags). Otherwise return empties — argv for one command
 * must not bleed into a different leaf the user navigated to.
 */
function resolveProvided(leaf: MenuLeaf<ArgsSchema>, opts: NavigateMenuOptions): ProvidedArgs {
  const empty: ProvidedArgs = { command: undefined, args: {}, positionals: [], rest: {} };
  if (opts.argv === undefined || opts.argv.length === 0) return empty;

  const command = firstPositional(opts.argv);
  if (command !== leaf.command) return empty;

  const schema: ArgsSchema = leaf.args ?? {};
  const coerced = coerceArgsAgainstSchema(schema, opts.argv, {
    strict: opts.strict ?? true,
    dropPositionals: 1,
    allowMissingRequired: true,
  });
  if (coerced.kind === 'arg-error') return empty;

  return {
    command,
    args: coerced.args,
    positionals: coerced.positionals,
    rest: coerced.rest,
  };
}

function buildOptions(level: readonly MenuNode[], depth: number): MenuOption<PickValue>[] {
  const opts: MenuOption<PickValue>[] = level.map((n) => {
    const opt: MenuOption<PickValue> = { value: n, label: n.label };
    if (n.hint !== undefined) {
      return { ...opt, hint: n.hint };
    }
    return opt;
  });

  if (depth > 0) {
    opts.push({ value: BACK, label: '↩ Voltar' });
  } else {
    opts.push({ value: EXIT, label: '✖ Sair' });
  }
  return opts;
}

async function collectArgs(
  leaf: MenuLeaf<ArgsSchema>,
  provided: Record<string, unknown>,
): Promise<Record<string, unknown> | 'cancelled'> {
  if (leaf.args === undefined) return { ...provided };
  const collected: Record<string, unknown> = { ...provided };

  for (const [name, def] of Object.entries(leaf.args)) {
    const alreadyProvided = provided[name] !== undefined;
    if (alreadyProvided) continue;

    if (!shouldPrompt(def, alreadyProvided)) {
      // Not prompting: fall back to a default when present.
      if ((def.type === 'string' || def.type === 'number') && def.default !== undefined) {
        collected[name] = def.default;
      }
      continue;
    }

    const result = await promptForArg(name, def);
    if (result.kind === 'cancelled') return 'cancelled';
    if (result.value !== undefined) collected[name] = result.value;
  }
  return collected;
}
