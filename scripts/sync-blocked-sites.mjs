// MV3 content scripts are classic scripts. Embed the list for unpacked
// installs as well as the zip, and fail the build if the snapshot is stale.
import { readFileSync, writeFileSync } from 'node:fs';

const file = new URL('../extension/apply-flows.js', import.meta.url);
const sites = JSON.parse(readFileSync(new URL('../blocked-sites.json', import.meta.url), 'utf8'));
if (!Array.isArray(sites) || !sites.length || sites.some((s) => !/^[a-z0-9.-]+\.[a-z]+$/.test(s)))
  throw new Error('Invalid blocked-sites.json');
const source = readFileSync(file, 'utf8');
const line = '  const BLOCKED = ' + JSON.stringify(sites) + ';';
const pattern = /^  const BLOCKED = .*;$/m;
if (!pattern.test(source)) throw new Error('Missing blocked sites in apply-flows.js');
const updated = source.replace(pattern, line);
if (updated !== source) {
  if (process.argv.includes('--check') || !process.argv[1]?.endsWith('sync-blocked-sites.mjs')) throw new Error('Run node scripts/sync-blocked-sites.mjs');
  writeFileSync(file, updated);
}
