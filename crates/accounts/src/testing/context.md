# context.md — crates/accounts/src/testing/
> READ THIS FIRST before reading or editing any file in this folder. Indexed 2026-12-17 @ 7177e42.

## Purpose
Holds the throwaway RSA key pair used by `../testing.rs` to sign fake Google ID tokens in tests. It is not a Rust module directory (there is no `.rs` file here); the files are embedded with `include_bytes!("testing/private.pem")` and `include_bytes!("testing/public.pem")`.

## How it fits
- Consumed only by `crates/accounts/src/testing.rs` (`sign_google_token`, `test_verifier`), which compiles for `cfg(test)` or the `test-util` feature, so `crates/api` tests can sign in fake users.
- Trusted nowhere else: production verifies against Google's published keys only (`crates/accounts/src/google.rs`).

## Files
| File | What it does | Key exports / entry points | Notes |
|---|---|---|---|
| `README` | States the keys are throwaway test keys, trusted nowhere | — | Plain text |
| `private.pem` | RSA private key for signing fake ID tokens (kid `test-key-1`) | included by `testing.rs` | Public test key on purpose; listed in CODEX Appendix A as public test keys. R-E1 "never commit *.pem" does **not** apply to these; never add a real key here |
| `public.pem` | Matching RSA public key; the test verifier trusts only this | included by `testing.rs` | Regenerating requires updating both files together |

## Subfolders
none

## Rules & gotchas
- R-E1/R-E2: these are the only `.pem` files intended to be committed here (and `crates/api/tests/fixtures/alexa/*.pem` for Alexa). Do not put anything production-valid in this folder, and do not reuse `TEST_DATA_KEY` in prod.
- Never compile these into the deployed function: `testing` is behind `cfg(any(test, feature = "test-util"))`.

## Change safely
Replace both PEMs together, then `docker compose run --rm cargo test --workspace` (sign-in tests in `crates/api/tests/api.rs` depend on them).

## Keep this current
If you add, rename or delete a file in this folder, update the Files table in the same change. If you change what the folder is for, update Purpose.
