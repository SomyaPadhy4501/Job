# Job Board bridge

Connects the Job Board extension to `~/Desktop/Resumes for Job` and to Claude Code, all on this Mac.

| File | What it does |
|---|---|
| `host.js` | Native-messaging host `com.jobboard.bridge`. Chrome starts it through `bin/host` for each message. It answers only extension `deleknoaeibijjmfngfobapnpbekhcel`. |
| `run.js` | The detached runner, one per request. It runs `claude -p` in the resume folder and owns the lock, status, timeout, cancel, tamper check and `index.json`. |
| `mcp.js` | MCP server `jobboard`. It has the tools `current_job`, `tailored_applications` and `tailor_request`, and the prompt `tailor_current_job`. |
| `lib/` | Shared code: paths, application parsing, starting runs, and the Claude flags, settings and prompts. |
| `install.sh` | Sets up the wrapper, the browser manifests, `npm install` and `claude mcp add`. Run `zsh install.sh --uninstall` to undo it. |

## Install

```bash
zsh ~/Desktop/Job/bridge/install.sh
```

Then reload the extension. The script is safe to run again. It needs node 20+ and Claude Code signed in: run `claude`, then `/login`.

## Messages (extension → host)

Each message is a uint32 LE length followed by JSON `{type, ...}`. Each reply is `{ok, type, ...}`, or `{ok:false, error, message}` on failure. A `nonce` you send is echoed back.

| type | fields | reply |
|---|---|---|
| `ping` | | version, resumesDir, resumesFound, skillFound, claude, active |
| `tailor.start` | `job{url,title,company,location,reqId,posted,deadline,salary,source,description}`, `force?`, `note?` | `{id, status}`. Returns `busy` (with the active run) or `already_tailored` (with `applications`) instead when those apply. |
| `tailor.status` / `answers.status` | `id` | `{status}` (see below) |
| `tailor.cancel` | `id` | `{status}` |
| `tailor.active` | | `{status}` or `status: null` |
| `applications.find` | `job` or `url`, `reqId`, `company`, `title` | `{applications}`, best match first. Each has `match`: `req`, `url` or `title`. |
| `applications.recent` | `limit?` | `{applications}` |
| `file.get` | `app`, `kind: resume\|cover` | `{name, mime, size, base64}`. Only for servable applications, up to 700 KB, and only after a realpath check that the file is inside `Applications/`. |
| `file.text` | `app`, `kind: cover\|formAnswers\|report\|jd\|chances` | `{name, text}`. The cover and form answers are returned only for servable applications. |
| `open` | `app`, `kind: resume\|cover\|folder\|report\|claude`, `q?` | Opens the file in its macOS app. For `claude`, it opens `claude-cli://open?cwd=<Resumes>&q=…`. |
| `job.seen` | `job`, `tab?` | Writes `current.json` for the MCP server. |
| `answers.saved` | `app` | `{answers[{question,answer}]}` from `form_answers.md`. Answers marked `[YOU FILL]` or `FILL-` are left out, and so are authorization, sponsorship, salary, EEO, relocation, start-date and links questions. Only for servable applications. |
| `applications.applied` | `app` | `{status, changed, committed}`. Runs `tools/track.py set <folder> status=Applied`, then commits only that folder and `Applications/tracker.md`. If the status is already past Tailored, it changes nothing. |
| `answers.draft` | `app`, `questions[{id,label,type,options,required,maxLength}]`, `job?` | `{id, status}`. When the run is done, `status.answers` is `[{id,label,answer,needsUser,reason,sources}]`. |

**Status** fields: `state`, `step`, `steps`, `activity`, `folder`, `application`, `error`, `message`, `denials`, `tampered`, `skill`, `costUsd` and `durationMs`.
- `state` is one of `queued`, `running`, `done`, `error`, `cancelled`, `timeout` or `tampered`.
- `step` is one of `queued`, `starting`, `intake`, `parse`, `resume`, `build`, `cover`, `chances`, `report` or `done`.
- `error` values include `signed_out`, `busy`, `no_folder` and `claude_failed`.
- A hard screen-out run ends `done`. Its application has `status: "Blocked"`, `blocked: true`, no PDFs, and `notServable: ["blocked"]`.

