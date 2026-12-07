// What inspect.mjs found on a live form: the fields that didn't take a value
// (or every field, with "all"), and the page's totals.
//   node scripts/live-form/summary.mjs <out.json> [all]
import { readFileSync } from 'node:fs';

const [file, every] = process.argv.slice(2);
const r = JSON.parse(readFileSync(file, 'utf8'));
if (r.error) {
  console.log('ERROR', r.error);
  process.exit(1);
}
const rows = r.rows;
const took = (x) => x.wrote === true && x.kept === true;
console.log(r.started ? '(pressed "' + r.started + '")' : '',
  r.url,
  '\n  fields', r.count,
  '| from the profile', rows.filter((x) => took(x) && !x.probe).length,
  '| test answers taken', rows.filter((x) => took(x) && x.probe).length,
  '| left for you', rows.filter((x) => x.wrote === undefined).length,
  '| failed', rows.filter((x) => x.wrote !== undefined && !took(x)).length,
  '| menus left open', r.openMenus,
  '| controls not collected', r.missed.length,
  '| errors read', r.errors.length
);
for (const m of r.missed) console.log('  not collected:', m);
for (const e of r.errors) console.log('  error read:', e);
for (const x of rows) {
  const tag = took(x) ? (x.probe ? 'test-ok' : 'filled') : x.wrote === undefined ? 'left' : 'FAILED';
  if (!every && tag !== 'FAILED' && tag !== 'left') continue;
  console.log(
    ' ',
    tag.padEnd(7),
    (x.req ? '*' : ' ') + x.type.padEnd(8),
    x.kind.slice(0, 30).padEnd(30),
    x.label.slice(0, 60).padEnd(60),
    JSON.stringify(x.values.slice(0, 1)),
    x.probe ? 'test=' + x.probe : '',
    x.read !== undefined ? '| reads ' + JSON.stringify(x.read) : '',
    x.sample?.length ? '| options ' + JSON.stringify(x.sample).slice(0, 80) : ''
  );
}
