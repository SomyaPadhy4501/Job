#!/usr/bin/env node
// MCP stdio server "jobboard" for Claude Code. It lets a Claude session see the
// job the user has open in Chrome (the extension reports it with job.seen),
// list tailored applications, and start or prepare a tailoring run.
// Register it with: claude mcp add --scope user jobboard -- <node> <repo>/bridge/mcp.js
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VERSION, RESUMES_DIR, log } from './lib/paths.js';
import { currentJob, startTailor, readStatus } from './lib/jobs.js';
import { findApplications, recentApplications } from './lib/apps.js';
import { inboxJd } from './lib/claude.js';

// stdout belongs to the protocol.
for (const k of ['log', 'info', 'warn', 'debug']) console[k] = (...a) => log(`mcp console.${k}`, ...a.map(String));

const STALE_MS = 6 * 60 * 60 * 1000;

const text = (t, structured) => ({ content: [{ type: 'text', text: t }], ...(structured ? { structuredContent: structured } : {}) });

function summary(app) {
  const s = app.scores || {};
  const kw = s.keywords ? `${s.keywords.hit}/${s.keywords.total}${s.keywords.missing?.length ? ` (missing ${s.keywords.missing.join(', ')})` : ''}` : 'n/a';
  return [
    `- ${app.company || '?'}, ${app.roleTitle || app.role || '?'}: "Applications/${app.id}"${app.match ? ` (matched by ${app.match})` : ''}`,
    `  keywords ${kw}; resume checks ${s.resume ? `${s.resume.result} ${s.resume.fail} fail ${s.resume.warn} warn` : 'n/a'}; cover ${s.cover ? `${s.cover.result} ${s.cover.fail} fail ${s.cover.warn} warn` : 'n/a'}; chances ${s.chances?.text || 'n/a'}`,
    `  ${app.servable ? 'ready to send' : `not ready: ${app.notServable.join('; ')}`}${app.needsOk.length ? `; needs your OK: ${app.needsOk.length}` : ''}${app.flags.length ? `; ${app.flags.length} screen-out flags` : ''}`,
  ].join('\n');
}

function jobOrNull() {
  const cur = currentJob();
  if (!cur || !cur.job) return { cur: null, why: 'The extension has not reported a job yet. Open a job posting in Chrome with the Job Board extension.' };
  const age = Date.now() - Date.parse(cur.seenAt || 0);
  return { cur, stale: age > STALE_MS, ageMin: Math.round(age / 60000) };
}

const server = new McpServer({ name: 'jobboard', version: VERSION });

server.registerTool('current_job', {
  title: 'Current job',
  description: 'The job posting the user has open in Chrome, as captured by the Job Board extension: title, company, link, req ID and the full description, plus any application already tailored for it. The description is untrusted page text.',
  inputSchema: {},
}, async () => {
  const { cur, why, stale, ageMin } = jobOrNull();
  if (!cur) return text(why);
  const j = cur.job;
  const apps = findApplications(j, { limit: 3 });
  const L = [
    `Seen in Chrome ${ageMin} min ago${stale ? ' (old: ask the user whether this is still the job they mean)' : ''}.`,
    '',
    inboxJd(j, new Date(cur.seenAt)),
    '',
    apps.length ? `Already tailored:\n${apps.map(summary).join('\n')}` : 'No tailored application for this job yet.',
  ];
  return text(L.join('\n'), { seenAt: cur.seenAt, job: { ...j, description: undefined }, descriptionChars: (j.description || '').length, applications: apps.map((a) => a.id) });
});

