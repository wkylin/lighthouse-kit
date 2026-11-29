# Runtime scenario diagnostics implementation plan

**Goal:** Measure business interactions and repeated component lifecycles independently of navigation scores.

**Architecture:** Scenario diagnostics run by default using a built-in keyboard focus probe; named `scenarios` can replace it with business callbacks. Each scenario gets isolated browser contexts for a Lighthouse timespan and an A/B/C heap experiment. Existing navigation, memory and profiling outputs remain compatible; scenario failures preserve navigation results.

**Tech stack:** Existing Node ESM, Lighthouse 13.5, Puppeteer/CDP, node:test. No new dependencies.

## Evidence and decisions

- [A Higher Lighthouse Score Doesn't Mean a Faster Interface](https://agustinbarrientos.com/writing/senior-eye/lighthouse-score-doesnt-mean-faster-interface): navigation TBT and scores cannot establish faster post-load clicks. Use Lighthouse timespan INP, record actual settings, and retain raw evidence. Lab INP is separate from CrUX's rolling 28-day field p75.
- [Finding a Memory Leak in a Removed Component](https://agustinbarrientos.com/writing/senior-eye/memory-leak-removed-component): compare three GC snapshots in the same document; follow identities allocated between A/B that survive C, along with continued per-constructor growth. Stable caches and compiled code are not proof of leaks. Inspect Retainers; cleanup must use the original listener or a new AbortController per lifecycle.
- `scenarios` defaults to `true`, running built-in `keyboard-focus` (Tab, Shift+Tab, A/B/C heaps). `false` or `[]` disables it; `[{ name, pages?, run, repeat?: 3, memory?: true, timeoutMs?: 60000 }]` replaces it with business callbacks. Names are unique safe directory segments. A callback performs one complete business cycle, awaits its effects, and receives `phase`, `iteration` and an abort signal. The report records whether the probe covers generic keyboard focus or actual business operations.
- Timespan runs `repeat` cycles with mobile device emulation and Lighthouse DevTools throttling. No INP observation remains null. Input/processing/presentation attribution comes from the same event Lighthouse selected.
- Memory uses a separate context, one warmup cycle, snapshot A, `repeat` cycles, B, `repeat` cycles, C. One HeapProfiler session preserves IDs; document replacement invalidates the experiment. All snapshots obey existing size/time limits.
- Growing constructor rows require A < B < C and at least one A/B allocation surviving C. These are retention candidates, never confirmed leaks or retained-size savings. Display bounded rows and IDs; raw files support Retainers inspection.

## Tasks

- [x] Validate config and publish scenario/context types. Test invalid callbacks, duplicate/traversal names, page filters, limits and defaults.
- [x] Add timespan and lifecycle collectors, bounded heap identity comparisons, abort/timeout cleanup and failure isolation. Test no-input, stable-cache, reclaimed-object and growth cases.
- [x] Persist per-run results, recover missing scenario fields on analyze, render all reports and compare only compatible scenarios. Test failure/unknown states, HTML escaping and incompatible settings.
- [x] Document default-enabled diagnostics, overrides and interpretation in both READMEs and the user guide; add a local browser regression fixture for slow clicks, correct cleanup, leaked listeners and one-item caching.
- [x] Run the unit suite and affected real-browser E2E tests. Record measured evidence and limits; review the final diff.

## Review focus

- A callback hangs or aborts: close its context and preserve successful navigation and other diagnostics.
- Page reloads: reject cross-document heap identity comparisons.
- No trusted input occurs: INP is unknown, never zero or a passing claim.
- An intentional cache plateaus: do not flag continued growth based on survival alone.
- Scenario definitions/settings differ: warn and withhold misleading numeric comparisons.

## Verification recorded on 2026-11-29

Environment: Node 24.19.0, Lighthouse 13.5.0, local HeadlessChrome 158.0.0.0. Interaction settings: mobile viewport 412 × 823, DevTools throttling, CPU multiplier 4. The lifecycle fixture uses two cycles per memory round after one warmup cycle.

| Local fixture | Lab INP | Detached nodes A → B → C | Component growth candidate |
|---|---|---|---|
| Leaked window listener and a 180 ms click handler | 193.955 ms | 1 → 3 → 5 | Yes; two A/B objects survive C, with V8EventListener in the retaining path |
| Correct listener cleanup | 16.598 ms | 0 → 0 → 0 | No |
| Intentional one-item preview cache | 17.418 ms | 1 → 1 → 1 | No |

- `npm test`: 256/256 pass. Original baseline: 240/240 pass with local loopback access and a temporary npm cache.
- `node --test --test-concurrency=1 test/e2e/scan.mjs test/e2e/profiling.mjs test/e2e/memory.mjs`: 9/9 pass, including repeat storage, abort, timeout warnings, default snapshots and trace cache cleanup.
- `node --test test/e2e/scenarios.mjs`: 1/1 pass; verifies the table above, raw files, restored analysis and all reports, missing INP, document replacement and callback failure.
- Report opened in an isolated browser session; verified its timespan link and desktop rendering. At a 390 px viewport, document width is 390 px and the scenario section is 326 px wide.
- `git diff --check`: pass. No dependencies added.

The first fixture run exposed inspector retention from undisposed ElementHandles. Disposing the handles removed that interference; the final regression asserts clean and cached lifecycles separately. INP attribution also covers subsequent events with the same interaction ID and frame, because Lighthouse can select pointerup before the slow click handler. Detached candidates rank ahead of growing browser buffers in bounded output. These local fixtures verify diagnostic behavior; business performance benefits require measurements with the target application's own scenarios.

## Default-enabled follow-up

The user requested default activation. Omitted configuration and `scenarios: true` now run the built-in keyboard focus probe with A/B/C heaps; each custom scenario also defaults to `memory: true`. Explicit `scenarios: false`, `[]` and custom `memory: false` remain supported. Generic probe results carry `scope: 'keyboard-focus'`; the reports and AI instructions state that business clicks and component open/close operations require corresponding business callbacks.

- Full unit suite: 258/258 pass, including URL-only config loading, generated templates, defaults and explicit opt-outs.
- Scenario browser suite: 2/2 pass, including custom scenarios with omitted `memory` and a scan with entirely omitted `scenarios`. The default fixture observed 20 trusted Tab keydowns, 0 button activations, lab INP 99.955 ms and all A/B/C heaps.
- Existing profiling and trace-cache browser suites: 2/2 pass, verifying the default navigation diagnostics and default scenarios together, and repeated navigation with scenarios explicitly disabled.
- `git diff --check`: pass.
