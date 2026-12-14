# lighthouse-kit (lhkit)

[简体中文](README.md) | **English**

| [Installation](#installation) | [Configuration](#configuration) | [Options](#options) | [Rules](#rules) |
| :---: | :---: | :---: | :---: |

Scan a URL directly, or configure your project to **build → start a server → scan pages with Lighthouse → analyze findings with rules and optional AI → generate reports**. Works with React, Vue, and other frontend projects that can be built or reached at a URL.

- Scan performance, accessibility, best practices, SEO, and Agentic Browsing. Get an HTML overview, original Lighthouse reports, and developer and lead reports in Markdown / HTML.
- Use a manifest and source maps to link resources to source files, merge findings across pages, and prioritize work.
- Generate an offline website wiki and relationship graph from source routes and accessible pages with `wiki`.
- Connect Claude, OpenAI, DeepSeek, or a compatible API, or use a skill to reuse your current Codex or Claude Code session.

See the [user guide (Chinese)](docs/user-guide.md) for detailed steps and troubleshooting, [types/index.d.ts](types/index.d.ts) for configuration types, and [docs/design.md](docs/design.md) for the implementation design.

See the [Performance metrics guide (Chinese)](docs/user-guide.md#71-performance-指标速查) for metric definitions, DevTools analysis steps, and optimization guidance.

## Installation

Requires **Node.js ≥ 22.19, macOS or Linux, and Chrome / Chromium**. The browser is detected automatically; override it with the `CHROME_PATH` environment variable or the `chromePath` setting.

### CLI: run your first scan

For a reachable website, scan directly without initializing a configuration or adding a project dependency:

```bash
npx lighthouse-kit scan --url https://example.com
npx lighthouse-kit scan --url https://example.com --max-pages 100 --max-depth 5
# Scan only the specified page
npx lighthouse-kit scan '/about?lang=en#intro' --url https://example.com --runs 3
```

Without an explicit page list, the CLI discovers pages from the complete entry URL, sitemaps, and rendered internal links, up to 50 pages and link depth 3 by default. Each page gets one Lighthouse scan and rule analysis (mobile by default; use `--form-factor desktop` for desktop mode). Reports go into `.lhkit/` in the current directory; the CLI prints the interactive diagnostics, HTML overview, and document paths and creates no configuration file. Use `--runs 3` to take the median of repeated scans per page. `run --url` also works and opens interactive diagnostics afterward.

For project builds, multiple configured pages, login hooks, source maps, or AI settings, install and configure in the application project using its existing package manager:

```bash
npm install -D lighthouse-kit
# For pnpm: pnpm add -D lighthouse-kit
# For Yarn: yarn add -D lighthouse-kit

npx lhkit init
# Edit lhkit.config.mjs: set the build command, server, and pages below
npx lhkit run
```

At a pnpm workspace **root**, use `pnpm add -Dw lighthouse-kit`. For a workspace package, enter its directory or use `--filter`. Run subsequent commands with `pnpm exec lhkit run` or `yarn lhkit run` as appropriate. Resolve existing npm overrides conflicts in the application's dependency declarations before installing.

To run without a project dependency, use `npx lighthouse-kit init` and `npx lighthouse-kit run`. You can also add `"perf": "lhkit run"` and `"perf:scan": "lhkit scan"` to your package scripts.

### Website wiki and route graph

Generate a wiki without running Lighthouse scoring:

```bash
npx lhkit wiki                                # analyze the current source tree
npx lhkit wiki --source ./apps/web            # analyze a local project
npx lhkit wiki --url https://example.com      # crawl accessible same-origin pages
npx lhkit wiki --source ./apps/web --url https://example.com
npx lhkit wiki --source ./apps/web --output ./local-reports
```

Each run creates a new directory under `.lhkit/wiki/` (or the chosen output parent), containing offline `wiki.html`, `wiki.md`, and `wiki.json`. Website mode needs Chrome / Chromium and supports `--config`, `--max-pages`, and `--max-depth`. Source-only mode does not run project code or require a browser. Both modes label evidence and coverage limitations; matching paths are hints, not proof of the same runtime page.

Source analysis covers a conservative static subset and reports dynamic or unrecognized routes. Website discovery uses same-origin links and sitemaps, reads page labels without submitting forms, and cannot guarantee unlinked, authenticated, parameterized, or interaction-only routes. A configured `beforePage` hook still runs; use it only on sites you are authorized to scan. Reports omit cookies, entered values, and full page bodies, but page titles, control labels, and safe paths can still contain site information; handle output appropriately.

### Skill: analyze with your current assistant

Install the CLI and skill separately. After installing the CLI in the target project, copy the skill to the directory used by your assistant:

```bash
# Codex: project skill
mkdir -p .agents/skills
cp -R node_modules/lighthouse-kit/skills/lighthouse-kit .agents/skills/

# Claude Code: project skill
mkdir -p .claude/skills
cp -R node_modules/lighthouse-kit/skills/lighthouse-kit .claude/skills/
```

Then invoke it **in the assistant chat**:

- Codex: `Use $lighthouse-kit to analyze this project`.
- Claude Code: `/lighthouse-kit`, with the target project and pages.
- A host using DeepSeek or another model: load the same [SKILL.md](skills/lighthouse-kit/SKILL.md). The host needs Agent Skills support, file access, and command execution. With a chat-only interface, use the manual export / import workflow below.

Personal skill directories are `~/.agents/skills/` and `~/.claude/skills/`, respectively. Session mode can keep `ai.enabled: false` and needs no separate API key for the CLI.

<details>
<summary>Local development links and npm publishing (maintainers)</summary>

Run `npm link` in the tool repository, then `npm link lighthouse-kit` in the application project. With pnpm, use `pnpm add -D link:/path/to/lighthouse-kit` in the application. To unlink, run `npm unlink lighthouse-kit` in the application and `npm unlink -g lighthouse-kit` for the global link. With pnpm, use `pnpm remove lighthouse-kit`, then install the desired version.

Inspect the package before publishing:

```bash
npm pack --dry-run
npm login
npm version patch
npm publish
git push --follow-tags
```

`npm publish` runs unit tests through `prepublishOnly`. The npm package includes the CLI, source, types, skill, READMEs, and license. After installing the npm package, place the skill in the assistant's discovery directory.

</details>

## Configuration

The CLI checks only the current directory for `lhkit.config.mjs`, then `lhkit.config.js`. Choose a server mode first, then add source mapping and AI as needed.

`run` and `scan` accept both configuration files and `--url`. If a configuration exists, project settings are loaded and CLI values for the URL, runs, and page selection take precedence. If no configuration exists, `--url` enables scanning with defaults. Errors in an existing configuration are still reported.

Without a configuration or when configured `pages` is omitted, the complete URL is the discovery entry. Explicit page arguments, such as `scan / /about --url https://example.com`, scan only those paths from its origin. With explicit configured `pages`, `--url` remains the base address for those pages, including deployment prefixes such as `/app/`.

### Automatic page discovery

Omitting `pages` enables discovery. CLI page arguments take precedence over configured pages; either explicit list skips discovery. To scan only the homepage, use `scan / --url https://example.com` or configure `pages: ['/']`.

```js
export default {
  serve: { url: 'https://example.com' },
  // Omit pages to discover automatically
  crawl: { maxPages: 50, maxDepth: 3, timeoutMs: 15000 },
}
```

Discovery combines sitemaps and sitemap indexes with rendered links. It preserves `#/…` and `#!/…` routes and meaningful queries, deduplicates ordinary anchors and trailing-slash aliases, and filters static assets, downloads, and logout links. The final entry origin after redirects defines the site scope; subsequent discovery stays on that origin. `beforePage` also runs during discovery.

Override limits with `--max-pages` and `--max-depth`. Hitting a limit or encountering discovery errors prints a warning and marks the round partial, preserving earlier complete results. Private routes without sitemap entries or links, and pages accessible only through buttons or forms, require an explicit page list.

Link depth limits link traversal; sitemap pages act as direct entries and still count toward the page limit. Each discovery reads at most 10 sitemap documents, 2 MiB per document, and 2000 links per page. Reaching these bounds also records the specific reason.

### Build and scan a local project

This example is for **Vite**, with a `build` script that runs `vite build`. For other build tools, use their build and source map options.

```js
/** @type {import('lighthouse-kit').UserConfig} */
export default {
  build: { command: 'npm run build -- --sourcemap hidden --manifest' },
  serve: { static: 'dist', port: 4173 },
  pages: ['/', '/about'],
  sourceMap: { manifest: 'dist/.vite/manifest.json', maps: 'dist' },
  docs: { audiences: ['dev', 'lead'] },
  ai: { enabled: false },
}
```

The `@type` annotation provides editor hints when the dependency is installed in the project. You can also use the exported `defineConfig({...})` helper. Source maps and the manifest should come from **the same build being scanned**.

| Server mode | Example `serve` value | Use case |
| --- | --- | --- |
| Built-in static server | `{ static: 'dist', port: 4173 }` | Built SPAs and other static projects |
| Project server command | `{ command: 'npm run preview', url: 'http://localhost:4173' }` | Custom preview servers or SSR |
| Existing URL | `{ url: 'https://staging.example.com' }` | Running local services or staging sites; skips building and starting a server |

When starting a server, the tool attempts to terminate the process occupying its port. Choose a free port. To reuse a running service, use URL mode. The built-in static server and HTTPS front proxy bind only to `127.0.0.1`.

For deployments under a subpath, include the actual prefix in `serve.url`, such as `http://localhost:4173/app/`, and verify that the server serves assets at that prefix. The built-in static server does not automatically mount build assets under arbitrary prefixes.

### Select a project directory with `--config`

```bash
npx lhkit init --config ./apps/web
npx lhkit run --config ./apps/web
npx lhkit scan /about --config /path/to/your-project
```

All commands accept `--config`. Its value is an **existing directory, not a configuration file path**. Relative directories resolve from the current working directory. The selected directory becomes the project root for configuration discovery, build and server commands, relative configuration paths, and the default `.lhkit/` output.

### Analyze through a model API

Add or replace the `ai` field in your configuration. Here is a complete standalone example:

```js
export default {
  serve: { static: 'dist' },
  pages: ['/'],
  sourceMap: { manifest: 'dist/.vite/manifest.json', maps: 'dist' },
  ai: {
    enabled: true,
    provider: 'deepseek',
    sourceRoot: 'src',
    exclude: ['**/private/**'],
    language: 'en',
    instructions: 'Preserve existing behavior and prioritize findings affecting initial load.',
  },
}
```

```bash
export DEEPSEEK_API_KEY='your-key'
npx lhkit scan --ai-dry-run   # Inspect the evidence and snippets without an API request
npx lhkit scan                # Scan an existing build and call the API
# To analyze an existing round: npx lhkit analyze <round>
```

Keys are read from the process environment; the tool does not load `.env` automatically. This example requires an existing `dist`. To build first, add `build` to the configuration and use `run`.

| `ai.provider` | Default model | Default key environment variable | Default API base URL |
| --- | --- | --- | --- |
| `anthropic` (default) | `claude-opus-5-5` | `ANTHROPIC_API_KEY` | Anthropic SDK default; override with `ANTHROPIC_BASE_URL` |
| `openai` | `gpt-4.1-mini` | `OPENAI_API_KEY` | `https://api.openai.com/v1` |
| `deepseek` | `deepseek-flash` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com` |
| `openai-compatible` | `model` required | `OPENAI_API_KEY` | `baseURL` required |

These are the tool's built-in defaults; customize them with `model`. OpenAI, DeepSeek, and compatible services use Chat Completions. Use the skill for a Codex session.

<details>
<summary>Gateway and local compatible service example</summary>

```js
export default {
  serve: { static: 'dist' },
  pages: ['/'],
  sourceMap: { manifest: 'dist/.vite/manifest.json', maps: 'dist' },
  ai: {
    enabled: true,
    provider: 'openai-compatible',
    baseURL: 'https://gateway.example.com/v1',
    model: 'your-model',
    apiKeyEnv: 'LHKIT_API_KEY',
    responseFormat: 'json',
    language: 'en',
  },
}
```

Set `LHKIT_API_KEY`, then scan. Even an unauthenticated local endpoint requires a nonempty placeholder key. `baseURL` preserves path prefixes such as `/v1` and must not contain credentials, query parameters, or fragments. An explicit Anthropic `baseURL` takes precedence over the environment variable. If a gateway rejects format parameters, set `responseFormat: 'text'`; the reply must still be JSON matching the schema.

</details>

## Options

### Commands and flags

Replace `npx lhkit` with `pnpm exec lhkit` or `yarn lhkit` as appropriate.

| Command | Purpose |
| --- | --- |
| `npx lhkit init` | Generate a configuration template |
| `npx lhkit run [pages…]` | Build, serve, scan, analyze, generate reports, and open interactive diagnostics |
| `npx lhkit build` | Build only |
| `npx lhkit scan [pages…]` | Skip building; serve, scan, analyze, and generate reports |
| `npx lhkit analyze [round]` | Reanalyze a round and regenerate reports; may call an enabled model API |
| `npx lhkit preview [round]` | Open interactive diagnostics; older rounds fall back to the overview |
| `npx lhkit tui [round]` | Browse pages and Playbook in an interactive terminal; use arrows or `j`/`k` to move, `Tab` to switch sections, `Enter`/`o` to open a report, and `q` to quit |
| `npx lhkit compare <A> <B>` | Generate a comparison of two rounds |
| `npx lhkit ai-export [round]` | Export session analysis tasks without calling an API |
| `npx lhkit ai-import <reply-file> [round]` | Validate and import session advice without rescanning or calling an API |

| Flag | Supported commands | Meaning |
| --- | --- | --- |
| `--config DIR` | All commands | Project directory containing the configuration |
| `--runs N` | `run`, `scan` | Scans per page, selecting the median; positive integer |
| `--name NAME` | `run`, `scan` | Name a round to preserve it from automatic cleanup; choose an unused name |
| `--url URL` | `run`, `scan` | Override the target; use defaults without a configuration; skip building and server startup |
| `--max-pages N` / `--max-depth N` | `run`, `scan` | Discovery page limit / link depth, default `50` / `3` |
| `--preset quick|deep` | `run`, `scan` | Choose page coverage; omitting it preserves existing behavior |
| `--form-factor mobile|desktop` | `run`, `scan` | Override this run's device mode; defaults to config, then mobile |
| `--ai-dry-run` | `run`, `scan`, `analyze` | Preview enabled API analysis tasks without requests or AI cache writes |
| `--force` | `init` | Overwrite existing configuration |
| `--help` / `--version` | Top-level invocation | `npx lhkit --help` / `npx lhkit --version` |

`tui` requires an interactive terminal. In scripts or CI, use `preview` to open the browser report.

Page arguments must start with `/`. They replace the configured page selection and mark the round as partial. `quick` scans the CLI pages, configured pages, or only the entry page when pages are implicit; `deep` discovers from CLI or configured seeds within `crawl.maxPages` and `crawl.maxDepth`. Omitting a preset preserves existing page selection. Each run scans one device mode; device and scan profile are recorded in round metadata, and comparisons warn when either differs. Round names must start with a letter or digit and contain only letters, digits, `.`, `_`, or `-`. Unsupported flags cause a configuration error.

### Common configuration options

| Setting | Default | Purpose |
| --- | --- | --- |
| `build.command` / `build.env` | No build / `{}` | Build command and extra environment variables; ignored in URL mode |
| `pages` | Automatic discovery | An explicit nonempty list scans only those pages; output-directory collisions are rejected |
| `crawl.maxPages` / `crawl.maxDepth` / `crawl.timeoutMs` | `50` / `3` / `15000` | Discovery page limit, link depth, and per-navigation or sitemap timeout in milliseconds |
| `serve.port` / `serve.proxy` | `4173` / `{}` | Static server port and API prefix proxy, including WebSocket support |
| `serve.readyPath` / `serve.timeoutMs` | `'/'` / `60000` | Server readiness path and timeout in milliseconds |
| `runs` / `visit` | `1` / `'first'` | Repeat scans and select the median; `'repeat'` warms the page first |
| `formFactor` | `'mobile'` | Lighthouse device mode: `'mobile'` or `'desktop'`; `--form-factor` overrides one run |
| `categories` | All five categories | `performance`, `accessibility`, `best-practices`, `seo`, `agentic-browsing` |
| `beforePage` | None | `async ({ page, url, warmup }) => {}` to prepare login or page state |
| `scenarios` | `true` | Default keyboard focus probe and A/B/C heaps; an array replaces it with business scenarios, `false` or `[]` disables it |
| `sourceMap.manifest` / `sourceMap.maps` | Unset | Manifest file and source map directory |
| `docs.audiences` | `['dev', 'lead']` | Developer and lead reports |
| `outDir` / `keep` | `'.lhkit'` / `'latest'` | Output directory and retention of unnamed full rounds; `keep` also accepts a positive integer |
| `chromePath` | Auto-detected | Chrome / Chromium executable path |
| `https.enabled` / `https.port` | `false` / `4443` | Local HTTP/2 front proxy with a self-signed certificate; ignored in URL mode |

### AI configuration options

`ai.enabled` defaults to `false`. Start with `provider`, `sourceRoot`, and `instructions`; most other defaults can stay as they are.

| `ai` field | Default | Purpose |
| --- | --- | --- |
| `provider` / `model` / `baseURL` / `apiKeyEnv` | See provider table | Model service, model, gateway, and key environment variable |
| `sourceRoot` | `src/` if present, otherwise project root | Limit the source files that can be provided |
| `exclude` | Built-in exclusions | Append globs; relative patterns use the project root, absolute patterns match absolute paths |
| `maxFindings` | `10` | Maximum source-linked findings to analyze |
| `instructions` / `language` | `''` / `'zh-CN'` | Business constraints and AI reply language; fixed report headings remain Chinese |
| `maxFileChars` / `maxFindingChars` | `8000` / `24000` | Source character budgets per file / finding; the former must not exceed the latter |
| `responseFormat` | `'auto'` | JSON schema for Anthropic/OpenAI, JSON for DeepSeek/compatible services; override with `'json-schema'`, `'json'`, or `'text'` |
| `concurrency` / `cache` | `2` / `true` | Concurrent API tasks (1–8); cache valid advice in `<outDir>/ai-cache/` |
| `timeoutMs` / `maxRetries` | `120000` / `1` | Complete request timeout in milliseconds; 0–3 retries for transient errors, none for authentication errors |
| `maxTokens` | `16000` | Reply token limit; reasoning models may include reasoning tokens |

`responseFormat: 'text'` omits format parameters but still validates JSON replies. Anthropic's `'json'` / `'text'` modes request JSON through the prompt. Cache keys include the provider, effective gateway, model, prompt, evidence, and source content; changing these inputs invalidates cached advice. Set `cache: false` to force new requests.

## Rules

### How findings are selected and prioritized

1. Extract findings from actual Lighthouse audits: include only `metricSavings`, `numeric`, or `binary` audits with a score below `0.9`. Performance audits in the `metrics` and `hidden` groups are excluded from optimization findings.
2. Merge findings by ID across pages. Lighthouse performance findings come first, sorted by their summed impact across pages, then by the representative page's estimated bytes saved, affected page count, and audit ID. Memory findings follow, sorted by affected page count, then ID. The remaining findings are also sorted by affected page count, then ID.
3. Impact is `0.25 × LCP + 0.30 × TBT + 0.10 × FCP + 0.25 × CLS × 1000`, using Lighthouse's estimated milliseconds saved for the first three values. **This is a prioritization heuristic, not a predicted score increase or measured optimization result.**
4. The built-in [rule library](src/analyze/rules.mjs) supplies categories and advice. Unmapped audits retain Lighthouse titles and descriptions. Manifest / source map associations provide leads; verify the actual execution path.

Use `categories` to select audit categories, and `ai.sourceRoot`, `exclude`, source budgets, and `instructions` to control analysis scope and business constraints. There is currently no custom `rules` configuration field; editing built-in rules requires changing the rule library.

### Memory collection and analysis

After each Lighthouse scan, Chrome DevTools Protocol collects used heap, heap changes, allocation samples, and detached DOM nodes. The heap timeline and allocation sampling each observe the page for 1 second by default. Raw data is saved to `pages/<page>/run-N/memory.json`; `median.memory` in the page's `summary.json` contains medians of valid values from successful runs, with the same aggregate available as the top-level `memory` field. Growth and allocation sample rates are calculated for each run's duration before taking the median.

These built-in thresholds are heuristics, not browser standards. Memory findings do not affect Lighthouse scores or estimated savings:

| Finding | Trigger |
|---|---|
| High heap usage | Used heap ≥100 MiB, or ≥80% of an available heap limit |
| Suspected detached DOM leak | ≥10 detached nodes, or ≥1 MiB of measurable detached memory |
| Rapid heap growth | At least 1 second observed, heap increase ≥10 MiB and growth ≥5 MiB/s |
| High allocation sample rate | At least 1 second sampled, with ≥100 samples/s |

Allocation sampling uses a 32 KiB interval by default. Its sample rate is a proxy for allocation activity, not an exact object allocation count. Detached nodes can come from legitimate caches; confirm a suspected leak through repeated interactions, heap snapshots after GC, and retaining paths. The legacy `growthRate` field records the observed heap increase in bytes; `growthRatePerSecond` is measured in bytes/s.

The round's `index.html` shows memory aggregates, evidence for each affected page, advice, and links to each run's raw data. `analysis.json` and both developer and lead Markdown/HTML reports include the same memory aggregates and findings. Failed, unsupported, or unmeasurable values stay null and appear as “–”; they are excluded from medians rather than treated as zero. If collection produces no valid data, reports explicitly say the result cannot be assessed. Older rounds without memory data remain analyzable. The valid run count means at least one memory value was available; individual fields may have fewer observations.

Run `npx lhkit analyze <round>` to regenerate the overview and configured reports. For successful runs whose summaries lack a `memory` field, the analyzer restores data from the corresponding `run-N/memory.json` before aggregation; an explicit `memory: null` still means collection failed. Rounds with no raw memory data require a new scan for memory analysis.

### Business interactions and repeated lifecycles

Scenario diagnostics are **enabled by default** for `scan` / `run`. Omitting `scenarios` or setting it to `true` runs the built-in `keyboard-focus` scenario: forward/backward Tab focus traversal, Lighthouse timespan lab INP, and three GC heap snapshots A/B/C. Set `scenarios: false` or `scenarios: []` to disable them.

The default probe covers keyboard focus interaction and its associated memory changes. Navigation scores and loading TBT do not establish faster clicks after loading. To measure particular buttons, form submissions, or component open/close lifecycles, replace the default with business callbacks:

```js
scenarios: [{
  name: 'file-preview',
  pages: ['/files'],
  repeat: 3,
  memory: true,
  timeoutMs: 60000,
  run: async ({ page, phase, iteration, signal }) => {
    await page.click('[data-action="open-preview"]')
    await (await page.waitForSelector('file-preview')).dispose()
    await page.keyboard.press('Escape')
    await page.waitForSelector('file-preview', { hidden: true })
  },
}],
```

Each applicable scenario runs per scan repetition. Its interaction and memory phases use separate storage contexts and call `beforePage` again for authentication. Complete one repeatable operation, await its effects, and return to the closed state for lifecycle checks. Dispose ElementHandles/JSHandles returned by `waitForSelector` and similar APIs: test handles can retain closed nodes themselves, as can objects logged or queried in DevTools Console. Business writes belong in an authorized test environment.

The interaction phase records Lighthouse **timespan** lab INP, timespan TBT and input/processing/presentation attribution from the same INP event, using mobile emulation and actual DevTools throttling. Raw settings and traces are saved. Use trusted input through `page.click` or `page.keyboard`; `element.click()` inside `evaluate` is synthetic. Missing INP stays null, never zero. These measurements differ from simulated navigation TBT and CrUX's rolling 28-day field p75.

With `memory: true` (the default for every scenario), a separate page performs one warmup cycle, takes GC snapshot A, performs `repeat` cycles for B, then another `repeat` for C. Set `memory: false` to disable that phase for a custom scenario. One HeapProfiler session preserves object IDs. Candidates require continued constructor growth A < B < C and objects allocated between A/B surviving C; groups containing detached nodes appear first. A stable cache is not flagged solely for surviving. Browser performance entries and engine caches can also grow: filter the raw snapshots for the component and check Retainers to establish the actual retaining cause. Shallow size is not retained size or recoverable memory.

`repeat` defaults to 3 (1–50). `phase` is `interaction`, `warmup`, or `memory`; `iteration` is 0 for warmup, 1 through `repeat` for interaction, and 1 through `2 × repeat` for memory. Enabling memory invokes the callback `1 + 3 × repeat` times in total. `timeoutMs` defaults to 60000 for each entire phase, including navigation and collection; aborts close its context and trigger `signal`. Existing heap byte/time limits apply to each snapshot. Scenario memory is independent of navigation `profiling.heapSnapshot`. Diagnostic failure preserves successful navigation and other diagnostics.

At most 20 scenarios are allowed. Names are unique ignoring case, start with a letter or digit, contain only letters, digits, `_`, `-`, and have at most 80 characters. Omit `pages` to target all scanned pages. Document replacement/reload invalidates the experiment. Storage from navigation warmup is not inherited; scenario results have no first/repeat-visit mode.

Results live in `run-N/scenarios.json` and `run-N/scenarios/<name>/`: `interaction/` contains `lighthouse.json`, `lighthouse.html`, `performance.trace.json`; `memory/` contains `A.heapsnapshot`, `B.heapsnapshot`, `C.heapsnapshot`. All reports show scenario evidence. `analyze` restores missing inline fields without overriding explicit nulls. `compare` separately compares lab INP and timespan TBT, withholding deltas when callback fingerprints, repeats or throttling differ. Fingerprints cannot detect changed closure data or external helpers: keep these and the environment consistent. Object IDs are never compared across scan runs or rounds.

Background: [navigation scores versus interaction response](https://agustinbarrientos.com/writing/senior-eye/lighthouse-score-doesnt-mean-faster-interface) and [three heap snapshots with Retainers](https://agustinbarrientos.com/writing/senior-eye/memory-leak-removed-component).

### Performance traces and full heap snapshots

Navigation traces are saved and summarized by default (`profiling.performance: true`), with CPU function sampling enabled (`cpuSampling: true`). Reports include main thread time, long tasks, GC, layout/paint activity, and function hotspots. With CPU sampling disabled, available `FunctionCall` events can provide only limited hotspots. Sampling adds overhead; keep the configuration consistent when comparing changes. The observed blocking total differs from Lighthouse's simulated TBT and real interaction INP. The trace covers page loading, not arbitrary application interactions.

Full heap snapshots are also enabled by default. Omitting `profiling` uses all the diagnostic defaults below. To override them, add this field to your existing configuration, preserving `build`, `serve`, `pages`, and other settings:

```js
profiling: {
  performance: true,
  cpuSampling: true,
  heapSnapshot: true,
  maxSnapshotBytes: 128 * 1024 * 1024,
  timeoutMs: 60000,
},
```

Each full snapshot is captured after Lighthouse, the existing memory sampling, and GC. The default size limit is 128 MiB, configurable up to 256 MiB; the default collection timeout is 60 seconds. Explicit `false` values in existing configurations still disable the corresponding diagnostic; set `heapSnapshot: false` to disable only full snapshots. Exceeding a limit, timing out, or encountering an unsupported capability produces a collection message without discarding a successful Lighthouse report.

With successful default collection, each run directory contains `performance.trace.json`, `performance.json`, `memory.heapsnapshot`, and `heap-summary.json`. The overview and developer report link the raw files and show function/object details; the lead report summarizes the results. `median.profiling` in `summary.json` and the corresponding data in `analysis.json` contain scalar medians from successful runs. Hotspots and retaining paths come from the actual run identified in the report, not a synthesized median call chain. Displayed line/column positions are one-based locations in generated files; source map associations are source-file leads.

Heap `self_size` is shallow size, not retained size or estimated reclaimable memory. Paths conservatively skip weak and conditional WeakMap references. A missing path does not prove an object is unretained, and a single snapshot cannot prove a leak. Raw artifacts may contain page runtime data and remain in the results directory.

Reanalyze a round with existing raw artifacts to restore missing statistics; a round without raw artifacts requires a new scan. See the [trace and heap snapshot workflow (Chinese)](docs/user-guide.md#73-采集时间线与完整堆快照) for configuration, commands, and DevTools import steps.

### How AI advice is validated

- Tasks cover prioritized findings that link to allowed source files. Each reply needs a cause, fix, confidence, source evidence, and verification steps. Evidence files and exact quotes must match the snippets provided for that task.
- Advice without quotes is allowed only at low confidence and must explain the evidence gap. Confidence describes evidence sufficiency. Valid quotes still require runtime checks to confirm the cause and benefit.
- Missing keys, failed requests, or invalid replies leave rule advice available. Reanalysis may retain historical advice when no new advice is obtained, marked as not revalidated this time.
- Environment files (`.env*`), credentials, private keys and certificates, `node_modules`, lockfiles, build outputs, and result directories are always excluded. Symlink targets undergo scope and exclusion checks too. `ai.exclude` adds exclusions.

Confirm that the page renders and its scripts and APIs work before interpreting scores. Broken asset paths or blank pages can still produce high scores. Resolve report warnings about load timeouts, console errors, and missing source mappings. Rerun with the same pages, visit mode, and device to verify improvements and functional regressions.

### Import session advice into reports

For an existing round, start with `ai-export`. If a new scan is needed, choose an unused round name:

```bash
LHKIT_NO_OPEN=1 npx lhkit run --name review-001 --ai-dry-run --config ./apps/web
npx lhkit ai-export review-001 --config ./apps/web
# Have the assistant read the reported ai/request.json and write reply.json per SKILL.md
npx lhkit ai-import ./reply.json review-001 --config ./apps/web
```

`ai-export` does not require `ai.enabled`. Replies must preserve the exported `requestId` and `roundId`, and identify the actual model or session label. Reexport after source or analysis task inputs change. If there are no tasks, check source maps, source scope, and exclusions before drawing code-level conclusions.

`ai-import` accepts partial task replies. After validating the entire reply, it updates analysis and reports in the same round without a new scan or history entry. Repeated imports do not double-count source records. Imports for a round are serialized, and failed output replacement attempts a rollback. Reply file paths resolve from the command's working directory, independently of `--config`.

### Reports, comparisons, and exit codes

Output defaults to `.lhkit/`; add it to `.gitignore`:

```text
.lhkit/
├── runs/<round>/
│   ├── index.html                  # Overview
│   ├── pages/<page>/run-N/lighthouse.* # Original JSON / HTML for each scan
│   ├── pages/<page>/run-N/memory.json # Raw memory collection for each scan
│   ├── pages/<page>/run-N/performance.trace.json # Raw navigation trace
│   ├── pages/<page>/run-N/performance.json # Trace statistics and function hotspots
│   ├── pages/<page>/run-N/memory.heapsnapshot # Full heap snapshot (generated on successful default collection)
│   ├── pages/<page>/run-N/heap-summary.json # Object and retaining-path statistics
│   ├── pages/<page>/summary.json    # Score, metric and memory medians, plus runs
│   ├── analysis.json               # Merged findings and AI advice
│   ├── docs/{dev,lead}.{md,html}    # Developer / lead reports
│   ├── ai/request.json             # Created by ai-export
│   └── logs/                       # Build, server, and scan logs
├── history/                        # Round summaries
└── ai-cache/                       # API advice cache, created as needed
```

Automatic retention applies to unnamed full rounds after every page in a new round succeeds. Named, partial, and aborted rounds are preserved. Restarting an aborted named round with the same name removes its previous directory; completed named rounds cannot be overwritten.

```bash
npx lhkit run --name before --runs 3
# Optimize application code, keeping pages, server, and configuration consistent
npx lhkit run --name after --runs 3
npx lhkit compare before after
```

Comparisons warn when the target address, Lighthouse major version, visit mode, device, or run count differs, or when a round is partial or unfinished. Set `LHKIT_NO_OPEN=1` to suppress browser opening in CI.

| Exit code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Runtime failure, all pages failed, or interruption |
| `2` | Configuration, argument, or import validation error |
| `3` | Port could not be released or server was not ready |
| `4` | Some pages failed; reports for successful pages are still generated |

[Back to installation](#installation) · [Configuration](#configuration) · [Options](#options) · [简体中文](README.md)
