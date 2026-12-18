'use strict';

const { fetchJson } = require('./http');
const { looksGermany, looksSoftware } = require('../services/normalize');

// Arbeitnow (https://www.arbeitnow.com), a job board for Germany, through its
// free public API: https://www.arbeitnow.com/api/job-board-api?page=N, 300
// postings a page, newest first, each with the full description. The API's
// terms ask for no abuse and a link back: a few pages per collect, and every
// row links to the posting on Arbeitnow, where its apply button leads to the
// employer.
//
// Only postings in a German place are kept. Arbeitnow also relays roles from
// elsewhere, and many read only "Remote" or name no place: those can't be
// told apart from a remote role in another country, so they are skipped.
//
// Many postings are in German; src/scripts/translate-jobs.js adds an English
// version after the collect.
//
// Config shape: { source: 'arbeitnow', displayName, maxPages }

const API = 'https://www.arbeitnow.com/api/job-board-api';
const DEFAULT_MAX_PAGES = 8;

async function fetchCompany(company = {}) {
  const maxPages = company.maxPages || DEFAULT_MAX_PAGES;
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const body = await fetchJson(`${API}?page=${page}`);
    const rows = Array.isArray(body?.data) ? body.data : [];
    for (const j of rows) {
      const location = String(j.location || '').trim();
      if (!looksGermany(location)) continue;
      const title = j.title || '';
      if (!looksSoftware(title, 'arbeitnow') && !/entwickl|informatik|software|daten/i.test(title)) continue;
      out.push({
        source: 'arbeitnow',
        external_id: j.slug,
        company_name: j.company_name,
        job_title: j.title,
        location: j.remote ? `${location} (Remote)` : location,
        countries: ['DE'],
        apply_url: j.url,
        description: j.description || '',
        date_posted: j.created_at ? new Date(j.created_at * 1000).toISOString() : null,
      });
    }
    if (!body?.links?.next || rows.length === 0) break;
  }
  return out;
}

module.exports = { fetchCompany, source: 'arbeitnow' };
