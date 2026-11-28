import mri from 'mri';
import type { ArgDef, ArgsSchema } from '../types.js';

/**
 * Flags handled by `run` itself (`--help` / `-h`, `--version` / `-v`). They are
 * never reported as unknown flags and never land in `rest`.
 */
export const GLOBAL_FLAGS: ReadonlySet<string> = new Set(['help', 'h', 'version', 'v']);

/**
 * Result of coercing argv against an args schema.
 *
 * `args` holds the declared, coerced values (undefined entries omitted).
 * `positionals` holds the raw positionals after the command token.
 * `rest` holds flags present in argv but not declared in the schema — always
 * empty when `strict` is true (an undeclared flag is an error there instead).
 * `missing` lists required args that were absent (only with `allowMissingRequired`).
 */
export type CoerceResult =
  | {
      readonly kind: 'ok';
      readonly args: Record<string, unknown>;
      readonly positionals: string[];
      readonly rest: Record<string, unknown>;
      readonly missing: string[];
    }
  | { readonly kind: 'arg-error'; readonly argName: string; readonly reason: string };

export interface CoerceOptions {
  /**
   * When true (default), a flag not declared in the schema is an `arg-error`.
   * When false, undeclared flags are collected into `rest`.
   */
  readonly strict?: boolean;
  /**
   * How many leading positionals to drop from `_` before exposing it. Used to
   * strip the command token(s) that `route-args` already consumed. Defaults to 0.
   */
  readonly dropPositionals?: number;
  /**
   * When true, a missing required arg is reported in `missing` instead of being
   * an error, so an interactive caller can prompt for it. Defaults to false.
   */
  readonly allowMissingRequired?: boolean;
}

/**
 * Parse `argv` with `mri` against a declared args `schema`, coerce each declared
 * value, and split out positionals (`_`) and undeclared flags (`rest`).
 *
 * Shared by `route-args` (command routing) and the interactive menu (pre-filling
 * args already supplied on the command line) so both honor the same rules.
 */
export function coerceArgsAgainstSchema(
  schema: ArgsSchema,
  argv: readonly string[],
  options: CoerceOptions = {},
): CoerceResult {
  const strict = options.strict ?? true;
  const dropPositionals = options.dropPositionals ?? 0;
  const entries = Object.entries(schema);

  const booleanKeys: string[] = [];
  const stringKeys: string[] = [];
  const alias: Record<string, string> = {};

  for (const [name, def] of entries) {
    // Numbers are read as strings and validated in coerceOne, so "abc" or "1e"
    // become a clear error instead of whatever mri guesses.
    if (def.type === 'boolean') booleanKeys.push(name);
    else stringKeys.push(name);
    if (def.alias !== undefined) alias[def.alias] = name;
  }

  const parsed = mri<Record<string, unknown>>([...argv], {
    boolean: booleanKeys,
    string: stringKeys,
    alias,
  });

  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const [name, def] of entries) {
    const value = coerceOne(name, def, parsed[name], options.allowMissingRequired === true);
    if ('error' in value) {
      return { kind: 'arg-error', argName: name, reason: value.error };
    }
    if ('missing' in value) {
      missing.push(name);
      continue;
    }
    if (value.value !== undefined) {
      args[name] = value.value;
    }
  }

  const known = new Set<string>([...entries.map(([name]) => name), ...Object.keys(alias)]);
  const rest: Record<string, unknown> = {};
  for (const key of Object.keys(parsed)) {
    if (key === '_' || known.has(key) || GLOBAL_FLAGS.has(key)) continue;
    if (strict) {
      return { kind: 'arg-error', argName: key, reason: `Flag desconhecida: ${flagName(key)}` };
    }
    rest[key] = parsed[key];
  }

  const rawPositionals = Array.isArray(parsed._) ? parsed._.map(String) : [];
  const positionals = rawPositionals.slice(dropPositionals);

  return { kind: 'ok', args, positionals, rest, missing };
}

function flagName(key: string): string {
  return key.length === 1 ? `-${key}` : `--${key}`;
}

type CoerceOne = { value: unknown } | { error: string } | { missing: true };

function coerceOne(name: string, def: ArgDef, raw: unknown, allowMissing: boolean): CoerceOne {
  const isRequired = 'required' in def && def.required === true;
  const isMissing = raw === undefined || raw === null || raw === '';

  if (isMissing) {
    if ((def.type === 'string' || def.type === 'number') && def.default !== undefined) {
      return { value: def.default };
    }
    if (isRequired) {
      if (allowMissing) return { missing: true };
      return { error: `Argumento obrigatório ausente: --${name}.` };
    }
    return { value: undefined };
  }

  if (Array.isArray(raw)) {
    return { error: `--${name} foi informado mais de uma vez.` };
  }

  switch (def.type) {
    case 'boolean':
      return { value: Boolean(raw) };
    case 'string': {
      if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
        return { error: `Valor inválido para --${name}.` };
      }
      return { value: typeof raw === 'string' ? raw : String(raw) };
    }
    case 'number': {
      const n = parseNumber(raw);
      if (n === undefined) {
        return { error: `Valor inválido para --${name} (esperado um número).` };
      }
      return { value: n };
    }
    case 'enum': {
      if (typeof raw !== 'string') {
        return { error: `Valor inválido para --${name} (esperado string).` };
      }
      if (!def.options.includes(raw)) {
        return {
          error: `Valor "${raw}" não é permitido em --${name}. Use: ${def.options.join(', ')}.`,
        };
      }
      return { value: raw };
    }
  }
}

/** Parse a finite number from user input; `undefined` when it is not one. */
export function parseNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : undefined;
}
