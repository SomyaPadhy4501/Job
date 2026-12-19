# Reduction algorithms

All three work on a list of units (lines, for `reduce_test.py`) and a test
`fails(units) -> bool` that writes the candidate, runs it, and asks the oracle.
A candidate that times out, or (for `.py`) doesn't compile, counts as "doesn't fail".
Results are cached, so the same candidate is never run twice.

## Binary search (halving)

```
while len(units) > 1:
    if fails(first half):    units = first half
    elif fails(second half): units = second half
    else: stop
```

- Cost: about `2 * log2(n)` runs.
- Good when the failure lives in one contiguous region (a large input file, a
  long sequence of steps). Stops early as soon as the failure needs lines from
  both halves, e.g. an import at the top and a call at the bottom.
- Use it as a first pass, then hand the result to ddmin.

## Delta debugging (ddmin)

Zeller and Hildebrandt, "Simplifying and Isolating Failure-Inducing Input" (2002).

```
n = 2
while len(units) >= 2:
    split units into n chunks
    if some chunk alone fails:          units = that chunk;          n = 2
    elif some complement fails:         units = units minus chunk;   n = max(n - 1, 2)
    elif n >= len(units):               stop
    else:                               n = min(2n, len(units))
```

- Result is **1-minimal**: removing any single remaining unit makes the failure go away.
- Cost: best case `O(log n)`, worst case `O(n^2)` runs.
- Trying complements (remove one chunk) is what lets it handle failures that need
  lines spread across the file.

## Greedy one-at-a-time

```
repeat until nothing changes:
    for each unit, last to first:
        if fails(units without it): drop it
```

- Also reaches 1-minimal; `O(n)` runs per sweep, often several sweeps.
- Slow on big inputs but predictable, and it keeps the file in a readable order.
  Best for cleanup after ddmin or for tests that are already small.
- Going last to first means a removal doesn't shift the indices still to visit.

## Choosing units

Lines are cheap and language-neutral but produce many broken candidates
(unbalanced braces, a `def` with no body). Ways to do better by hand:

- **Hierarchical delta debugging (HDD):** reduce top-level blocks first
  (functions, classes, `it(...)` blocks), then statements inside the survivors,
  then expressions. Far fewer syntax errors.
- **Structured inputs (JSON, YAML):** reduce array elements and object keys
  rather than lines; keep the document valid at every step.
- **Token-level cleanup:** after line reduction, shorten long literals and
  argument lists by hand.

## Oracle pitfalls

- **Slippage:** the reduced test fails, but for a different reason (a
  `NameError` after the setup was removed). Guard against it with a specific
  oracle: an `output_pattern` on the exact message, not just `exit_code nonzero`.
- **Flaky tests:** a candidate that fails only sometimes makes the result
  wrong. Make the test deterministic first (fixed seeds, no wall clock, no network).
- **State:** if the test writes to a database or files, each run must start
  clean, or earlier runs leak into later verdicts.
