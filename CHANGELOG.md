# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2026-11-28

### ⚠ Breaking changes

`^0.3.0` does not pick up 0.4.0 automatically (in 0.x the minor is the
breaking position). Check these before upgrading:

- **The same `command` twice anywhere in the menu is now a config error**
  (`duplicate_command`, exit `2`). Before, only siblings were checked, so
  `{ label: 'A', children: [{ command: 'x' }] }` and
  `{ label: 'B', children: [{ command: 'x' }] }` passed validation even though
  `mycli x` could only ever reach the first one.
  **Adapt:** give each leaf a unique command, e.g. `a:x` and `b:x`.
- **Args named `help`, `version`, `h` or `v`, and aliases `h` / `v`, are
  reserved** (`reserved_arg` / `invalid_alias`, exit `2`); they now belong to
  `--help` / `--version`.
  **Adapt:** rename the arg (e.g. `version` → `pkgVersion`, `help` → `showHelp`).
- **In `mode: 'auto'`, a command on the line runs directly in a terminal too.**
  `mycli build` used to open the menu in a TTY.
  **Adapt:** nothing for most CLIs. To keep "always open the menu, pre-filled
  from argv", set `mode: 'interactive-only'`.
- **Unknown command in a terminal is an error** (exit `1`) instead of opening
  the menu, and **flags without a command outside the menu** (`mycli --verbose`)
  print the help to stderr and exit `1` instead of `0`.
  **Adapt:** scripts that relied on exit `0` there should pass a command.
- **Minimum Node is 20.12** (was 20.0), required by `@clack/prompts` 1.9.
  **Adapt:** upgrade Node 20.0–20.11 to 20.12+ (or use 22 / 24).

### Fixed

- **Spinners no longer outlive their action.** A spinner left running when an
  action threw kept animating over the redrawn menu and, in argv mode, kept the
  process alive forever. Spinners the action left running are now stopped (on
  success) or erased (on throw / cancel).
- **Ctrl+C while an action runs now exits `130`.** Without a spinner the
  process was killed by the signal (no cancel message, no cleanup). With a
  spinner active, `@clack/core` read Ctrl+C as a key and called
  `process.exit(0)` after printing an English "Canceled", so a cancelled run
  reported success. Now the action's `ctx.signal` is aborted, the pt-BR cancel
  message is printed and the exit code is `130` in both cases.
- `@clack/prompts` messages default to the library's pt-BR texts
  ("Operação cancelada." / "Algo deu errado.") even without a `theme`, instead of
  the English "Canceled".
- Plain (unwrapped) leaves typed every `ctx.args.x` as `undefined`; they now get
  `Record<string, string | number | boolean | undefined>`.
- Args with a `default` are typed as always present (`string`, not
  `string | undefined`), matching runtime.
