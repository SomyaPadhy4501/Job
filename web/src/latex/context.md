# context.md — web/src/latex/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Everything LaTeX and resume-tailoring that runs in the browser: the pinned in-browser pdfLaTeX compiler (Siglum), the generators/converters for resume source (profile -> LaTeX, Jake's template), the "units" model of what the AI may change, the truth check that refuses invented claims, and the fit-to-one-page loop. Except `engine.js`, every module is plain JS with no React or DOM so `node --test` can import it.

## How it fits
- Callers: `pages/LatexEditor.jsx` (engine, `pageCount`, `fromProfile`, `TEMPLATE`), `components/TailorPanel.jsx` + `TailorEngine.jsx` (tailor, fit, jake), `pages/AutoApply.jsx` (`MODES`), `components/ModePicker.jsx` (`MODES`), `tailored-local.js` (`companyKey`), `components/JobDetail.jsx`/others via `MODES`.
- The AI rewrite itself is server-side (`POST /api/me/tailor`, `/api/me/tailor/evidence`; Rust `crates/api/src/tailor.rs`, reserved model). This folder only builds the request units, applies the reply (`apply`), then re-checks (`check`). CODEX says the agent re-checks too; in code, `agent/lib/tailor.js` mainly drives the LaTeX page and takes its PDF (the agent's own re-check is unverified).
- Compilation never sends the resume anywhere: only the engine and TeX bundles come from `https://packages.siglum.org`. Worker script is served from `/siglum/worker-<ver>.js` (vite copies it; own CSP in `vercel.json`).
- Tests importing these files: `test/tailor-engine.test.mjs`, `test/resume-tailor.test.mjs`, `test/latex-from-profile.test.mjs`, `test/agent-tailor.test.mjs`, `test/tailored-local.test.mjs`.

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `tailor.js` (880 lines) | Truth model: splits a resume into editable "units" (bullet text, skills section) vs a frozen skeleton; applies AI rewrites; `check` refuses changed skeleton, new tech/number/ownership/proper-name claims, skills beyond resume (Honest) or evidence/stack (Aggressive), added bullets, unknown LaTeX; company key/naming and reuse plan; keyword score | `MODES` (honest/aggressive labels+tips), `WORK_NEVER_CHANGES`, `units`, `skeleton`, `plain`, `cleanUnit`, `apply`, `claims`, `evidenceClaims`, `mismatches`, `stackClaims`, `check({base,tailored,evidence,mode,stack})`, `restore`, `FIT_START`/`FIT_END`/`fitBlock`/`stripFit`/`withFitBlock`, `companyKey`, `tailoredName`, `tailorPlan` (reuse/new per company), `bringable`, `keywordScore`, `changes` | R-J5 lives here. `check` strips the marked fit block first, so layout tightening is the only allowed layout change. Several queued roles at one company force Honest (see `tailorPlan`). |
| `fit.js` | Fits a tailored resume on one page: tighten layout (3 levels) -> ask AI to shorten bullets -> drop least relevant bullets one at a time (a job keeps >= 2 bullets, other lists >= 1; skills stay) | `FIT_LEVELS`, `pageCount(log, pdf)`, `tighten`, `fitLevel`, `nextDrop`, `dropUnit`, `fitToPage(src,{compile,shorten,onStep,maxDrops})` | Compiler and AI are injected, so tests need no browser. Layout changes go only inside the FIT block. |
| `jake.js` | Jake's Resume (sb2nov/resume, MIT) default template and a converter that moves a resume's content into it | `JAKE_PREAMBLE`, `isJake`, `readResume`, `writeJake`, `toJake(src)` | `toJake` returns null unless every bullet and skills line copies across word for word; the page then tailors the resume's own LaTeX instead. |
| `fromProfile.js` | One-page LaTeX resume generated from the profile object, plus the blank template | `PREAMBLE`, `tex(value)` (escape), `url(value)` (http/mailto only), `fromProfile(profile)`, `TEMPLATE` | Preamble has glyphtounicode/pdfgentounicode and determinism lines so identical source gives identical PDF bytes. |
| `engine.js` | Siglum (TeX Live 2026, pdfLaTeX) compiler wrapper: SHA-256-pins `busytex.js`, `busytex.wasm`, `xzwasm.js`, runs them from blob: URLs; one shared compiler, serialised compiles, Latin Modern fallback when a cm-super font is missing | `RUNTIME_HOST`, `acquireCompiler(onProgress)`, `releaseCompiler`, `compileSource(text)` -> `{result, usedLatinModern}`, `firstError`, `missingFont`, `withLatinModern`, `lowMemoryDevice` | R-E7. Constants `RELEASE`, `PINNED` hashes and `ENGINE_VERSION` (must equal `@siglum/engine` in `package.json`). Cached in Cache Storage `latex-engine-<release>`; file failing its hash is never run. |
| `blake3-disabled.js` | Stub for Siglum's broken optional BLAKE3 browser entry | `hash()` no-op | Wired by `resolve.alias` in `vite.config.js`; engine falls back to its own hash. |

## Subfolders
none

## Rules & gotchas
- R-J5 (never invent): AI edits bullet and skills text only; employers, dates, numbers, headings never change; one tailored resume per company; missing keywords are listed, never added. Do not weaken `check` to make a test or a job pass; the server also checks (`crates/api/src/tailor.rs`) and CODEX says the agent does; keep them consistent.
- R-J6: tailored output is stored on the user's device only (`../tailored-local.js`); nothing here posts a tailored resume to the server.
- R-E7: never loosen the compiler's integrity check; to upgrade Siglum update the npm package, `RELEASE`, the two hashes (from that release's `runtime.json`), `ENGINE_VERSION`, and the worker path in `vercel.json`.
- Keep `tailor.js`, `fit.js`, `jake.js`, `fromProfile.js` free of React/DOM imports (tests load them in Node). `jake.js` and `tailor.js` import each other's helpers (`plain`/`units`); avoid new cycles.
- Only one compile runs at a time (shared queue); do not create a second compiler instance.

## Change safely
- Tests: `node --test test/tailor-engine.test.mjs test/resume-tailor.test.mjs test/latex-from-profile.test.mjs test/tailored-local.test.mjs test/agent-tailor.test.mjs` from the repo root. Bug fix = failing test first (R-K3).
- Browser check: `cd web && npm run dev`, open `/resumes/latex` (full page load) and run a tailor on a job.
- Change in `check`/`units`: also check `agent/lib/tailor.js` (drives this page) and `crates/api/src/tailor.rs` prompts/validation; mention in HANDOFF (R-G8).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
