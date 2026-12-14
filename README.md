# lighthouse-kit（lhkit）

**简体中文** | [English](README.en.md)

| [安装](#安装) | [配置](#配置) | [Options](#options) | [规则](#规则) |
| :---: | :---: | :---: | :---: |

直接扫描网址，或按项目配置完成 **构建 → 启动服务 → 逐页 Lighthouse 扫描 → 规则与可选 AI 分析 → 生成报告**。适用于 React、Vue，以及其他能构建或提供访问地址的前端项目。

- 扫描性能、无障碍、最佳实践、SEO 和 Agentic Browsing，生成 HTML 总览、原始 Lighthouse 报告，以及开发版、负责人版 Markdown / HTML 文档。
- 通过 manifest 和 source map 将资源关联到源码，合并多页面问题并排序，方便确定优化顺序。
- 使用 `wiki` 生成源码路由、可访问页面和知识图谱，输出离线 Wiki、交互图和结构化数据。
- 可直接接入 Claude、OpenAI、DeepSeek 或兼容 API，也可通过 skill 复用 Codex、Claude Code 等助手的当前会话。

完整步骤与排错见 [中文操作手册](docs/user-guide.md)；配置类型见 [types/index.d.ts](types/index.d.ts)；实现设计见 [docs/design.md](docs/design.md)。

指标含义、DevTools 分析步骤与优化方向见 [Performance 指标速查](docs/user-guide.md#71-performance-指标速查)。

## 安装

需要 **Node.js ≥ 22.19、macOS 或 Linux，以及 Chrome / Chromium**。浏览器默认自动查找，也可用 `CHROME_PATH` 环境变量或 `chromePath` 配置指定。

### CLI：完成第一次扫描

已有可访问的网址时，可以直接扫描，无需初始化配置或安装到项目：

```bash
npx lighthouse-kit scan --url https://example.com
npx lighthouse-kit scan --url https://example.com --max-pages 100 --max-depth 5
# 只扫描指定页面
npx lighthouse-kit scan '/about?lang=zh#intro' --url https://example.com --runs 3
```

未指定页面时，从完整入口网址、sitemap 和浏览器渲染后的站内链接自动发现页面，默认最多 50 页、链接深度 3 层，再逐页执行一次 Lighthouse 扫描和规则分析（默认移动模式，可用 `--form-factor desktop` 切换桌面模式）。结果写入当前目录的 `.lhkit/`，终端会输出交互式诊断页、HTML 总览和文档路径，不会创建配置文件。`--runs 3` 可让每页多次扫描取中位数。也支持 `run --url`，会在完成后打开交互式诊断页。

需要构建项目、选择多个页面或自定义登录、源码映射及 AI 时，在业务项目中安装并配置，使用该项目原有的包管理器：

```bash
npm install -D lighthouse-kit
# pnpm 项目：pnpm add -D lighthouse-kit
# Yarn 项目：yarn add -D lighthouse-kit

npx lhkit init
# 编辑生成的 lhkit.config.mjs，按下一节设置构建命令、服务和页面
npx lhkit run
```

pnpm workspace **根目录**安装使用 `pnpm add -Dw lighthouse-kit`；子包安装可进入该子包或使用 `--filter`。后续命令可对应写为 `pnpm exec lhkit run` 或 `yarn lhkit run`。若已有 npm overrides 冲突，应先处理业务项目的依赖声明。

不安装到项目也可用 `npx lighthouse-kit init`、`npx lighthouse-kit run`。项目脚本可添加 `"perf": "lhkit run"` 和 `"perf:scan": "lhkit scan"`。

### 网站 Wiki 与路由知识图谱

无需运行 Lighthouse 评分，可独立为本地项目和已运行的网站生成 Wiki：

```bash
# 在项目目录运行：只分析源码，不执行目标项目代码
npx lhkit wiki
# 指定源码目录
npx lhkit wiki --source ./apps/web
# 从网址采集可访问页面、标题和站内链接（需要 Chrome / Chromium）
npx lhkit wiki --url https://example.com --max-pages 100 --max-depth 5
# 同时保留两种来源；同路径关系只是待确认线索
npx lhkit wiki --source ./apps/web --url https://example.com
# 指定报告父目录；每次在其下创建独立目录，不覆盖旧报告
npx lhkit wiki --source ./apps/web --output ./local-reports
```

输出包括可离线打开的 `wiki.html`、`wiki.md` 和 `wiki.json`；默认写入当前目录 `.lhkit/wiki/` 下的新目录。CLI 会打印本次实际路径，不需要配置文件或 AI 密钥。只有网址模式才需要浏览器；`--config`、`--max-pages`、`--max-depth` 仅在提供 `--url` 时使用，可沿用配置的浏览器路径、抓取限制和 `beforePage`。

源码分析是静态分析，不执行目标项目：动态生成或难以静态解析的路由会在覆盖信息中标记，不能假定所有框架均完全支持。网址模式只读取同源可访问页面及链接，不自动点击按钮或提交表单；未链接页面、受登录限制页面、动态参数和交互内部逻辑可能无法发现。若配置了用户自己的 `beforePage`，该回调仍按配置运行；只对有权限扫描的站点使用。输出不包含 Cookie、输入值或完整页面正文，但页面标题、控件标签和安全路径仍可能包含网站信息，请按目标站点的数据权限保管结果。

### Skill：使用当前助手分析

CLI 与 skill 分别安装。先在目标项目安装 CLI，再按使用的助手选择复制位置：

```bash
# Codex：项目级 skill
mkdir -p .agents/skills
cp -R node_modules/lighthouse-kit/skills/lighthouse-kit .agents/skills/

# Claude Code：项目级 skill
mkdir -p .claude/skills
cp -R node_modules/lighthouse-kit/skills/lighthouse-kit .claude/skills/
```

安装后在**助手对话中**使用：

- Codex：`用 $lighthouse-kit 分析这个项目`。
- Claude Code：`/lighthouse-kit`，并说明目标项目和页面。
- 以 DeepSeek 等模型为后端、支持 Agent Skills 且能读写文件和执行命令的宿主：加载同一份 [SKILL.md](skills/lighthouse-kit/SKILL.md)。只有聊天界面时，使用下方手动导出 / 导入流程。

个人级目录分别为 `~/.agents/skills/` 和 `~/.claude/skills/`。会话模式可保持 `ai.enabled: false`，无需给 CLI 另配 API Key。

<details>
<summary>本地开发链接与 npm 发布（维护者）</summary>

在工具仓库运行 `npm link`，再到业务项目运行 `npm link lighthouse-kit`；pnpm 可在业务项目使用 `pnpm add -D link:/path/to/lighthouse-kit`。取消 npm 链接使用 `npm unlink lighthouse-kit`，工具仓库的全局链接使用 `npm unlink -g lighthouse-kit`；pnpm 使用 `pnpm remove lighthouse-kit`，再安装所需版本。

发布前检查 npm 包内容：

```bash
npm pack --dry-run
npm login
npm version patch
npm publish
git push --follow-tags
```

`npm publish` 会通过 `prepublishOnly` 执行单元测试。npm 包包含 CLI、源码、类型、skill、README 和许可证；安装 npm 包后仍需将 skill 放入助手的发现目录。

</details>

## 配置

默认只在当前目录依次查找 `lhkit.config.mjs`、`lhkit.config.js`。先选择服务方式，再按需要添加源码映射与 AI。

`run`、`scan` 同时兼容配置文件和 `--url`：找到配置时读取项目设置，`--url` 覆盖目标地址，`--runs` 和命令行页面参数覆盖对应设置；找不到配置时，提供 `--url` 即可使用默认参数。已有配置的读取或校验错误仍会报告。

无配置或配置中未写 `pages` 时，URL 的路径、查询参数和 hash 作为完整入口保留，开启自动发现；显式传入页面参数（如 `scan / /about --url https://example.com`）则只扫描该 origin 下的指定路径。有配置且设置了 `pages` 时，`--url` 继续作为配置页面的基础地址，支持 `/app/` 等部署前缀。

### 自动发现页面

省略 `pages` 即启用自动发现；命令行页面列表优先于配置列表，两种显式列表都会跳过自动发现。只扫首页可用 `scan / --url https://example.com`，或配置 `pages: ['/']`。

```js
export default {
  serve: { url: 'https://example.com' },
  // 省略 pages，自动发现页面
  crawl: { maxPages: 50, maxDepth: 3, timeoutMs: 15000 },
}
```

发现过程读取 sitemap（含索引）及渲染后的链接，支持 `#/…`、`#!/…` 路由和有意义的查询参数；去重普通锚点和末尾斜杠别名，过滤静态资源、下载链接和退出登录链接。入口发生重定向时，以最终 origin 为站点范围，后续发现不跳转到站外。`beforePage` 在发现阶段也会执行。

可用 `--max-pages`、`--max-depth` 覆盖配置上限。达到限制或遇到发现错误时，终端会提示，本轮标记为部分扫描，保留之前的完整结果。未出现在 sitemap 或可见链接中的私有路由、必须通过按钮或表单进入的页面，需要显式补充页面列表。

链接深度限制沿链接的遍历，sitemap 页面作为直接入口，仍计入页数上限。单次发现最多读取 10 份 sitemap、每份 2 MiB，以及每页 2000 条链接；触及这些边界时也会记录具体原因。

### 本地构建项目

下面是 **Vite 项目**示例；`package.json` 中的 `build` 脚本应执行 `vite build`。其他构建工具请使用对应的构建和 source map 选项。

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

`@type` 提供编辑器类型提示，项目安装依赖后可解析类型；也可使用包导出的 `defineConfig({...})`。source map 和 manifest 应来自**本次扫描对应的构建**。

| 服务方式 | `serve` 配置示例 | 使用场景 |
| --- | --- | --- |
| 工具托管静态目录 | `{ static: 'dist', port: 4173 }` | 已构建的 SPA 等静态项目 |
| 启动项目自己的服务 | `{ command: 'npm run preview', url: 'http://localhost:4173' }` | 自定义预览服务或 SSR |
| 复用已运行的地址 | `{ url: 'https://staging.example.com' }` | 本地现有服务、测试站点；跳过构建与起服务 |

启动服务时若端口被占用，工具会尝试结束占用进程。请选择空闲端口；要复用已有服务，请使用 URL 模式。工具自带的静态服务和 HTTPS 前置代理仅监听 `127.0.0.1`。

子路径部署时，`serve.url` 应包含实际前缀，例如 `http://localhost:4173/app/`，并确认服务正确返回该前缀下的资源。内置静态服务不会自动为构建产物挂载任意资源前缀。

### 使用 `--config` 指定项目目录

```bash
npx lhkit init --config ./apps/web
npx lhkit run --config ./apps/web
npx lhkit scan /about --config /path/to/your-project
```

`--config` 在所有命令中均可用，参数是**已有的目录，不是配置文件路径**。相对目录按当前工作目录解析。该目录成为项目根目录：配置查找、构建和服务命令、配置中的相对路径以及默认 `.lhkit/` 输出均以此为基准。

### 通过模型 API 分析

在现有配置中加入或替换 `ai` 字段。以下是可独立使用的示例：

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
    instructions: '保持现有功能，优先分析影响首屏加载的问题。',
  },
}
```

```bash
export DEEPSEEK_API_KEY='你的 Key'
npx lhkit scan --ai-dry-run   # 先检查将发送的证据与片段，不请求 API
npx lhkit scan                # 扫描已有构建并调用 API
# 已有轮次只需补充分析：npx lhkit analyze <轮次>
```

Key 从进程环境读取，工具不自动加载 `.env`。上例使用已存在的 `dist`；需要先构建时，在配置中添加 `build` 并执行 `run`。

| `ai.provider` | 默认模型 | 默认 Key 环境变量 | 默认 API 根地址 |
| --- | --- | --- | --- |
| `anthropic`（默认） | `claude-opus-5-5` | `ANTHROPIC_API_KEY` | Anthropic SDK 默认地址，可用 `ANTHROPIC_BASE_URL` 覆盖 |
| `openai` | `gpt-4.1-mini` | `OPENAI_API_KEY` | `https://api.openai.com/v1` |
| `deepseek` | `deepseek-flash` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com` |
| `openai-compatible` | 必填 `model` | `OPENAI_API_KEY` | 必填 `baseURL` |

表中是工具内置默认值，可用 `model` 自定义。OpenAI、DeepSeek 及兼容服务使用 Chat Completions；Codex 通过 skill 使用当前会话。

<details>
<summary>企业网关与本地兼容服务示例</summary>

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
  },
}
```

