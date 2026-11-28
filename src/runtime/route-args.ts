import mri from 'mri';
import type { ArgsSchema, CLIConfig, MenuLeaf, MenuNode } from '../types.js';
import { coerceArgsAgainstSchema } from './coerce-args.js';

export type RouteResult =
  | {
      readonly kind: 'matched';
      readonly leaf: MenuLeaf<ArgsSchema>;
      readonly path: readonly string[];
      readonly command: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly positionals: readonly string[];
      readonly rest: Readonly<Record<string, unknown>>;
      /** Required args absent from argv (only with `allowMissingRequired`). */
      readonly missing: readonly string[];
    }
  | { readonly kind: 'empty-argv' }
  | { readonly kind: 'missing-command' }
  | { readonly kind: 'unknown-command'; readonly command: string }
  | {
      readonly kind: 'arg-error';
      readonly command: string;
      readonly argName: string;
      readonly reason: string;
    };

/**
 * Parse `argv` against a CLI config, find the matching leaf, and coerce flags
 * against the leaf's declared args schema. Returns a discriminated result with
 * either the matched leaf+args (plus raw positionals and undeclared flags) or a
 * structured failure.
 *
 * Global flags (`--help`, `--version`) are handled by `run` before this is
 * called; here they are simply ignored (never an unknown-flag error).
 */
export function routeArgs(
  config: CLIConfig,
  argv: readonly string[],
  options: { readonly allowMissingRequired?: boolean } = {},
): RouteResult {
  if (argv.length === 0) return { kind: 'empty-argv' };

  const command = firstPositional(argv);
  if (command === undefined) return { kind: 'missing-command' };

  const found = findLeaf(config.menu, command, []);
  if (!found) return { kind: 'unknown-command', command };

  const { leaf, path } = found;
  const schema: ArgsSchema = leaf.args ?? {};

  // Drop the command token from positionals so `ctx._` holds only real positionals.
  const coerced = coerceArgsAgainstSchema(schema, argv, {
    strict: config.strict ?? true,
    dropPositionals: 1,
    ...(options.allowMissingRequired === true ? { allowMissingRequired: true } : {}),
  });

  if (coerced.kind === 'arg-error') {
    return { kind: 'arg-error', command, argName: coerced.argName, reason: coerced.reason };
  }

  return {
    kind: 'matched',
    leaf,
    path,
    command,
    args: coerced.args,
    positionals: coerced.positionals,
    rest: coerced.rest,
    missing: coerced.missing,
  };
}

/** First positional token of argv (the command), if any. */
export function firstPositional(argv: readonly string[]): string | undefined {
  const probe = mri([...argv]);
  const first = probe._[0];
  return typeof first === 'string' && first.length > 0 ? first : undefined;
}

export function findLeaf(
  menu: readonly MenuNode[],
  command: string,
  parentPath: readonly string[],
): { leaf: MenuLeaf<ArgsSchema>; path: readonly string[] } | null {
  for (const node of menu) {
    if ('children' in node) {
      const inner = findLeaf(node.children, command, [...parentPath, node.label]);
      if (inner) return inner;
      continue;
    }
    if ('command' in node && node.command === command) {
      return { leaf: node, path: [...parentPath, node.label] };
    }
  }
  return null;
}
