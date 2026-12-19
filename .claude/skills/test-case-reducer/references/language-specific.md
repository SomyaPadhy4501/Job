# Language-specific reduction

Line reduction by the script gets you most of the way. These are the manual
rewrites that take a result the rest of the way, and how to run one test fast.

## Python

- Run one test: `python3 -m pytest path/test_x.py::TestCls::test_name -x -q`
  or `python3 -m unittest path.test_x.TestCls.test_name`.
- Inline `setUp`: move only the attributes the failing test reads into the test,
  then drop the class and call the code at module level.
- Replace `self.assertEqual(f(x), y)` with a bare `f(x)` when the failure is an
  exception raised inside `f`.
- Remove unused imports last: removing one early can hide a side-effect import
  the failure needs.
- Oracle: `--oracle exception --expected ZeroDivisionError` matches the traceback.

## JavaScript / TypeScript

- Run one test: `node --test --test-name-pattern "<name>" file.test.mjs`, or
  `npx vitest run file -t "<name>"`, `npx jest file -t "<name>"`.
- Unwrap `describe`/`it` and call the code directly in a `.mjs` file run with
  `node`; top-level `await` works there.
- Replace mocks with the smallest literal object that has the fields the code reads.
- Async failures: make sure the rejection exits non-zero (unhandled rejections do
  in current Node) so `exit_code` oracles see it.

## Java

- Run one test: `mvn -q test -Dtest=Cls#method` or
  `gradle test --tests Cls.method`.
- Drop `@Before`/`@After` methods and fields the test doesn't use; move the rest
  into the test method.
- Reduce to a `main` method in one class when the framework isn't part of the bug.
- Line reduction breaks braces often; prefer the conservative strategy or reduce
  method bodies by hand.

## C / C++

- Compile and run in the command: `cc -g t.c -o t && ./t`. A compile error then
  counts as "doesn't fail" for an `output_pattern` oracle but not for
  `exit_code nonzero`: use a specific oracle.
- Remove includes last; replace library types with plain structs where possible.
- For crashes, match the sanitizer message: build with `-fsanitize=address,undefined`
  and use `--oracle output_pattern --expected "heap-buffer-overflow"`.
- `creduce` / `cvise` do token-level reduction for C/C++ and are worth it on big files.

## Rust

- Copy the failing `#[test]` and the helpers it needs into its own file under the
  crate's `tests/` folder and reduce that file, not the module it came from.
- Run one test: `cargo test -q --test <file> <test_name>`.
- Cargo rebuilds on every candidate, so set `--timeout` generously and prefer the
  balanced strategy; build once beforehand so dependencies are cached.
- Oracle: `--oracle output_pattern --expected "panicked at .*<message>"`.