设置 `LHKIT_API_KEY` 后执行扫描。无需鉴权的本地服务也需要一个非空占位 Key。`baseURL` 保留 `/v1` 等路径前缀，不能包含账户密码、查询参数或 fragment；Anthropic 的显式 `baseURL` 优先于环境变量。网关不支持格式参数时可设 `responseFormat: 'text'`，回答仍须是符合 schema 的 JSON。

</details>

## Options

### 命令与参数

以下示例均可将 `npx lhkit` 换为 `pnpm exec lhkit` 或 `yarn lhkit`。

| 命令 | 作用 |
| --- | --- |
| `npx lhkit init` | 生成配置模板 |
| `npx lhkit run [页面…]` | 构建、起服务、扫描、分析、生成文档并打开交互式诊断页 |
| `npx lhkit build` | 仅构建 |
| `npx lhkit scan [页面…]` | 跳过构建，起服务、扫描、分析并生成文档 |
| `npx lhkit analyze [轮次]` | 重新分析已有轮次并生成文档，可调用已启用的模型 API |
| `npx lhkit preview [轮次]` | 打开交互式诊断页；旧轮次回退到总览 |
| `npx lhkit tui [轮次]` | 在交互式终端浏览页面和 Playbook；方向键或 `j`/`k` 移动，`Tab` 切换区域，`Enter`/`o` 打开报告，`q` 退出 |
| `npx lhkit compare <A> <B>` | 生成两轮对比文档 |
| `npx lhkit ai-export [轮次]` | 导出会话分析任务，不调用 API |
| `npx lhkit ai-import <回答文件> [轮次]` | 校验并写回会话建议，不重扫、不调用 API |

