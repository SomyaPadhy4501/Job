# CLAUDE.md

Read **AGENTS.md** first (non-negotiables + the folder-context rule), then the
relevant sections of **CODEX.md**.

**Folder context rule:** every code folder has a `context.md`. Before you read or
edit any file in a folder, read that folder's `context.md` (a hook in
`.claude/settings.json` refuses the first touch until you have). If you add,
rename or delete a file, update that folder's `context.md` in the same change, then
run `npm run check:context`.
