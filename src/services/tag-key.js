'use strict';

// What an AI tag was read from (migration 028). A stored verdict holds
//   ai_tag_key = '<VERSION>:'    || md5(job_title || '|' || description)
// and a posting the model couldn't answer for holds
//   ai_tag_key = '<VERSION>-no:' || md5(…)
// so it isn't asked about again until its text changes. The DB backends
// compute the same md5 in SQL (src/db/pg.js, src/db/sqlite.js), so this
// formula and theirs must stay identical. Bump VERSION when the prompt,
// validation or model pool changes enough that every posting should be
// read again. No other imports: src/db loads this on every API cold start.

const crypto = require('node:crypto');

const VERSION = 'role-sponsor-v3';

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
const textMd5 = (jobTitle, description) => md5(`${jobTitle || ''}|${description || ''}`);
const tagKey = (jobTitle, description) => `${VERSION}:${textMd5(jobTitle, description)}`;
const noTagKey = (jobTitle, description) => `${VERSION}-no:${textMd5(jobTitle, description)}`;

module.exports = { VERSION, md5, textMd5, tagKey, noTagKey };
