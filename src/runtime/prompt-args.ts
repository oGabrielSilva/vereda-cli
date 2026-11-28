import { confirm, isCancel, select, text } from '@clack/prompts';
import type { ArgDef } from '../types.js';
import { parseNumber } from './coerce-args.js';

export type ArgPromptResult =
  | { readonly kind: 'ok'; readonly value: unknown }
  | { readonly kind: 'cancelled' };

const REQUIRED_MESSAGE = 'Obrigatório.';
const NUMBER_MESSAGE = 'Digite um número.';

/**
 * Decide whether an interactive caller should prompt for an arg.
 * - Already provided via argv → never prompt (use the provided value).
 * - `prompt: true` → always prompt.
 * - `prompt: false` → never prompt (fall back to default / undefined).
 * - otherwise → prompt only when required. Booleans never prompt by default.
 */
export function shouldPrompt(def: ArgDef, alreadyProvided: boolean): boolean {
  if (alreadyProvided) return false;
  if (def.prompt === true) return true;
  if (def.prompt === false) return false;
  if (def.type === 'boolean') return false;
  return def.required === true;
}

/** Ask for one arg with the right `@clack/prompts` widget for its type. */
export async function promptForArg(name: string, def: ArgDef): Promise<ArgPromptResult> {
  const message = def.description ?? name;
  switch (def.type) {
    case 'boolean': {
      const r = await confirm({ message });
      if (isCancel(r)) return { kind: 'cancelled' };
      return { kind: 'ok', value: r };
    }
    case 'string': {
      const isRequired = def.required === true;
      const opts: Parameters<typeof text>[0] = { message };
      if (def.default !== undefined) opts.initialValue = def.default;
      if (isRequired) {
        opts.validate = (value) => ((value ?? '').length === 0 ? REQUIRED_MESSAGE : undefined);
      }
      const r = await text(opts);
      if (isCancel(r)) return { kind: 'cancelled' };
      return { kind: 'ok', value: r };
    }
    case 'number': {
      const isRequired = def.required === true;
      const opts: Parameters<typeof text>[0] = { message };
      if (def.default !== undefined) opts.initialValue = String(def.default);
      opts.validate = (value) => {
        const raw = value ?? '';
        if (raw.trim() === '') return isRequired ? REQUIRED_MESSAGE : undefined;
        return parseNumber(raw) === undefined ? NUMBER_MESSAGE : undefined;
      };
      const r = await text(opts);
      if (isCancel(r)) return { kind: 'cancelled' };
      return { kind: 'ok', value: typeof r === 'string' ? parseNumber(r) : undefined };
    }
    case 'enum': {
      const r = await select({
        message,
        options: def.options.map((o) => ({ value: o, label: o })),
      });
      if (isCancel(r)) return { kind: 'cancelled' };
      return { kind: 'ok', value: r };
    }
  }
}