| 参数 | 支持命令 | 说明 |
| --- | --- | --- |
| `--config DIR` | 所有命令 | 指定配置所在的项目目录 |
| `--runs N` | `run`、`scan` | 每页扫描次数，取中位数，正整数 |
| `--name NAME` | `run`、`scan` | 命名轮次，免于自动清理；使用未用过的名称 |
| `--url URL` | `run`、`scan` | 覆盖目标地址；无配置时使用默认参数；跳过构建和起服务 |
| `--max-pages N` / `--max-depth N` | `run`、`scan` | 自动发现最多页面数 / 链接深度，默认 `50` / `3` |
| `--preset quick|deep` | `run`、`scan` | 选择页面覆盖范围；未指定时保持原有行为 |
| `--form-factor mobile|desktop` | `run`、`scan` | 覆盖本轮设备模式；默认沿用配置，缺省为移动端 |
| `--ai-dry-run` | `run`、`scan`、`analyze` | 预览已启用的 API 分析任务，不请求 API、不写 AI 缓存 |
| `--force` | `init` | 覆盖已有配置 |
| `--help` / `--version` | 顶层调用 | `npx lhkit --help` / `npx lhkit --version` |

`tui` 需要交互式终端；脚本或 CI 环境请使用 `preview` 打开浏览器报告。

