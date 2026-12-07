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

## Fix Round 1

### Reviewer findings

1. **No-preset behavior changes with multiple configured pages.** `pagesForPreset` sends every configured page as a discovery seed when crawling is enabled (`src/scan-profile.mjs:13–14`), and the CLI passes those seeds to discovery (`src/cli.mjs:163–164`). Previously, legacy discovery started only from `config.pages[0]` (shown in the diff’s prior implementation). This violates the constraint to preserve behavior without a preset. The compatibility test covers only one configured page (`test/scan-profile.test.mjs:24–29).
2. **Secondary seeds can navigate off-origin before the guard is installed.** Discovery checks a seed’s final origin only after `navigate` completes (`src/discover.mjs:152–170`); request interception is installed afterward (`src/discover.mjs:184–190`). A cross-origin redirect is therefore visited before being rejected, contrary to the same-origin constraint.

### Changes

- Restored no-preset legacy behavior: when crawling is enabled and pages are implicit, selection now uses only the first configured page as its discovery seed. Deep mode still seeds discovery from every requested or configured page.
- Installed origin-aware request interception before seed navigation. The initial entry is allowed to complete and establish the final scan origin; requests for off-origin main-frame navigations after that are aborted before reaching their destination.
- Secondary seed navigation failures (including blocked cross-origin redirects) are recorded as discovery errors, and later seeds continue where safe. Existing page/depth limits and the seed navigation cap remain in place.
- Added a multi-configured-page default-selector compatibility assertion and an end-to-end redirect fixture that verifies the outside origin receives no request and discovery continues to the next seed.

### Verification

Regression check before the selector fix:

```text
node --test test/scan-profile.test.mjs
✖ default preset preserves current discovery behavior
Expected: pages/seeds ['/a']; actual: pages/seeds ['/a', '/b']
```

Required verification command:

```text
node --test test/scan-profile.test.mjs test/discover.test.mjs test/e2e/discover.mjs
```

Output:

```text
ℹ tests 20
ℹ suites 0
ℹ pass 20
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 121811.792292
```
