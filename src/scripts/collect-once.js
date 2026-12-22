'use strict';

// One-shot collection run. Useful for manual backfills or testing:
//   npm run collect                      every scheduled source
//   npm run collect -- --source jsearch  one source only, including the
//                                        `cadence: 'daily'` ones the regular
//                                        run skips (see SCHEDULED_COMPANIES)
//   npm run collect -- --cadence wide    only the entries with that cadence
//                                        (the discovered Workday employers)
//   npm run collect -- --cadence workday --rotate
//                                        start each 3-hour slot's run at the
//                                        other half of the list, so a run
//                                        that runs out of time skips
//                                        different employers each time
//   FETCH_MINUTES=40 npm run collect     give up on rate-limited platforms
//                                        after 40 minutes (see http.js)
// GitHub Actions sets REQUIRE_DATABASE_URL=1: without DATABASE_URL the run
// would quietly write to a throwaway SQLite file on the runner and report
// success while nothing reached the real database.
// First, before pg loads, so its instrumentation applies.
const telemetry = require('../telemetry');
telemetry.init('jobboard-collector');
const { COMPANIES } = require('../config');
const { collectAll } = require('../services/collect');
const { setDeadline } = require('../collectors/http');

function argValue(argv, name) {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1] || null;
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

if (process.env.REQUIRE_DATABASE_URL === '1' && !process.env.DATABASE_URL) {
  console.error('collect failed: DATABASE_URL is not set (check the repository secret).');
  process.exit(1);
}

// --source wins over --cadence; neither means every scheduled source (null).
function pickCompanies(source, cadence) {
  if (source) return COMPANIES.filter((c) => c.source === source);
  if (cadence) return COMPANIES.filter((c) => c.cadence === cadence);
  return null;
}

// A run where no company answered (network down, every source blocked) is a
// failure, not an empty success.
function failureOf(result) {
  if (result.companiesOk === 0) return 'no company could be fetched';
  return null;
}

(async () => {
  try {
    const argv = process.argv.slice(2);
    const source = argValue(argv, '--source');
    const cadence = argValue(argv, '--cadence');
    let companies = pickCompanies(source, cadence);
    // Workday paces GitHub's runners, so a run reaches about half its
    // employers before FETCH_MINUTES; alternating the starting half by 3-hour
    // slot means each is fetched at least every other run.
    if (companies && argv.includes('--rotate')) {
      const slot = Math.floor(Date.now() / (180 * 60_000));
      const at = (slot % 2) * Math.ceil(companies.length / 2);
      companies = [...companies.slice(at), ...companies.slice(0, at)];
    }
    if (companies && !companies.length) throw new Error(`no COMPANIES entries with ${source ? `source '${source}'` : `cadence '${cadence}'`}`);
    // FETCH_MINUTES: stop waiting on rate-limited platforms after this long,
    // so the run stores what it fetched before the workflow's timeout kills it.
    const budget = Number(process.env.FETCH_MINUTES) || 0;
    if (budget > 0) setDeadline(Date.now() + budget * 60_000);
    const result = await collectAll(companies ? { companies } : {});
    console.log(JSON.stringify({ ...result, errors: result.errors?.length ?? 0 }, null, 2));
    const failure = failureOf(result);
    if (failure) console.error(`collect failed: ${failure}`);
    // process.exit doesn't wait for buffered spans/logs: send them first.
    await telemetry.shutdown();
    process.exit(failure ? 1 : 0);
  } catch (err) {
    console.error('collect failed:', err.message);
    telemetry.recordException(err);
    await telemetry.shutdown();
    process.exit(1);
  }
})();
