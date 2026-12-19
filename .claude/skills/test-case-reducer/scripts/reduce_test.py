#!/usr/bin/env python3
"""Reduce a failing test file to a smaller one that still fails the same way.

The file is reduced line by line. Each candidate is written over the test file,
the command is run, and the oracle decides whether the failure is still there.
The original is always put back afterwards; the result goes to
<name>.reduced<ext> (or --output), and a copy of the original to <name>.orig<ext>.

Strategies:
  aggressive    binary halving, then delta debugging (ddmin), then greedy cleanup
  balanced      delta debugging only (default)
  conservative  greedy one-line removal only
"""

import argparse
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path


def parse_args():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("test_file", help="file to reduce (it is rewritten while the reduction runs)")
    p.add_argument("--command", required=True, help="shell command that runs the test")
    p.add_argument("--oracle", required=True, choices=["exit_code", "exception", "output_pattern", "assertion"])
    p.add_argument("--expected", required=True,
                   help="exit code (or 'nonzero'), exception name, regex, or assertion text")
    p.add_argument("--strategy", default="balanced", choices=["aggressive", "balanced", "conservative"])
    p.add_argument("--timeout", type=float, default=30.0, help="seconds per run (a timeout counts as not failing)")
    p.add_argument("--cwd", default=None, help="directory to run the command in (default: current)")
    p.add_argument("--output", default=None, help="where to write the reduced file")
    p.add_argument("--no-syntax-check", action="store_true",
                   help="for .py files, run candidates that do not compile instead of skipping them")
    return p.parse_args()


class Oracle:
    def __init__(self, args, path, original):
        self.args = args
        self.path = path
        self.original = original
        self.cache = {}
        self.runs = 0
        self.check_syntax = path.suffix == ".py" and not args.no_syntax_check and "SyntaxError" not in args.expected
        if args.oracle == "output_pattern":
            self.pattern = re.compile(args.expected)

    def text(self, keep):
        return "".join(self.original[i] for i in keep)

    def __call__(self, keep):
        key = tuple(keep)
        if key not in self.cache:
            self.cache[key] = self._run(self.text(keep))
        return self.cache[key]

    def _run(self, text):
        if self.check_syntax:
            try:
                compile(text, str(self.path), "exec")
            except (SyntaxError, ValueError):
                return False
        self.path.write_text(text)
        self.runs += 1
        try:
            r = subprocess.run(self.args.command, shell=True, cwd=self.args.cwd, capture_output=True,
                               text=True, errors="replace", timeout=self.args.timeout)
        except subprocess.TimeoutExpired:
            return False
        out = r.stdout + r.stderr
        kind, expected = self.args.oracle, self.args.expected
        if kind == "exit_code":
            return r.returncode != 0 if expected.lower() in ("nonzero", "non-zero") else r.returncode == int(expected)
        if kind == "output_pattern":
            return bool(self.pattern.search(out))
        # exception / assertion: the name must appear and the run must have failed
        return r.returncode != 0 and expected in out


def binary(items, test):
    """Keep halving while one half alone still fails."""
    while len(items) > 1:
        half = len(items) // 2
        if test(items[:half]):
            items = items[:half]
        elif test(items[half:]):
            items = items[half:]
        else:
            break
    return items


def ddmin(items, test):
    """Zeller's delta debugging: try subsets, then complements, at finer granularity."""
    n = 2
    while len(items) >= 2:
        size = -(-len(items) // n)
        chunks = [items[i:i + size] for i in range(0, len(items), size)]
        for chunk in chunks:
            if test(chunk):
                items, n = chunk, 2
                break
        else:
            for i in range(len(chunks)):
                rest = [x for j, c in enumerate(chunks) if j != i for x in c]
                if test(rest):
                    items, n = rest, max(n - 1, 2)
                    break
            else:
                if n >= len(items):
                    break
                n = min(len(items), n * 2)
    return items


def greedy(items, test):
    """Drop one line at a time until no single line can go."""
    changed = True
    while changed:
        changed = False
        for i in range(len(items) - 1, -1, -1):
            candidate = items[:i] + items[i + 1:]
            if test(candidate):
                items, changed = candidate, True
    return items


STRATEGIES = {
    "aggressive": [binary, ddmin, greedy],
    "balanced": [ddmin],
    "conservative": [greedy],
}


def main():
    args = parse_args()
    path = Path(args.test_file).resolve()
    original_text = path.read_text()
    original = original_text.splitlines(keepends=True)
    backup = path.with_name(f"{path.stem}.orig{path.suffix}")
    output = Path(args.output).resolve() if args.output else path.with_name(f"{path.stem}.reduced{path.suffix}")
    shutil.copyfile(path, backup)

    test = Oracle(args, path, original)
    items = list(range(len(original)))
    start = time.time()
    try:
        if not test(items):
            print("The original test does not meet the oracle; nothing to reduce. "
                  "Check --command, --oracle and --expected.", file=sys.stderr)
            return 2
        for step in STRATEGIES[args.strategy]:
            before = len(items)
            items = step(items, test)
            print(f"{step.__name__}: {before} -> {len(items)} lines ({test.runs} runs)", file=sys.stderr)
    except KeyboardInterrupt:
        print("Interrupted; writing the smallest failing version found so far.", file=sys.stderr)
    finally:
        path.write_text(original_text)

    output.write_text(test.text(items))
    print(f"Reduced {len(original)} -> {len(items)} lines in {test.runs} runs, {time.time() - start:.1f}s")
    print(f"Result:   {output}")
    print(f"Original: {path} (unchanged; copy at {backup})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
