import { defineCLI, defineMenuItem, run } from '../src/define-cli.js';

// Demonstrates argv pre-filling the interactive menu. In `mode: 'auto'` (the
// default) a command on the line runs directly; with `mode: 'interactive-only'`
// the menu always opens, and args given on the line pre-fill the matching leaf.
// Run in a terminal with `zip --path X`: pick "Zip" and the action runs
// immediately, logging the provided path — no prompt.
const config = defineCLI({
  name: 'argv-prefill',
  mode: 'interactive-only',
  strict: false,
  menu: [
    defineMenuItem({
      label: 'Zip',
      command: 'zip',
      args: { path: { type: 'string' } }, // optional → never prompted
      action: (ctx) => {
        ctx.log.info(`zip path=${ctx.args.path ?? '(none)'} positionals=${ctx._.join(',')}`);
      },
    }),
    defineMenuItem({
      label: 'Status',
      command: 'status',
      action: (ctx) => {
        ctx.log.info('status ok');
      },
    }),
  ],
});

const exitCode = await run(config, process.argv.slice(2));
process.exit(exitCode);