**Application** fields:
- Identity: `id` (`<Type>/<Folder>`), `path`, `type`, `folder`, `company`, `role`, `roleTitle`, `reqId`, `link`, `location`, `date`, `version`, `deadline`.
- Status: `status` and `blocked`, both from `app.json`.
- `files`: the file names present in the folder.
- `scores.keywords {hit,total,found,missing}`: from `.build/check.txt`.
- `scores.resume` and `scores.cover {result,fail,warn}`: from `check.txt` and `cover_check.txt`.
- `scores.chances {text,band,low,high}`: from the `## Bottom line` of `interview_chances.md`.
- `flags`: report.md §1.
- `needsOk`: report.md §8.
- `claims {reworded, coverTerms}`: words the checks say are not in the source.
- `servable` and `notServable[]`.

An application is **servable** only when all of these hold:
- the checks PASS;
- each PDF is newer than its `.tex`;
- the run that made it changed no protected file;
- its `.tex` uses no file-reading or other risky LaTeX commands beyond what the master uses.

## What a run may do

`run.js` writes these files:
- `<Resumes>/.inbox/<id>/jd.md`: the header and a line marking the page text as untrusted. It is deleted after the run, and a copy is kept in the state folder.
- `requests/<id>/settings.json`

It then runs, with `cwd` set to the resume folder:

```
claude -p "/tailor-resume …RESULT_FOLDER=…" --output-format stream-json --verbose --session-id <uuid>
  --strict-mcp-config --tools Read,Write,Edit,Bash,Glob,Grep --settings <state>/requests/<id>/settings.json
  --permission-prompts none --setting-sources user
```

**Environment:** the run's environment is built from scratch, so `ANTHROPIC_API_KEY` is never passed. It contains:
- PATH: Homebrew, `~/.local/bin`, BasicTeX, and the system folders;
- HOME, USER, LOGNAME, TMPDIR, LANG and SHELL;
- `openin_any=p`, `openout_any=p` and `shell_escape=f`.

**Permissions:** anything the settings file doesn't allow is refused, never asked about. The settings allow only these:
- reads inside the folder and of the tailor-resume skill;
- writes and edits under `Applications/`;
- these tools: `new_app.py`, `build_app.py`, `build.sh`, `build_cover.sh`, `check*.py`, `compare_pdf.py` and `track.py`;
- `cp` from master into Applications;
- `git add "Applications/…"` and `git commit -m`.

They deny edits to `master/`, `tools/`, `prompts/`, `.claude/`, `.git/`, `.inbox/` and `CLAUDE.md`. They also deny web tools, network commands, `rm`, interpreters, other git commands and `tools/selftest.sh`.

**Tamper check:** before and after each run, the runner hashes these:
- `CLAUDE.md`;
- `master/**`, including `.build`;
- `tools/**`, except `__pycache__`;
- `prompts/**` and `.claude/**`;
- `~/.claude/skills/tailor-resume/SKILL.md`.

**Limits:** a tailoring run times out after 30 minutes, and an answers run after 10. Cancel kills Claude's whole process group.

`--setting-sources user` takes the place of `--restricted`. `--restricted` also drops `~/.claude/skills`, so `/tailor-resume` would not expand (checked with 2.1.287). Set `JOBBOARD_RESTRICTED=1` to use it anyway; the prompt then falls back to reading CLAUDE.md.

## Environment overrides

- `JOBBOARD_RESUMES_DIR`: the resume folder (default `~/Desktop/Resumes for Job`).
- `JOBBOARD_STATE_DIR`: the state folder (default `~/Library/Application Support/JobBoardBridge`). It holds `requests/<id>/` (request, status, settings, stream.jsonl, argv), `tailor.lock`, `index.json`, `current.json` and `bridge.log`.
- `JOBBOARD_CLAUDE_BIN`: a different `claude` binary.
- `JOBBOARD_TIMEOUT_MS`: a different tailoring timeout.
- `JOBBOARD_RESTRICTED`: run with `--restricted` (see above).