页面参数须以 `/` 开头，传入后替换配置中的页面选择，轮次标记为部分扫描。`quick` 扫描命令行页面、配置页面，或在页面隐式自动发现时只扫描入口页；`deep` 从命令行页面或配置页面开始自动发现，并遵守 `crawl.maxPages`、`crawl.maxDepth` 限制。未指定 preset 时保持既有页面选择行为。每轮只扫描一种设备；设备与扫描配置写入轮次元数据，设备或扫描配置不同时，对比会提示不可直接比较。轮次名称以字母或数字开头，只包含字母、数字、`.`、`_`、`-`。不支持的参数会报配置错误。

### 常用配置项

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `build.command` / `build.env` | 不构建 / `{}` | 项目构建命令及附加环境变量，URL 模式忽略 |
| `pages` | 自动发现 | 显式设置非空数组时只扫列表；重复结果目录会报错 |
| `crawl.maxPages` / `crawl.maxDepth` / `crawl.timeoutMs` | `50` / `3` / `15000` | 自动发现页数、链接深度与每次导航或 sitemap 请求超时（毫秒） |
| `serve.port` / `serve.proxy` | `4173` / `{}` | 静态模式端口和接口前缀代理，支持 WebSocket |
| `serve.readyPath` / `serve.timeoutMs` | `'/'` / `60000` | 服务就绪探测路径和超时（毫秒） |
| `runs` / `visit` | `1` / `'first'` | 多次取中位数；`'repeat'` 会先预热以测试回访 |
| `formFactor` | `'mobile'` | Lighthouse 设备模式：`'mobile'` 或 `'desktop'`；可用 `--form-factor` 覆盖单轮配置 |
| `categories` | 五类全扫 | `performance`、`accessibility`、`best-practices`、`seo`、`agentic-browsing` |
| `beforePage` | 无 | `async ({ page, url, warmup }) => {}`，准备登录态或页面状态 |
| `scenarios` | `true` | 默认键盘焦点探测与 A/B/C 堆快照；数组替换为自定义业务场景，`false` 或 `[]` 关闭 |
| `sourceMap.manifest` / `sourceMap.maps` | 未设置 | manifest 文件和 source map 目录 |
| `docs.audiences` | `['dev', 'lead']` | 开发版和负责人版文档 |
| `outDir` / `keep` | `'.lhkit'` / `'latest'` | 结果目录及未命名完整轮次保留策略；`keep` 也可为正整数 |
| `chromePath` | 自动查找 | Chrome / Chromium 可执行文件路径 |
| `https.enabled` / `https.port` | `false` / `4443` | 本地 HTTP/2 自签证书前置代理，URL 模式忽略 |

