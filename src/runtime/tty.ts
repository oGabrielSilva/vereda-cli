import type { ArgDef, ArgsSchema, CLIConfig, CliMode, MenuLeaf, MenuNode } from '../types.js';
import { firstPositional } from './route-args.js';

export interface InteractiveEnv {
  readonly stdin?: { readonly isTTY?: boolean };
  readonly stdout?: { readonly isTTY?: boolean };
  readonly env: Readonly<NodeJS.ProcessEnv>;
}

export type ModeDecision =
  | { readonly kind: 'render-menu' }
  | { readonly kind: 'route-argv' }
  | { readonly kind: 'print-help' }
  | { readonly kind: 'tty-required-error' };

export interface TtyContext {
  readonly interactive: boolean;
  readonly hasArgv: boolean;
  /** argv starts with a command token (not just flags). Defaults to `hasArgv`. */
  readonly hasCommand?: boolean;
}

const TRUTHY = new Set(['1', 'true', 'TRUE', 'yes']);

function isTruthy(value: string | undefined): boolean {
  return value !== undefined && TRUTHY.has(value);
}

export function isInteractive(env: InteractiveEnv = process): boolean {
  const stdinTty = env.stdin?.isTTY === true;
  const stdoutTty = env.stdout?.isTTY === true;
  const ciFlag = isTruthy(env.env.CI);
  const forceNoTty = isTruthy(env.env.FORCE_NO_TTY);
  return stdinTty && stdoutTty && !ciFlag && !forceNoTty;
}

export function detectMode(
  config: CLIConfig,
  argv: readonly string[],
  ttyCtx?: TtyContext,
): ModeDecision {
  const ctx: TtyContext = ttyCtx ?? {
    interactive: isInteractive(),
    hasArgv: argv.length > 0,
    hasCommand: firstPositional(argv) !== undefined,
  };
  const hasCommand = ctx.hasCommand ?? ctx.hasArgv;
  const mode: CliMode = config.mode ?? 'auto';

  switch (mode) {
    case 'auto':
      // A command on the line runs it directly, TTY or not (`mycli build`).
      // The menu opens only when no command was given.
      if (hasCommand) return { kind: 'route-argv' };
      if (ctx.interactive) return { kind: 'render-menu' };
      if (ctx.hasArgv) return { kind: 'route-argv' };
      return { kind: 'print-help' };
    case 'interactive-only':
      if (ctx.interactive) return { kind: 'render-menu' };
      return { kind: 'tty-required-error' };
    case 'argv-only':
      if (ctx.hasArgv) return { kind: 'route-argv' };
      return { kind: 'print-help' };
  }
}

interface CommandEntry {
  command: string;
  label: string;
  hint?: string;
}

export function printPlainHelp(
  name: string,
  menu: readonly MenuNode[],
  out: { write(chunk: string): void } = process.stdout,
): void {
  out.write(`Uso: ${name} <comando> [opções]\n\n`);
  out.write('Comandos:\n');

  const commands: CommandEntry[] = [];
  collectCommands(menu, commands);

  if (commands.length === 0) {
    out.write('  (nenhum comando registrado)\n\n');
    return;
  }

  const maxLen = Math.max(...commands.map((c) => c.command.length));
  for (const c of commands) {
    const cmd = c.command.padEnd(maxLen + 2);
    const hint = c.hint !== undefined ? `  (${c.hint})` : '';
    out.write(`  ${cmd}${c.label}${hint}\n`);
  }
  out.write('\n');
  out.write('Opções globais:\n');
  out.write('  -h, --help     Mostra esta ajuda\n');
  out.write('  -v, --version  Mostra a versão\n\n');
  out.write(`Use "${name} <comando> --help" para ver as opções de um comando.\n`);
}

/** Per-command help: usage line, label/hint and every declared arg. */
export function printLeafHelp(
  name: string,
  leaf: MenuLeaf<ArgsSchema>,
  out: { write(chunk: string): void } = process.stdout,
): void {
  out.write(`Uso: ${name} ${leaf.command} [opções]\n\n`);
  const hint = leaf.hint !== undefined ? ` (${leaf.hint})` : '';
  out.write(`${leaf.label}${hint}\n\n`);
  out.write('Opções:\n');

  const rows: [string, string][] = Object.entries(leaf.args ?? {}).map(([argName, def]) => [
    flagSpec(argName, def),
    argNotes(def),
  ]);
  rows.push(['-h, --help', 'Mostra esta ajuda']);

  const width = Math.max(...rows.map(([spec]) => spec.length));
  for (const [spec, notes] of rows) {
    out.write(`  ${notes === '' ? spec : `${spec.padEnd(width + 2)}${notes}`}\n`);
  }
  out.write('\n');
}

function flagSpec(argName: string, def: ArgDef): string {
  const short = def.alias !== undefined ? `-${def.alias}, ` : '';
  let value = '';
  if (def.type === 'enum') value = ` <${def.options.join('|')}>`;
  else if (def.type === 'number') value = ' <número>';
  else if (def.type === 'string') value = ' <texto>';
  return `${short}--${argName}${value}`;
}

function argNotes(def: ArgDef): string {
  const notes: string[] = [];
  if (def.description !== undefined) notes.push(def.description);
  if ('required' in def && def.required === true) notes.push('(obrigatório)');
  if ((def.type === 'string' || def.type === 'number') && def.default !== undefined) {
    notes.push(`(padrão: ${String(def.default)})`);
  }
  return notes.join(' ');
}

function collectCommands(menu: readonly MenuNode[], out: CommandEntry[]): void {
  for (const node of menu) {
    if ('children' in node) {
      collectCommands(node.children, out);
      continue;
    }
    if ('command' in node) {
      const entry: CommandEntry = { command: node.command, label: node.label };
      if (node.hint !== undefined) entry.hint = node.hint;
      out.push(entry);
    }
  }
}
