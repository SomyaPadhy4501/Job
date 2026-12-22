// Zips the Chrome extension (../../extension) into the site's static files, so
// the Autofill page can offer it as a download that always matches this build:
//   web/public/downloads/job-board-extension.zip
//   web/public/downloads/extension.json   { name, version, bytes, files, autofill, folder, sha256 }
// and the apply agent (../../agent, the queue runner for the user's computer) for the
// Auto-apply page, without its node_modules and tests:
//   web/public/downloads/job-board-agent.zip
//   web/public/downloads/agent.json       { version, bytes, files, folder, sha256 }
// (sha256: of the zip, which the agent installers check before unpacking it).
//
// Runs before `vite build` (see package.json). EXTENSION_DIR and AGENT_DIR
// override the source folders. No dependencies: a small ZIP writer over node:zlib.

import '../../scripts/sync-blocked-sites.mjs';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.env.EXTENSION_DIR || join(here, '../../extension'));
const out = join(here, '../public/downloads');
const FOLDER = 'job-board-extension'; // what the zip unpacks to

function files(dir, skip = []) {
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && !skip.includes(name))
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path, skip) : [path];
    });
}

// Every file under `dir` as a zip entry inside `folder/`.
function entriesFrom(dir, folder, skip) {
  return files(dir, skip).map((path) => ({
    name: folder + '/' + relative(dir, path).split('\\').join('/'),
    data: readFileSync(path),
  }));
}

// CRC-32 (zlib.crc32 exists from Node 22.2; this table is the fallback).
const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 =
  zlib.crc32 ||
  ((buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  });

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  // A fixed timestamp keeps the zip identical between builds of the same code.
  const time = 0, date = (2026 - 1980) << 9 | 1 << 5 | 1;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
const entries = entriesFrom(source, FOLDER);
const archive = zip(entries);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'job-board-extension.zip'), archive);
writeFileSync(
  join(out, 'extension.json'),
  JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      bytes: archive.length,
      files: entries.length,
      autofill: entries.some((e) => e.name.endsWith('/autofill.js')),
      folder: FOLDER,
      sha256: sha256(archive),
    },
    null,
    2
  ) + '\n'
);
console.log(`packed ${entries.length} files from ${source} → downloads/job-board-extension.zip (${archive.length} bytes, v${manifest.version})`);

// The apply agent. Unzipped next to the extension's folder, it finds the
// extension there by itself (agent/lib/config.js).
const agentSource = resolve(process.env.AGENT_DIR || join(here, '../../agent'));
const AGENT_FOLDER = 'job-board-agent';
const agentEntries = entriesFrom(agentSource, AGENT_FOLDER, ['node_modules', 'checks', 'apify']);
const agentArchive = zip(agentEntries);
const agentPackage = JSON.parse(readFileSync(join(agentSource, 'package.json'), 'utf8'));
writeFileSync(join(out, 'job-board-agent.zip'), agentArchive);
writeFileSync(
  join(out, 'agent.json'),
  JSON.stringify(
    { version: agentPackage.version, bytes: agentArchive.length, files: agentEntries.length, folder: AGENT_FOLDER, sha256: sha256(agentArchive) },
    null,
    2
  ) + '\n'
);
console.log(`packed ${agentEntries.length} files from ${agentSource} → downloads/job-board-agent.zip (${agentArchive.length} bytes)`);