### AI 配置项

`ai.enabled` 默认 `false`。从 `provider`、`sourceRoot` 和 `instructions` 开始，其余通常无需修改。

| `ai` 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `provider` / `model` / `baseURL` / `apiKeyEnv` | 见服务商表 | 选择模型服务、模型、网关和 Key 环境变量 |
| `sourceRoot` | 有 `src/` 时用它，否则项目根目录 | 限定允许提供的源码范围 |
| `exclude` | 内置排除项 | 追加 glob；相对规则以项目根目录为基准，绝对规则匹配绝对路径 |
| `maxFindings` | `10` | 最多分析多少条有源码关联的问题 |
| `instructions` / `language` | `''` / `'zh-CN'` | 业务约束与 AI 回答语言；报告固定栏目仍为中文 |
| `maxFileChars` / `maxFindingChars` | `8000` / `24000` | 每文件 / 每问题的源码字符预算，前者不能大于后者 |
| `responseFormat` | `'auto'` | Anthropic/OpenAI 用 JSON schema，DeepSeek/兼容服务用 JSON；可指定 `'json-schema'`、`'json'`、`'text'` |
| `concurrency` / `cache` | `2` / `true` | API 并发数（1–8）；有效建议缓存于 `<outDir>/ai-cache/` |
| `timeoutMs` / `maxRetries` | `120000` / `1` | 单次完整请求超时（毫秒）；临时错误重试 0–3 次，鉴权错误不重试 |
| `maxTokens` | `16000` | 回答 token 上限，推理模型也可能计入推理 token |

`responseFormat: 'text'` 只是不传格式参数，仍校验 JSON 回答；Anthropic 的 `'json'` / `'text'` 通过提示要求 JSON。缓存按服务商、实际网关、模型、提示、证据和源码内容匹配，改变这些输入会失效；设 `cache: false` 可强制重新请求。

## 规则

### 问题如何筛选和排序

1. 从实际 Lighthouse 审计提取问题：只收集 `metricSavings`、`numeric`、`binary` 类型中分数小于 `0.9` 的项目；性能分类的 `metrics`、`hidden` 组不作为优化问题。
2. 按问题 ID 合并多页面问题。Lighthouse 性能问题排在前面，按各页面影响值之和降序；相同时依次比较代表页面的节省字节数、受影响页面数、审计 ID。内存发现随后按受影响页面数降序、ID 排序；其余问题也按受影响页面数降序、ID 排序。
3. 影响值使用 `0.25 × LCP + 0.30 × TBT + 0.10 × FCP + 0.25 × CLS × 1000`，前三项取 Lighthouse 估算可节省的毫秒数。**这是工具的排序依据，不是预计提分，也不是实测优化收益。**
4. 内置 [规则库](src/analyze/rules.mjs) 提供问题分类与改法；未覆盖的审计保留 Lighthouse 标题和说明。manifest / source map 提供源码关联线索，仍需核实实际调用路径。

可用 `categories` 调整扫描分类，用 `ai.sourceRoot`、`exclude`、字符预算和 `instructions` 控制分析范围与业务约束。目前没有用户自定义 `rules` 配置字段；修改内置规则需编辑规则库。

### 内存采集与分析

每次 Lighthouse 扫描后通过 Chrome DevTools Protocol 采集已用堆、堆变化、分配采样和脱离 DOM 节点。堆时间轴和分配采样默认各观察 1 秒。各运行的原始数据保存在 `pages/<页面>/run-N/memory.json`；页面 `summary.json` 的 `median.memory` 保存成功运行的有效数值中位数，顶层 `memory` 提供同一聚合结果。增长率和分配样本率先按各运行时长计算，再取中位数。

以下为工具内置的启发式阈值，不是浏览器标准，也不计入 Lighthouse 分数或估算收益：

| 发现 | 触发条件 |
|---|---|
| 高堆占用 | 已用堆 ≥100 MiB，或占可测堆上限的 ≥80% |
| 疑似脱离 DOM 泄漏 | 脱离节点 ≥10，或可测脱离内存 ≥1 MiB |
| 堆快速增长 | 观测至少 1 秒，堆增量 ≥10 MiB 且增长率 ≥5 MiB/s |
| 高分配样本率 | 采样至少 1 秒，分配样本率 ≥100 样本/s |

