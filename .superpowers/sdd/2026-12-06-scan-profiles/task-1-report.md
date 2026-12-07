# Task 1 Report: Device and preset overrides

Implemented validated `--preset quick|deep` and `--form-factor mobile|desktop` options for `run` and `scan`. Invalid values exit with code 2 before creating a round; the flags remain unavailable to `analyze` and `preview`. Device overrides are applied to Lighthouse as one profile per run, and omitted options retain the mobile/default profile.

New round metadata records `scanProfile`; old round and history metadata without it resolve to `default`. Profile and device mismatches are excluded from history baselines/trends and identified in explicit comparison warnings.

## Test commands and outputs

- TDD red: `node --test test/config.test.mjs test/round.test.mjs test/e2e/cli.mjs` — desktop normalization returned `mobile` and new round metadata lacked `scanProfile`, as expected before implementation.
- `node --test test/config.test.mjs test/round.test.mjs test/history.test.mjs test/compare.test.mjs` — PASS, 48 tests, 0 failures.
- `node --test --test-name-pattern='invalid preset|quick and mobile|limited to run and scan|help lists' test/e2e/cli.mjs` — PASS, 4 tests, 0 failures.
- `node --test --test-name-pattern='desktop preset scan' test/e2e/cli.mjs` — PASS, 1 desktop Lighthouse scan; metadata and report both identify desktop.
- `node --test --test-name-pattern='scan in url mode|desktop preset scan' test/e2e/cli.mjs` — PASS, 2 tests, 0 failures; confirms default mobile behavior and desktop selection.
- Required combined command: `node --test test/config.test.mjs test/round.test.mjs test/e2e/cli.mjs` — 39 passed, 1 failed. Node reported the `test/e2e/cli.mjs` file as failed after the first two cases, without exposing a nested assertion or error; the new e2e cases pass when run by name.
- `git diff --check` — PASS.

## Round 1 fix

`killPortProcess()` now protects the CLI PID and every discoverable ancestor from termination. It filters protected PIDs and continues to other port owners, preserving cleanup for unrelated processes; if the process ancestry cannot be read, it fails closed.

- `node --test test/e2e/cli.mjs` — PASS, 18 tests, 0 failures. In particular, `port in use exits 3` passes without terminating its test worker.
- `node --test test/config.test.mjs test/round.test.mjs` — PASS, 37 tests, 0 failures.

The previously incomplete full CLI verification is resolved.

After review, reran the original combined command:

```text
$ node --test test/config.test.mjs test/round.test.mjs test/e2e/cli.mjs
ℹ tests 55
ℹ pass 55
ℹ fail 0
```