- Long menus scroll to fit the terminal (`maxItems` was never passed to the
  renderer's scroll window).
- An empty answer to a required arg is rejected inside the prompt instead of
  silently returning to the menu.
- `NO_COLOR` also disables custom function colorizers in `ctx.log`.
- `ctx.spinner()` without a message can now be started (`start()`, or
  `update()` starts it).
- Repeating a flag (`--env a --env b`) reports "informado mais de uma vez".

### Changed

- **`mode: 'auto'` runs a command given on the line directly, in a terminal
  too.** `mycli build` used to open the menu in a TTY (contradicting the
  Quickstart). Missing required args are prompted in a terminal; in CI / pipes
  they are still an error. The menu opens only when no command was given.
  `interactive-only` keeps the old behavior (menu, pre-filled from argv).
- Unknown commands in a terminal are an error (exit `1`) instead of silently
  opening the menu; flags without a command outside the menu
  (`mycli --verbose`) print the help to stderr and exit `1` (was `0`).
- **The same `command` twice anywhere in the menu is a config error**
  (`duplicate_command`). Before, only siblings were checked, and argv routing
  could reach only the first one.
- `node-pty` moved from `optionalDependencies` to `devDependencies`: installing
  vereda-cli no longer downloads a 63 MB native addon.
- Minimum Node is **20.12** (required by `@clack/prompts` 1.9). CI now tests
  Node 20, 22, 24 and 26.
- `@clack/core` ^1.6.0 and `@clack/prompts` ^1.9.0; dev tooling updated
  (vitest 4.1.12 fixes the dev-only audit advisories).
- `exports` lists `types` first and exposes `./package.json`; `vereda-cli` and
  `vereda-cli/run` share one chunk instead of bundling the code twice;
  `sideEffects: false`.
- Release workflow runs lint/typecheck/tests, checks the tag matches
  `package.json`, and creates the GitHub Release from this changelog.

### Added

- `--help` / `-h` (command list) and `<command> --help` (usage, args with type,
  alias, required, default and description), in every mode.
- `--version` / `-v` printing the new `defineCLI({ version })`.
- `ctx.signal`: an `AbortSignal` aborted on Ctrl+C.
- `number` arg type (`--port 8080` → `8080`), with `default` and validation.
- `alias` (one-character short flag, e.g. `-w`) and `description` on args.
- Config validation: `reserved_arg` (args named `help` / `version` / `h` / `v`)
  and `invalid_alias`.
- `ArgValue` type export.

## [0.3.0] - 2026-06-01

### Added

- `ctx.text`, `ctx.select<T>` and `ctx.multiselect<T>` — themed prompt helpers on
  the action context, so actions no longer need to import `@clack/prompts`
  directly for richer input. Options use `{ value, label, hint? }`; results are
  the value (or array) **or** a cancel sentinel.
- `ctx.isCancel(value)` — re-exported cancel check (a type guard) so actions can
  detect Ctrl+C / Esc on `text` / `select` / `multiselect` without depending on
  `@clack/prompts`.

This resolves the last of the three real-world workarounds: navigation/input that
previously required a nested `@clack/prompts` import (which also caused the
terminal-freeze in `loop` mode) is now first-class on `ctx`.

## [0.2.0] - 2026-06-01

Resolves the interactive↔argv "catch-22" from real-world feedback: an arg can now
be accepted via argv yet not prompted in the menu.

### Changed

- **Interactive menu only prompts what's missing.** Previously every declared arg
  was prompted regardless of `required`. Now the menu prompts an arg only when it
  is `required` and was not supplied via argv. This is a behavior change for
  consumers who relied on optional args being prompted — opt back in per-arg with
  `prompt: true`.
- **Boolean args are no longer prompted by default** (matching the documented
  "presence in argv toggles them on"). Opt in with `prompt: true`.
- **`default` on a string arg is now applied silently** when the arg is not
  provided and not prompted, instead of pre-filling a prompt that still asked.

### Added

- `prompt?: boolean` on `ArgDef`: `true` always prompts, `false` never prompts
  (falls back to `default`/undefined); omitted keeps the new default behavior.
- `defineCLI({ strict?: boolean })` (default `true`). With `strict: false`,
  undeclared argv flags are accepted instead of rejected and surface on `ctx.rest`.
- `ctx._` (raw positional arguments, command token dropped) and `ctx.rest`
  (undeclared flags) on the action context, so actions can read argv the schema
  doesn't model — no more manual `process.argv` parsing.
- Interactive menu now pre-fills a leaf's args from argv when the argv command
  matches that leaf; pre-filled args are never prompted.
- Terminal state (cursor + raw mode) is now restored around every action in
  `loop` mode, so an action that opens its own prompts can't leave the terminal
  stuck for the next menu render.
- Config validation warns (`required_never_prompted`) when an arg is `required`
  with `prompt: false` and no `default` — it could never be filled interactively.

## [0.1.0] - 2026-06-01

### Changed

- Minimum supported Node bumped to **20** (`engines.node >= 20`). Node 18 is EOL since April 2025, and the test toolchain (Vitest 4 / Rolldown) requires `node:util.styleText`, which only exists on Node 20+. Build target is now `node20`.
- The `node-pty` E2E smoke test now runs only on Linux (skipped on Windows and macOS), where the native addon is reliable in CI. Unit and integration tests still run on all three OSes.
- Interactive menu now **loops** after each action (returns to the same menu level instead of exiting). The CLI terminates only on `Sair` at root or `Ctrl+C`. Opt out with `interactive: 'one-shot'` for wizard-style flows.
- Raw `err.message` is no longer printed to end-users when an action throws. The library shows a generic `theme.messages.error` string. Use `onActionError(err, ctx)` to handle errors programmatically.

### Added

- `interactive: 'loop' | 'one-shot'` field on `defineCLI` config.
- `onActionError` callback on `defineCLI` config — robust error API: receives `(err, { command, args })` so consumers can route errors to logging / telemetry / user-friendly messages without exposing internals.
- `defineCLI` and `defineMenuItem` with per-leaf inference of `ctx.args`.
- Config validation at load: duplicate commands, empty submenus, reserved commands, theme color/symbol checks, deep nesting warnings.
- Argv routing via `mri` with boolean / string / enum coercion and required-arg checks.
- Action context with `confirm`, `spinner`, and themed `log.{info,warn,error}` wrappers over `@clack/prompts`.
- TTY detection with three modes (`auto`, `interactive-only`, `argv-only`) and a plain-text help fallback for non-TTY.
- Custom `MenuSelectPrompt` over `@clack/core` with pluggable colors and symbols, scroll window for long lists, Unicode/ASCII fallback, and `NO_COLOR` support.
- Recursive menu navigation with Voltar / Sair entries and `isCancel` propagation.
- `run()` orchestrator with structured exit codes (0 / 1 / 2 / 130) and terminal restore on throw.
- Examples: `basic`, `with-spinner`, `argv-router`, `themed`.
- Smoke E2E tests via `node-pty` (skipped on Windows).