分配采样默认间隔为 32 KiB；样本率是分配活动的代理量，不是精确的对象分配次数。脱离节点可能来自正常缓存，报告只提示疑似泄漏，应通过重复业务交互、GC 后堆快照和引用链确认。`growthRate` 兼容字段记录观测期堆增量（bytes），`growthRatePerSecond` 才是 bytes/s。

打开轮次的 `index.html`，可直接查看内存概况、各页面的规则证据、处理建议和逐次原始数据链接；`analysis.json` 与开发版／负责人版 Markdown、HTML 报告同步包含内存聚合与发现。采集失败、不受支持或无法测量的字段保留为 null，报告显示“–”，不会按 0 参与聚合；全部采集失败会明确显示“无法判断”，没有内存数据的旧轮次仍可分析。内存概况的有效次数表示至少有一项内存数据可用，各字段实际可用次数可能不同。

对已有轮次运行 `npx lhkit analyze <轮次>` 会重新生成总览和两版报告。成功运行的摘要缺少 `memory` 字段时，分析器会读取对应的 `run-N/memory.json` 恢复并聚合；显式 `memory: null` 仍表示采集失败。完全没有原始内存数据的轮次需重新扫描才能获得内存分析。

### 业务交互与重复生命周期

普通 `scan` / `run` **默认启用场景诊断**，不填写 `scenarios` 或设置 `scenarios: true` 都会执行内置 `keyboard-focus`：自动进行 Tab／Shift+Tab 焦点往返，采集 Lighthouse timespan 实验室 INP 和 A/B/C 三份 GC 后堆快照。设置 `scenarios: false` 或 `scenarios: []` 可关闭。

默认探测覆盖键盘焦点交互及其前后的内存变化。Lighthouse 导航分数和 TBT 衡量页面加载；具体按钮点击、表单提交、组件打开／关闭需要用数组替换默认场景，定义实际业务操作：

```js
scenarios: [{
  name: 'file-preview',
  pages: ['/files'],             // 省略则适用于所有扫描页面
  repeat: 3,                     // 每个测量窗口的完整操作次数，1–50
  memory: true,                  // 默认 true，false 关闭本场景的 A/B/C 堆快照
  timeoutMs: 60000,              // 交互、内存阶段各自的总超时
  run: async ({ page, phase, iteration, signal }) => {
    await page.click('[data-action="open-preview"]')
    await (await page.waitForSelector('file-preview')).dispose()
    await page.keyboard.press('Escape')
    await page.waitForSelector('file-preview', { hidden: true })
  },
}],
```

每次扫描运行的每个适用场景都使用独立浏览器存储上下文，并重新调用 `beforePage` 准备登录态。回调应完成一次可重复的业务操作并等待更新，内存场景还应恢复组件关闭后的状态；只在授权的测试环境执行具有业务写入效果的操作。释放 `waitForSelector` 等返回的 ElementHandle／JSHandle，避免测试句柄自身保留节点；调试时 `console.log` 或 Console 查询同样可能保留对象。

- 交互阶段使用 Lighthouse **timespan**、手机视口和 DevTools 实际节流，保存实际设置、实验室 INP、时段 TBT，以及同一 INP 事件的输入等待／处理／呈现等待分段。使用 `page.click`、`page.keyboard` 等真实输入；`evaluate` 中的 `element.click()` 不产生可信输入。未观测到 INP 时保留 null，报告显示未知。
- `memory` 默认 `true`：在另一个独立页面先预热 1 次，采集 GC 后快照 A；执行 `repeat` 次采集 B，再执行同样次数采集 C。同一文档和 HeapProfiler 会话保留对象 ID，筛选数量连续满足 A < B < C、且 A/B 新对象在 C 仍存活的构造器，优先展示包含脱离节点的候选。稳定缓存不会仅因存活被判为持续增长；浏览器性能条目和引擎缓存也可能增长，候选仍需按目标组件通过 Retainers 确认。`profiling.maxSnapshotBytes`、`profiling.timeoutMs` 同样约束每份场景快照；场景的 `memory` 开关独立于导航 `profiling.heapSnapshot`。
- `phase` 分别为 `interaction`、`warmup`、`memory`；预热 `iteration` 为 0，交互为 1 到 `repeat`，内存为 1 到 `2 × repeat`。每个启用内存的场景共调用回调 `1 + 3 × repeat` 次。阶段超时或扫描中断会关闭其页面并触发 `signal`；单项诊断失败保留已成功的加载结果和其他诊断。

