# Task 2 Report: Quick/deep page selection and multi-seed discovery

Implemented profile-aware page selection in `src/scan-profile.mjs` and integrated it into `src/cli.mjs`. No preset preserves legacy implicit/discovery behavior; quick uses requested or configured pages and never crawls; deep uses requested/configured pages as discovery seeds. Explicit deep seeds do not disable discovery, and device/category/run/auth/crawl settings remain unchanged.

Extended `discoverPages` with deterministic `startPages` traversal. Seeds are added in order, canonical URLs and slugs are deduplicated across seeds, authentication hooks continue to run for pages and sitemap requests, and same-origin/outside-redirect protections remain intact. Existing visited, limited, limitReasons, errors, and skipped metadata is preserved. Initial seed navigation is capped by `maxPages`, so extra configured seeds are not fetched past the crawl limit.

## Tests

Red:

- `node --test test/scan-profile.test.mjs` — FAIL with `ERR_MODULE_NOT_FOUND` because `pagesForPreset` did not exist yet.

Green:

- `node --test test/scan-profile.test.mjs test/discover.test.mjs` — PASS, 9 tests.
- `node --test test/e2e/discover.mjs` — PASS, 10 tests before the seed-cap regression was added.
- `node --test test/scan-profile.test.mjs test/discover.test.mjs test/e2e/discover.mjs` — PASS, 19 tests after the seed-cap regression was added.
- `git diff --check` — PASS.

Coverage added for quick requested/configured pages, quick implicit entry-only mode, default legacy compatibility, deep requested/configured seeds, and multi-seed discovery with page/depth limits, excess-seed non-navigation, and origin/slug/logout protections.

## Commit

The Task 2 change set contains only:

- `src/cli.mjs`
- `src/scan-profile.mjs`
- `src/discover.mjs`
- `test/discover.test.mjs`
- `test/scan-profile.test.mjs`
- `test/e2e/discover.mjs`

## Concerns

None.
