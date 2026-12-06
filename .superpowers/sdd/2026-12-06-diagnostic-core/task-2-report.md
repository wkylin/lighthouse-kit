# Diagnostic Core Task 2 Report

## Summary

Implemented evidence-aware Chinese rule advice for Lighthouse findings.

- Added `adviceFor(id, { evidence, savings })` in `src/analyze/rules.mjs`.
- Added parameterized advice for directly usable milliseconds, bytes, selectors, labels, URLs, and source positions while preserving the exact legacy rule wording as fallback.
- Updated `findingsForPage` in `src/analyze/normalize.mjs` to call `adviceFor` with normalized per-page evidence and savings.
- Unknown audits continue to use their stripped Lighthouse title and description.
- Affected-page counts are not added to per-page advice; they remain merged finding metadata.
- Preserved category and title behavior.

## Files Changed

- `src/analyze/rules.mjs`
- `src/analyze/normalize.mjs`
- `test/normalize.test.mjs`

## Tests

- TDD red: `node --test test/normalize.test.mjs` initially failed because `adviceFor` was not exported.
- Focused: `node --test test/normalize.test.mjs` passed, 11 tests.
- Required targeted suite: `node --test test/normalize.test.mjs test/analyze.test.mjs` passed, 29 tests.
- Full unit suite: `npm test` passed with exit code 0.
- `git diff --check` passed.

## Self-review

- Confirmed parameterized text does not claim that measured values have already improved; unused-JS and LCP values are described as measured or Lighthouse-estimated potential savings.
- Confirmed `undefined`, `NaN`, and invalid/non-positive parameters do not enter advice.
- Confirmed generated source positions use the repository convention `line+1:column+1`.
- Confirmed byte values use the repository `KB` convention and include raw `bytes` for clarity.
- Confirmed evidence is capped and merged metadata behavior remains unchanged.
- Confirmed existing approved design and plan documents and unrelated untracked files were not modified.

## Concerns

- None.

## Round 1 Fix

### Reviewer findings addressed

1. Source-only evidence is now retained by `evidenceOf`: valid `generatedPosition` and normalized `sourceLocation` evidence are included in the return value instead of rows being discarded. `adviceFor` can therefore receive and format source-position evidence.
2. Lighthouse-estimated unused-JavaScript and image byte savings are now explicitly labeled as Lighthouse estimates instead of measured page data.

### Round 1 tests

- Added focused source-only generated-position and normalized source-location coverage in `test/normalize.test.mjs`.
- Added byte-estimate wording assertions for unused JavaScript and image delivery.

Command: `node --test test/normalize.test.mjs`

Pass output:

```text
✔ tests 13
✔ pass 13
✔ fail 0
```

Command: `node --test test/normalize.test.mjs test/analyze.test.mjs`

Pass output:

```text
✔ tests 31
✔ pass 31
✔ fail 0
```

### Round 1 self-review

- The source-only fix preserves valid 0-based positions and rejects invalid positions.
- Normalized `sourceLocation` is copied only when file, line, and column are valid.
- Estimated byte text is explicitly attributed to Lighthouse for both unused JavaScript and image delivery.
- No unrelated files or approved design/plan documents were changed.