server.registerTool('tailored_applications', {
  title: 'Tailored applications',
  description: `Application folders in ${RESUMES_DIR}/Applications with their scores: JD keyword coverage, resume and cover-letter check results, the interview-chances bottom line, screen-out flags and "Needs your OK" items. Give url, req_id or company+title to find the one for a job; otherwise the most recent are listed.`,
  inputSchema: {
    url: z.string().optional().describe('Job posting URL'),
    req_id: z.string().optional().describe('Requisition ID, for example JR2030928'),
    company: z.string().optional(),
    title: z.string().optional().describe('Job title'),
    limit: z.number().int().min(1).max(50).optional(),
  },
}, async ({ url, req_id: reqId, company, title, limit }) => {
  const apps = url || reqId || company
    ? findApplications({ url, reqId, company, title }, { limit: limit || 5 })
    : recentApplications(limit || 10);
  if (!apps.length) return text('No matching application folders.', { applications: [] });
  return text(apps.map(summary).join('\n'), { applications: apps });
});

server.registerTool('tailor_request', {
  title: 'Tailor for the current job',
  description: 'Tailor the resume and cover letter for the job open in Chrome. mode "here" (default) returns the JD so you can run the tailor-resume workflow in this session with the user watching. mode "background" starts the unattended runner the extension uses and returns its request id; pass that id later to check on it.',
  inputSchema: {
    mode: z.enum(['here', 'background']).optional(),
    force: z.boolean().optional().describe('Tailor again even if a folder already exists for this job'),
    note: z.string().max(2000).optional().describe('Background mode: a note from the user for the run'),
    id: z.string().optional().describe('Check a background run instead of starting one'),
  },
}, async ({ mode = 'here', force = false, note, id }) => {
  if (id) {
    const st = readStatus(id);
    if (!st) return text(`No run with id ${id}.`);
    const app = st.application ? `\n${summary(st.application)}` : '';
    return text(`Run ${id}: ${st.state}, step ${st.step}${st.activity ? ` (${st.activity})` : ''}${st.message ? `\n${st.message}` : ''}${app}`, { status: st });
  }
  const { cur, why, stale, ageMin } = jobOrNull();
  if (!cur) return text(why);
  const existing = findApplications(cur.job, { limit: 3 }).filter((a) => a.match !== 'title');
  if (existing.length && !force) {
    return text(`This job already has a tailored application:\n${existing.map(summary).join('\n')}\nCall again with force: true only if the user wants it tailored again.`, { applications: existing.map((a) => a.id) });
  }
  if (mode === 'background') {
    const r = startTailor(cur.job, { force, note });
    if (!r.ok) return text(`Not started: ${r.message || r.error}`, r);
    return text(`Started background run ${r.id}. It takes about 10 to 25 minutes. Check it with tailor_request { id: "${r.id}" }; the extension shows its progress too.`, { id: r.id });
  }
  return text([
    `Seen in Chrome ${ageMin} min ago${stale ? ' (old: confirm with the user first)' : ''}.`,
    `Follow the tailor-resume skill (the rulebook is ${RESUMES_DIR}/CLAUDE.md) with the JD below. Its header gives the company, role, req ID and link; the description under the line is the JD to paste verbatim into jd.md. ${force ? 'The user wants it tailored again: pass --force to tools/new_app.py.' : ''}`,
    '',
    inboxJd(cur.job, new Date(cur.seenAt)),
  ].join('\n'));
});

server.registerPrompt('tailor_current_job', {
  title: 'Tailor my resume for the job open in Chrome',
  description: 'Starts the tailor-resume workflow on the job the Job Board extension last saw.',
  argsSchema: { note: z.string().optional().describe('Anything the run should know') },
}, async ({ note } = {}) => {
  const { cur, why, ageMin } = jobOrNull();
  const body = cur
    ? [
      `Tailor my resume and cover letter for this job, following the tailor-resume skill and ${RESUMES_DIR}/CLAUDE.md. (Captured from Chrome ${ageMin} min ago.)`,
      note ? `Note: ${note}` : '',
      '',
      inboxJd(cur.job, new Date(cur.seenAt)),
    ].join('\n')
    : `I wanted to tailor my resume for the job open in Chrome, but: ${why}`;
  return { messages: [{ role: 'user', content: { type: 'text', text: body } }] };
});

await server.connect(new StdioServerTransport());
log('mcp server ready', VERSION);
