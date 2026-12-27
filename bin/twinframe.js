#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { recreate } from '../src/pipeline.js';
import { FORMATS } from '../src/export.js';
import { scoreTable } from '../src/report.js';

const HELP = `Usage: twinframe <url> [options]
       twinframe mcp            serve coding agents over MCP (stdio)

  --mode both|mirror|rebuild   what to build (default: both)
  --pages N                    also copy up to N-1 linked pages of the same site (default: 1)
  --out DIR                    output folder (default: twinframe-out)
  --fast                       record and check motion on desktop only
  --no-verify                  skip the comparison with the original
  --no-baseline                skip comparing the original with itself
  --repair                     try to fix what the comparison finds, in up to 3 rounds
  --export css,gsap,motion     also write the motion as code into the folder "export"
  --react                      also write a Vite project with React components
  --headed                     show the browser
  --channel NAME               use an installed browser, for example "chrome"
  --user-agent TEXT            send this user agent
  --timeout SECONDS            time limit for opening the page (default: 45)

Set TWINFRAME_BLOCK_PRIVATE=1 to refuse private and local addresses.
Copy only pages you own or have permission to copy.`;

async function copy(url, values) {
  if (!['both', 'mirror', 'rebuild'].includes(values.mode)) throw new Error('--mode must be both, mirror or rebuild.');
  const formats = values.export.split(',').map((f) => f.trim()).filter(Boolean);
  if (formats.some((f) => !(f in FORMATS))) throw new Error(`--export takes a list of ${Object.keys(FORMATS).join(', ')}.`);
  if (values.repair && values['no-verify']) throw new Error('--repair needs the comparison, so it cannot be used with --no-verify.');
  if (values.react && values.mode === 'mirror') throw new Error('--react is made from the rebuild, so it cannot be used with --mode mirror.');
  const pages = Number(values.pages);
  const timeout = Number(values.timeout) * 1000;
  if (!Number.isInteger(pages) || pages < 1) throw new Error('--pages must be a whole number of at least 1.');
  if (!(timeout > 0)) throw new Error('--timeout must be a number of seconds.');
  const { dir, zip, report } = await recreate(url, {
    mode: values.mode, pages, out: values.out, fast: values.fast ?? false, verify: !values['no-verify'], baseline: !values['no-baseline'], headed: values.headed ?? false,
    channel: values.channel, userAgent: values['user-agent'], timeout, blockPrivate: process.env.TWINFRAME_BLOCK_PRIVATE === '1', export: formats, repair: values.repair ?? false, react: values.react ?? false,
  }, (message) => console.error(`  ${message}`));
  console.log(`\n${scoreTable(report)}\n`);
  for (const page of report.pages) for (const note of [...page.warnings, ...page.notes]) console.log(`Note: ${note}`);
  if (report.repair) {
    const tried = report.repair.log.filter((e) => e.tried);
    console.log(`Repair: ${tried.filter((e) => e.kept).length} of ${tried.length} attempts kept, total score ${report.repair.before.toFixed(4)}% to ${report.repair.after.toFixed(4)}%`);
  }
  if (report.problem) process.exitCode = 1;
  console.log(`Folder: ${dir}\nZip:    ${zip}\nReport: ${dir}/report.html\nTokens: ${dir}/tokens`);
  if (formats.length) console.log(`Code:   ${dir}/export`);
  if (report.react) {
    console.log(`React:  ${dir}/react (npm install, npm run dev)`);
    for (const note of report.react.notes) console.log(`Note: ${note}`);
    console.log('Note: the React project was not built or compared with the original in this run, so it has no score.');
  }
  for (const build of report.builds) console.log(`Run the ${build}: node ${dir}/${build}/serve.mjs`);
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      mode: { type: 'string', default: 'both' }, pages: { type: 'string', default: '1' }, out: { type: 'string', default: 'twinframe-out' }, fast: { type: 'boolean' },
      'no-verify': { type: 'boolean' }, 'no-baseline': { type: 'boolean' }, headed: { type: 'boolean' }, channel: { type: 'string' }, 'user-agent': { type: 'string' },
      timeout: { type: 'string', default: '45' }, repair: { type: 'boolean' }, react: { type: 'boolean' }, export: { type: 'string', default: '' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals.length !== 1) {
    console.log(HELP);
    process.exit(values.help ? 0 : 2);
  }
  if (positionals[0] === 'mcp') (await import('../src/mcp.js')).startMcp();
  else await copy(positionals[0], values);
} catch (error) {
  console.error(`twinframe: ${error.message.split('\n')[0]}`);
  if (process.env.DEBUG) console.error(error);
  process.exitCode = 1;
}
