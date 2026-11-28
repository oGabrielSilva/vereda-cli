import mri from 'mri';
import { cancel } from '@clack/prompts';
import { applyTheme, type ResolvedTheme } from '../theme/apply.js';
import type { ArgsSchema, CLIConfig, MenuLeaf } from '../types.js';
import { validateConfig } from '../validate/config.js';
import { executeAction } from './execute.js';
import { promptForArg } from './prompt-args.js';
import { navigateMenu } from './render-menu.js';
import { findLeaf, firstPositional, routeArgs } from './route-args.js';
import { restoreTerminal } from './terminal.js';
import { detectMode, isInteractive, printLeafHelp, printPlainHelp } from './tty.js';

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_CONFIG_ERROR = 2;
const EXIT_CANCELLED = 130;

/**
 * Entry point that ties everything together: validate → apply theme →
 * handle `--help` / `--version` → detect mode → render or route → exit code.
 *
 * Always restores the terminal on error so the parent shell does not get
 * stuck in raw mode with the cursor hidden.
 */
export async function run(config: CLIConfig, argv: readonly string[]): Promise<number> {
  const report = validateConfig(config);
  if (report.errors.length > 0) {
    process.stderr.write('Erro de configuração:\n');
    for (const err of report.errors) {
      const at = err.path.length > 0 ? ` em "${err.path.join(' > ')}"` : '';
      process.stderr.write(`  [${err.code}]${at}: ${err.message}\n`);
    }
    return EXIT_CONFIG_ERROR;
  }

  for (const warn of report.warnings) {
    const at = warn.path.length > 0 ? ` em "${warn.path.join(' > ')}"` : '';
    process.stderr.write(`Aviso [${warn.code}]${at}: ${warn.message}\n`);
  }

  const theme = applyTheme(config.theme);

  const global = handleGlobalFlags(config, argv);
  if (global !== undefined) return global;

  const decision = detectMode(config, argv);

  try {
    switch (decision.kind) {
      case 'render-menu': {
        const result = await navigateMenu({
          menu: config.menu,
          theme,
          ...(config.theme !== undefined ? { themeConfig: config.theme } : {}),
          rootMessage: config.name,
          argv,
          strict: config.strict ?? true,
          ...(config.interactive !== undefined ? { interactive: config.interactive } : {}),
          ...(config.onActionError !== undefined ? { onActionError: config.onActionError } : {}),
        });
        if (result.kind === 'cancelled') {
          cancel(theme.messages.cancel);
          return EXIT_CANCELLED;
        }
        if (result.kind === 'action-error') {
          return EXIT_ERROR;
        }
        return EXIT_OK;
      }

      case 'route-argv':
        return await routeAndRun(config, argv, theme);

      case 'print-help': {
        printPlainHelp(config.name, config.menu);
        return EXIT_OK;
      }

      case 'tty-required-error': {
        process.stderr.write('Esta CLI requer um terminal interativo (TTY).\n');
        return EXIT_CONFIG_ERROR;
      }
    }
  } catch (err) {
    restoreTerminal();
    if (config.onActionError !== undefined) {
      try {
        await config.onActionError(err, { command: '<run>', args: {} });
      } catch {
        // Handler errors are swallowed; the original failure already produced the exit code.
      }
    } else {
      process.stderr.write(`${theme.messages.error}\n`);
    }
    return EXIT_ERROR;
  }
}

/**
 * `--help` / `-h` and `--version` / `-v` work in every mode and never open the
 * menu. Returns the exit code when one of them was handled.
 */
function handleGlobalFlags(config: CLIConfig, argv: readonly string[]): number | undefined {
  if (argv.length === 0) return undefined;
  const flags = mri([...argv], { boolean: ['help', 'h', 'version', 'v'] });
  const command = firstPositional(argv);

  if (flags.help === true || flags.h === true) {
    if (command === undefined) {
      printPlainHelp(config.name, config.menu);
      return EXIT_OK;
    }
    const found = findLeaf(config.menu, command, []);
    if (found === null) {
      process.stderr.write(`Comando desconhecido: ${command}\n`);
      printPlainHelp(config.name, config.menu, process.stderr);
      return EXIT_ERROR;
    }
    printLeafHelp(config.name, found.leaf);
    return EXIT_OK;
  }

  if (command === undefined && (flags.version === true || flags.v === true)) {
    if (config.version === undefined) {
      process.stderr.write('Versão não configurada (defina "version" em defineCLI).\n');
      return EXIT_ERROR;
    }
    process.stdout.write(`${config.version}\n`);
    return EXIT_OK;
  }

  return undefined;
}

async function routeAndRun(
  config: CLIConfig,
  argv: readonly string[],
  theme: ResolvedTheme,
): Promise<number> {
  const interactive = isInteractive();
  const routed = routeArgs(config, argv, { allowMissingRequired: interactive });

  switch (routed.kind) {
    case 'matched': {
      const filled = await fillMissing(routed.leaf, routed.args, routed.missing);
      if (filled.kind === 'cancelled') {
        cancel(theme.messages.cancel);
        return EXIT_CANCELLED;
      }
      if (filled.kind === 'missing') {
        const flag = `--${filled.name}`;
        process.stderr.write(
          `Erro em "${routed.command}" (${flag}): Argumento obrigatório ausente: ${flag}.\n`,
        );
        return EXIT_ERROR;
      }
      const args = filled.args;

      const outcome = await executeAction({
        leaf: routed.leaf,
        args,
        positionals: routed.positionals,
        rest: routed.rest,
        theme,
        ...(config.theme !== undefined ? { themeConfig: config.theme } : {}),
        ...(config.onActionError !== undefined ? { onActionError: config.onActionError } : {}),
      });
      if (outcome.kind === 'cancelled') {
        cancel(theme.messages.cancel);
        return EXIT_CANCELLED;
      }
      return outcome.kind === 'error' ? EXIT_ERROR : EXIT_OK;
    }
    case 'unknown-command': {
      process.stderr.write(`Comando desconhecido: ${routed.command}\n`);
      printPlainHelp(config.name, config.menu, process.stderr);
      return EXIT_ERROR;
    }
    case 'arg-error': {
      const flag = routed.argName.length === 1 ? `-${routed.argName}` : `--${routed.argName}`;
      process.stderr.write(`Erro em "${routed.command}" (${flag}): ${routed.reason}\n`);
      return EXIT_ERROR;
    }
    case 'missing-command': {
      process.stderr.write('Nenhum comando informado.\n');
      printPlainHelp(config.name, config.menu, process.stderr);
      return EXIT_ERROR;
    }
    case 'empty-argv': {
      printPlainHelp(config.name, config.menu);
      return EXIT_OK;
    }
  }
}

/**
 * In a TTY, prompt for required args missing from argv (unless `prompt: false`).
 * A required arg that cannot be prompted stays missing (an error).
 */
async function fillMissing(
  leaf: MenuLeaf<ArgsSchema>,
  args: Readonly<Record<string, unknown>>,
  missing: readonly string[],
): Promise<
  | { readonly kind: 'ok'; readonly args: Record<string, unknown> }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'missing'; readonly name: string }
> {
  const filled: Record<string, unknown> = { ...args };
  for (const name of missing) {
    const def = leaf.args?.[name];
    if (def === undefined || def.prompt === false) return { kind: 'missing', name };
    const result = await promptForArg(name, def);
    if (result.kind === 'cancelled') return { kind: 'cancelled' };
    if (result.value === undefined) return { kind: 'missing', name };
    filled[name] = result.value;
  }
  return { kind: 'ok', args: filled };
}
