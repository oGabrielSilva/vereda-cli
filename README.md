# vereda-cli

> Declarative interactive CLI builder for Node. Define a menu config; get a navigable arrow-key UI with safe action execution, argv routing, and a typed action context.

Built on top of [`@clack/core`](https://github.com/bombshell-dev/clack). Adds:

- declarative menu tree via `defineCLI({ menu })` with per-leaf type inference for `ctx.args`
- argv routing via [`mri`](https://github.com/lukeed/mri) so the same config works in CI and one-shot scripts
- safe action execution: `isCancel` propagation, terminal restore on throw, spinners left running are cleaned up, Ctrl+C during an action exits `130` (with `ctx.signal` aborted), config validation at load
- built-in `--help` (global and per command) and `--version`
- pluggable theme (colors, symbols, messages) via a small custom renderer over `@clack/core`
- ESM-only, Node 20.12+, four small runtime dependencies (no native addons)

## Install

```sh
yarn add vereda-cli
# or
npm install vereda-cli
```

## Quickstart

```ts
// cli-config.ts
import { defineCLI, defineMenuItem } from 'vereda-cli';

export default defineCLI({
  name: 'mycli',
  version: '1.0.0', // printed by `mycli --version`
  menu: [
    defineMenuItem({
      label: 'Build',
      command: 'build',
      args: { watch: { type: 'boolean' } },
      action: async (ctx) => {
        //                ^? ctx.args.watch: boolean | undefined
        const s = ctx.spinner('Compiling...');
        try {
          await build(ctx.args.watch);
          s.success('Done.');
        } catch (e) {
          s.error('Failed.');
          throw e;
        }
      },
    }),
    {
      label: 'Settings',
      children: [
        defineMenuItem({
          label: 'Edit config',
          command: 'config:edit',
          action: (ctx) => editConfig(),
        }),
      ],
    },
  ],
});
```

`bin.ts` (the shebang must be the very first line):

```ts
#!/usr/bin/env node
import config from './cli-config.js';
import { run } from 'vereda-cli';

process.exit(await run(config, process.argv.slice(2)));
```

Run it:

```sh
$ mycli                # interactive menu (in a terminal) or command list (CI / pipes)
$ mycli build          # runs "build" directly, no menu — in a terminal too
$ mycli build --watch
$ mycli --help         # command list
$ mycli build --help   # options of "build"
$ mycli --version      # 1.0.0
```

## API

### `defineCLI(config)`

Identity helper with `const` generic — preserves literal types in `name`, `mode`, `theme`, and the menu shape without `as const` at the call site.

### `defineMenuItem(leaf)`

Opt-in helper for **per-leaf inference** of `ctx.args`. Wrap a leaf node to get the action's `ctx.args` typed against the declared `args` schema:

```ts
defineMenuItem({
  command: 'deploy',
  args: {
    env: { type: 'enum', options: ['prod', 'staging'], required: true },
    dry: { type: 'boolean' },
  },
  action: (ctx) => {
    ctx.args.env; // 'prod' | 'staging'
    ctx.args.dry; // boolean | undefined
  },
});
```

Plain (unwrapped) leaves work too, but their `ctx.args` falls back to the wide `Record<string, string | number | boolean | undefined>`.

### `run(config, argv): Promise<number>`

Validates the config, applies the theme, picks a mode, executes, and returns an exit code:

| Code | Meaning                                  |
| ---- | ---------------------------------------- |
| `0`  | Action ran, or help / version printed    |
| `1`  | Action threw, unknown command, arg error, flags without a command |
| `2`  | Config invalid or TTY required           |
| `130`| User cancelled: Ctrl+C / Esc in the menu or in an arg prompt of a directly-run command, or Ctrl+C while an action runs |

Inside an action, a cancelled `ctx.text` / `ctx.select` / `ctx.multiselect` returns a cancel value (see below) — the action decides what to do. A cancelled arg prompt in the menu just returns to the menu.

### `interactive: 'loop' | 'one-shot'`

Controls what happens after an action finishes in the menu. Default `'loop'`.

- **`'loop'`** (default) — the menu redraws and waits for the next pick; the only ways to exit are `Sair` at root or `Ctrl+C`. The cursor returns to the item you last picked, and menus taller than the terminal scroll. Use this for dashboards / repl-style helpers.
- **`'one-shot'`** — the CLI terminates after the first action (success or failure). Use this for wizards that do one thing and exit.

```ts
defineCLI({ interactive: 'one-shot', /* … */ });
```

### `onActionError(error, ctx)`

The library **never prints raw error messages to end-users**. When an action throws:

- If `onActionError` is provided, it is called with the original error and `{ command, args }`. You decide whether to log, retry, send to telemetry, or show a friendly message via `ctx.log`.
- If not provided, the library prints `theme.messages.error` (a generic, translatable string — defaults to `"Algo deu errado."`) and continues per `interactive` mode.

```ts
defineCLI({
  onActionError: (err, { command }) => {
    log.warn(`Comando ${command} falhou; tente de novo.`);
    sendToTelemetry(err);
  },
  /* … */
});
```

In loop mode, the menu continues; in one-shot mode (or argv routing), the CLI exits with code `1`.

### `ctx`

Each action receives a context:

```ts
type ActionContext<TArgs> = {
  args: InferArgs<TArgs>;     // typed against the leaf's args schema
  command: string;
  _: readonly string[];                 // raw positionals (command token dropped)
  rest: Readonly<Record<string, unknown>>; // undeclared flags (only when strict: false)
  signal: AbortSignal;                  // aborted on Ctrl+C while the action runs
  confirm(opts: { message: string; initialValue?: boolean }): Promise<boolean>; // cancel → false
  text(opts: {
    message: string;
    placeholder?: string;
    initialValue?: string;
    defaultValue?: string;
    validate?: (value: string) => string | void;
  }): Promise<string | symbol>;
  select<T>(opts: {
    message: string;
    options: { value: T; label: string; hint?: string }[];
    initialValue?: T;
    maxItems?: number;
  }): Promise<T | symbol>;
  multiselect<T>(opts: {
    message: string;
    options: { value: T; label: string; hint?: string }[];
    initialValues?: T[];
    required?: boolean;
    maxItems?: number;
  }): Promise<T[] | symbol>;
  isCancel(value: unknown): value is symbol;
  spinner(message?: string): {        // starts right away when given a message
    start(msg?: string): void;
    update(msg: string): void;          // starts it if not running yet
    success(msg?: string): void;
    error(msg?: string): void;
    stop(): void;
  };
  log: {
    info(msg: string): void;
    warn(msg: string): void;
    error(msg: string): void;
  };
};
```

`text` / `select` / `multiselect` run through vereda's own `@clack/prompts` instance, so theme `messages` / `keyAliases` carry over — no need to import `@clack/prompts` yourself. They return either the value **or** a cancel sentinel (Ctrl+C / Esc); check it with `ctx.isCancel`:

```ts
action: async (ctx) => {
  const name = await ctx.text({ message: 'Project name?' });
  if (ctx.isCancel(name)) return; // name is now narrowed away
  ctx.log.info(`Hello ${name}`);
},
```

## Args

A leaf declares typed args via `args`. How an arg behaves in each entry point:

```ts
args: {
  path:   { type: 'string' },                          // optional
  file:   { type: 'string', required: true },          // required
  env:    { type: 'enum', options: ['prod', 'dev'] },
  watch:  { type: 'boolean', alias: 'w' },             // --watch or -w
  port:   { type: 'number', default: 3000 },           // --port 8080 → 8080 (a number)
  region: { type: 'string', default: 'us-east-1', description: 'AWS region' },
  token:  { type: 'string', required: true, prompt: false }, // never prompted
}
```

- **Types**: `string`, `number` (must parse as a finite number, e.g. `8080`, `-1`, `2.5`), `enum` (one of `options`) and `boolean`. An arg with a `default` is always present, so `ctx.args.region` is typed `string`, not `string | undefined`.
- **`alias`**: one-character short flag (`-w`). `h` / `v` and the names `help` / `version` are reserved.
- **`description`**: shown in `<command> --help` and used as the prompt message.
- **From argv** (`mycli deploy --file a.txt --watch`, or `--file=a.txt`): values are coerced against the schema. A missing optional arg with a `default` falls back to it. A missing `required` arg is an error in CI / pipes; **in a terminal it is prompted** (unless `prompt: false`).
- **In the interactive menu**: an arg is prompted **only when it is `required` and not already supplied via argv**. Optional args and booleans are not prompted by default.
  - `prompt: true` — always prompt (unless already provided via argv).
  - `prompt: false` — never prompt; fall back to `default` or leave undefined.
  - A `default` is applied **silently** (no prompt) when the arg is optional, absent and not prompted.
  - An empty answer to a required arg is rejected inside the prompt ("Obrigatório.").
- With `mode: 'interactive-only'` the menu always opens; when argv targets a leaf (same `command`), the menu pre-fills that leaf's declared args from argv and skips prompting them.

### `strict` and raw argv

```ts
defineCLI({ strict: false, /* … */ });
```

By default (`strict: true`) a flag not declared in the matched leaf's `args` is an error. With `strict: false`, undeclared flags are accepted and exposed on `ctx.rest`; raw positionals are always on `ctx._` (after the command token). Use them to read argv the schema doesn't model, instead of touching `process.argv` yourself.

## Modes

```ts
defineCLI({ mode: 'auto', /* … */ });             // default
defineCLI({ mode: 'interactive-only', /* … */ }); // refuse non-TTY
defineCLI({ mode: 'argv-only', /* … */ });        // never open the menu
```

| Mode               | TTY + no command | TTY + command | non-TTY + no command | non-TTY + command |
| ------------------ | ---------------- | ------------- | -------------------- | ----------------- |
| `auto`             | menu             | run command¹  | plain help           | run command       |
| `interactive-only` | menu             | menu (pre-filled) | exit 2 (TTY req.) | exit 2           |
| `argv-only`        | plain help       | run command¹  | plain help           | run command       |

¹ Missing required args are prompted in a terminal.

"Command" is the first positional (`mycli build --watch`). Flags without a command (`mycli --verbose`) print the help to stderr and exit `1` outside the menu. `--help` / `--version` work in every mode and never open the menu.

Non-TTY detection respects `CI=1` and `FORCE_NO_TTY=1`.

## Help and version

```sh
$ mycli --help          # or -h: command list + global options
$ mycli deploy --help   # usage, label/hint and every arg (type, alias, required, default, description)
$ mycli --version       # or -v: prints defineCLI({ version })
```

Without `version` in the config, `--version` is an error (exit `1`).

## Ctrl+C and spinners

- Ctrl+C while an action runs aborts `ctx.signal`, erases any running spinner, prints `theme.messages.cancel` and `run()` resolves `130`. Pass `ctx.signal` to `fetch`, `child_process`, etc. so the work stops too.
- While a spinner is animating, `@clack/core` holds stdin in raw mode and ends the process itself on Ctrl+C. vereda still aborts `ctx.signal` and makes that exit report `130` (with the cancel message), but there is no time for async cleanup in that case.
- A spinner the action left running is stopped when the action returns, and erased when it throws — it never keeps drawing over the menu or keeps the process alive.

## Theme

```ts
defineCLI({
  theme: {
    messages: { cancel: 'Operação cancelada.', error: 'Algo deu errado.' },
    keyAliases: { w: 'up', s: 'down' },
    colors: {
      primary: 'cyan',                        // named ANSI color
      success: 'green',
      error: 'red',
      warning: 'yellow',
      dimmed: (text) => `\x1b[2;3m${text}\x1b[0m`,  // or a custom function
    },
    symbols: {
      active: '▸',
      inactive: '·',
      bar: '│',
      barStart: '╭',
      barEnd: '╰',
      success: '✔',
      error: '✖',
    },
  },
  /* … */
});
```

`colors.*` accepts either a named ANSI color (`black | red | green | yellow | blue | magenta | cyan | white | gray`) or a `(text: string) => string` function. `NO_COLOR=1` short-circuits all colors to identity. `VEREDA_NO_UNICODE=1` or `TERM=dumb` falls back symbols to ASCII.

`messages` (with the pt-BR defaults above when you don't set them) and `keyAliases` flow to `@clack/prompts.updateSettings`, so secondary prompts and spinners (text / confirm / select-of-enum used for arg collection, `ctx.*` prompts) pick up the same text instead of `@clack/prompts`' English defaults.

## Comparison

|                                  | vereda-cli | citty | cac    | @clack/prompts |
| -------------------------------- | ---------- | ----- | ------ | -------------- |
| declarative config               | ✔      | ✔     | ✔      | ✘ (imperative) |
| interactive navigable menu       | ✔      | ✘     | ✘      | ✔ (manual)     |
| argv routing                     | ✔      | ✔     | ✔      | ✘              |
| per-leaf `ctx.args` inference    | ✔      | ✔     | partial| n/a            |
| pluggable theme                  | ✔      | ✘     | ✘      | partial        |
| safe TTY/non-TTY fallback        | ✔      | ✘     | ✘      | ✘              |
| zero-config CI mode              | ✔      | ✘     | ✘      | ✘              |
| ESM-only, < 5 runtime deps       | ✔      | ✔     | ✔      | ✘              |

vereda-cli is the only one that bundles config → menu → argv → safe execution as one product.

## Limitations

- Theme covers the menu select prompt. The custom colors/symbols apply to the navigable menu; the `ctx` prompts (`text` / `select` / `multiselect` / `confirm`) and arg-collection prompts use `@clack/prompts` rendering — only `messages` and `keyAliases` cross over via `updateSettings`.
- Positional args can be read raw via `ctx._`, but cannot yet be *declared* (`positional: true`) — planned.
- Single-command-string identifiers (`deploy`, `config:edit`), unique across the whole menu. No nested namespacing like `aws s3 cp`.
- Put the command first: `mycli build --watch`. With flags before the command, an undeclared flag may swallow the command as its value.
- After Ctrl+C, `run()` resolves `130` right away; an action that ignores `ctx.signal` keeps running until the process exits (the Quickstart's `process.exit(await run(...))` ends it).
- The `node-pty` dev dependency drives the E2E smoke tests; it is reliable in CI only on Linux, so those tests run there and are skipped on Windows and macOS. Unit and integration tests cover behavior on all platforms. It is not installed for consumers of the package.

## License

MIT