场景最多 20 项，`name` 以字母或数字开头，只包含字母、数字、`_`、`-`，最长 80 字符，且不区分大小写保持唯一。文档导航或刷新会使实验失效；SPA 内同一文档的操作可以使用。独立上下文不会继承导航预热的存储，场景没有首次／回访两种模式，结果不能直接与导航 TBT 混用。

结果保存在各 `run-N/scenarios.json` 和 `run-N/scenarios/<name>/`：交互子目录包含 `lighthouse.json`、`lighthouse.html`、`performance.trace.json`；内存子目录包含 `A.heapsnapshot`、`B.heapsnapshot`、`C.heapsnapshot`。总览与两版报告展示相应证据；`analyze` 可恢复缺失的内联场景字段，显式 null 不被旧文件覆盖。

`compare` 独立比较实验室 INP／时段 TBT；场景回调文本、重复次数或节流设置不同会跳过对比。回调指纹不能识别闭包变量或外部函数的变化，需自行保持场景、数据和环境一致。对象 ID 只在同一场景的 A/B/C 中比较，不跨扫描运行或轮次比较。

实验室 INP 只代表已执行的操作。线上应结合 `web-vitals` 或 CrUX 最近 28 天真实访问的 p75 验证，不能将导航提分或一次场景通过等同于线上体验问题已经解决。方法依据：[加载评分与交互响应](https://agustinbarrientos.com/writing/senior-eye/lighthouse-score-doesnt-mean-faster-interface)、[三份堆快照与引用链](https://agustinbarrientos.com/writing/senior-eye/memory-leak-removed-component)。

### Performance 时间线与完整堆快照

默认保存并统计 Lighthouse 加载阶段的时间线（`profiling.performance: true`），同时开启 CPU 函数采样（`cpuSampling: true`）。报告展示主线程耗时、长任务、GC、布局／绘制及函数热点；关闭 CPU 采样后，只能根据可用的 `FunctionCall` 事件提供有限热点。额外采样有开销，比较优化前后时保持配置一致。这里的阻塞合计来自实际录制区间，不等于 Lighthouse 模拟 TBT 或真实交互 INP，也不覆盖任意业务交互。

完整堆快照也默认开启。不填写 `profiling` 时会使用以下全部诊断默认值；需要覆盖时，在现有配置中加入该字段，保留原有的 `build`、`serve`、`pages` 等设置：

```js
profiling: {
  performance: true,
  cpuSampling: true,
  heapSnapshot: true,
  maxSnapshotBytes: 128 * 1024 * 1024,
  timeoutMs: 60000,
},
```

完整快照在 Lighthouse 和现有内存采样结束后、GC 后采集，每次运行分别保存。默认大小上限为 128 MiB，最大可配置为 256 MiB；默认采集超时为 60 秒。已有配置中显式设置的 `false` 仍会关闭对应诊断；只关闭完整快照可设置 `heapSnapshot: false`。超限、超时或不支持的能力会记录采集提示，不阻断已成功的 Lighthouse 报告。

默认采集成功时，各运行目录包含 `performance.trace.json`、`performance.json`、`memory.heapsnapshot`、`heap-summary.json`。总览和开发版提供原始文件入口及函数、对象明细，负责人版展示汇总。`summary.json` 的 `median.profiling` 与 `analysis.json` 保存成功运行的标量中位数；函数热点和引用路径来自注明编号的实际运行，不拼接成“中位数调用链”。报告中的行列是生成文件的一基位置，source map 关联只作为源文件线索。

堆统计中的 `self_size` 是浅大小，不是 retained size 或可释放收益。引用路径保守跳过弱引用及 WeakMap 条件引用；未找到路径不表示对象没有被保留，单个快照也不能证明泄漏。原始文件可能包含页面运行数据，保存在结果目录中。

已有原始文件的轮次可重新 `analyze` 恢复缺失统计；完全没有原始文件时需重新扫描。配置、运行命令及导入 DevTools 的步骤见 [时间线与堆快照操作](docs/user-guide.md#73-采集时间线与完整堆快照)。

### AI 建议如何校验

- 只为排名靠前且能关联到允许源码的问题生成任务。每条建议需包含原因、改法、置信度、源码引用与验证步骤；引用文件及逐字引用必须匹配本次提供的片段。
- 没有引用的建议只允许低置信度，并需说明证据缺口。置信度表示证据充分程度；引用有效仍需通过运行验证确认原因与收益。
- 没有 Key、请求失败或回答无效时保留规则建议；重新分析未获得新建议时，可保留历史建议并标注“本次未重新核验”。
- 始终排除 `.env*`、凭据、私钥证书、`node_modules`、锁文件、构建产物和结果目录；符号链接的实际目标同样检查范围与排除规则。`ai.exclude` 追加排除项。

先确认页面实际渲染、脚本和接口正常，再解读分数。资源路径错误或空白页也可能得到较高分；报告中的加载超时、控制台错误和源码缺失提示应一并处理。按同一页面、访问模式和设备复测，验证优化收益与功能回归。

### 会话建议写回报告

已有轮次可直接从 `ai-export` 开始。需要新扫描时，使用一个新的轮次名：

```bash
LHKIT_NO_OPEN=1 npx lhkit run --name review-001 --ai-dry-run --config ./apps/web
npx lhkit ai-export review-001 --config ./apps/web
# 助手读取命令输出指向的 ai/request.json，按 SKILL.md 格式生成 reply.json
npx lhkit ai-import ./reply.json review-001 --config ./apps/web
```

`ai-export` 无需开启 `ai.enabled`。回答需原样带回 `requestId`、`roundId`，并注明实际模型名或会话标签。源码或分析任务输入变化后需重新导出。任务为空时先检查 source map、源码范围及排除项，不能据此编造代码原因。

`ai-import` 支持部分任务回答；整批校验通过后更新原轮次分析和报告，不新增扫描或历史。重复导入不重复累计源码记录，同轮导入串行处理，产物替换失败会尝试回滚。回答文件路径按命令的当前工作目录解析，与 `--config` 分开。

### 报告、对比与退出码

默认输出到 `.lhkit/`，请加入 `.gitignore`：

```text
.lhkit/
├── runs/<轮次>/
│   ├── index.html                  # 总览
│   ├── pages/<页面>/run-N/lighthouse.* # 每次扫描的原始 JSON / HTML
│   ├── pages/<页面>/run-N/memory.json # 每次扫描的原始内存采集
│   ├── pages/<页面>/run-N/performance.trace.json # 加载阶段原始时间线
│   ├── pages/<页面>/run-N/performance.json # 时间线统计与函数热点
│   ├── pages/<页面>/run-N/memory.heapsnapshot # 完整堆快照（默认采集成功时生成）
│   ├── pages/<页面>/run-N/heap-summary.json # 堆对象与引用路径统计
│   ├── pages/<页面>/summary.json    # 分数、指标、内存中位数与各次运行
│   ├── analysis.json               # 合并问题和 AI 建议
│   ├── docs/{dev,lead}.{md,html}    # 开发版 / 负责人版
│   ├── ai/request.json             # 执行 ai-export 后生成
│   └── logs/                       # 构建、服务、扫描日志
├── history/                        # 各轮次摘要
└── ai-cache/                       # API 建议缓存（按需生成）
```

默认只清理未命名的完整轮次，且在新一轮全部页面成功后清理；命名、部分扫描和中断轮次保留。重跑同名的已中断轮次会清理旧目录，已完成的命名轮次不能覆盖。

```bash
npx lhkit run --name before --runs 3
# 完成业务代码优化后，保持页面、服务与配置一致
npx lhkit run --name after --runs 3
npx lhkit compare before after
```

目标地址、Lighthouse 大版本、访问方式、设备或次数不一致，以及部分扫描或未完成轮次，都会显示对比提示。`LHKIT_NO_OPEN=1` 可关闭自动打开浏览器，适合 CI。

| 退出码 | 含义 |
| --- | --- |
| `0` | 成功 |
| `1` | 运行失败、全部页面失败或中断 |
| `2` | 配置、参数或导入校验错误 |
| `3` | 端口无法释放或服务未就绪 |
| `4` | 部分页面失败，成功页面的报告仍会生成 |

[返回安装](#安装) · [配置](#配置) · [Options](#options) · [English](README.en.md)

### 加载遮罩与 LCP

如果页面启动时有加载遮罩，可在配置中设置 `lcpPlaceholderSelectors: ['#bsp']`（仅支持简单 ID 或类选择器）。分析时将 Lighthouse 代表运行中记录的 LCP 元素选择器与这些标记匹配，开发版和负责人版报告会提示匹配数以及缺少元素证据的页面数。未配置时不推测各项目的遮罩。

此分类不会改动 Lighthouse 的 LCP 或评分；未匹配并不代表业务已就绪。多次运行时，表格数值可能是中位数，但元素分类来自代表运行。业务内容可见时间需要另外采集；重新分析旧轮次也不会补出从未记录过的就绪时间。
