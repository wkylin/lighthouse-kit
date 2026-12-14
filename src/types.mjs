// 共享类型（仅 JSDoc typedef，无运行时代码）。

/** @typedef {'command'|'static'|'url'} ServeMode */
/** @typedef {{ mode: ServeMode, command?: string, url?: string, static?: string, port: number, readyPath: string, proxy: Record<string,string>, timeoutMs: number }} ServeConfig */
/** @typedef {{ root: string, configFile: string|null, build: {command: string, env: Record<string,string>}|null, serve: ServeConfig,
 *   https: {enabled: boolean, port: number}, pages: string[], crawl: {enabled: boolean, maxPages: number, maxDepth: number, timeoutMs: number}, beforePage: ((ctx:{page:any, url:string, warmup:boolean}) => Promise<void>)|null,
 *   scenarios: (import('../types/index.d.ts').ScenarioConfig & {scope:'keyboard-focus'|'business'})[], runs: number, visit: 'first'|'repeat', formFactor: 'mobile'|'desktop', categories: string[], chromePath: string|null,
 *   sourceMap: {manifest: string|null, maps: string|null}, lcpPlaceholderSelectors: string[], profiling:{performance:boolean,cpuSampling:boolean,heapSnapshot:boolean,maxSnapshotBytes:number,timeoutMs:number}, docs: {audiences: ('dev'|'lead')[], lang: 'zh-CN'},
 *   ai: {enabled: boolean, provider: import('../types/index.d.ts').AiProvider, model: string, apiKeyEnv: string, baseURL: string|null,
 *     responseFormat: 'auto'|'json-schema'|'json'|'text', timeoutMs: number, maxRetries: number, maxTokens: number,
 *     concurrency: number, cache: boolean, maxFileChars: number, maxFindingChars: number, language: string, instructions: string,
 *     sourceRoot: string, maxFindings: number, exclude: string[]},
 *   outDir: string, keep: 'latest'|number }} Config */
/** @typedef {{ perf:number|null, a11y:number|null, bp:number|null, seo:number|null, agentic:{pass:number,total:number}|null }} Scores */
/** @typedef {{ fcp:number|null, lcp:number|null, tbt:number|null, cls:number|null, si:number|null }} Metrics */
/** Memory 指标：4 个维度的内存分析数据 */
/** @typedef {{ totalJsHeapSize:number|null, usedJsHeapSize:number|null, jsHeapSizeLimit:number|null, objectCount?:number|null, typeDistribution?:object, largeObjects?:Array }} HeapSnapshot */
/** @typedef {{ samplingInterval?:number, allocations:{timestamp:number,memory:number}[], peakMemory:number, baselineMemory:number, growthRate:number, duration:number, growthRatePerSecond:number|null }} AllocationTimeline */
/** @typedef {{ samplingInterval:number, topFunctions:Array, overhead?:number|null, duration:number, sampleCount:number, totalAllocatedBytes:number, allocationRate:number|null, allocationBytesPerSecond:number|null }} AllocationSampling */
/** @typedef {{ detachedCount:number, detachedMemory:number|null, topDetached:Array }} DetachedElements */
/** @typedef {{ heapSnapshot:HeapSnapshot|null, allocationTimeline:AllocationTimeline|null, allocationSampling:AllocationSampling|null, detachedElements:DetachedElements|null, collectedAt:string }} MemoryMetrics */
/** @typedef {{file:string,line:number,column:number,name:string|null}} SourceLocation */
/** @typedef {{functionName:string,url:string,lineNumber:number|null,columnNumber:number|null,selfTime:number,totalTime:number,calls:number,source?:{file:string,share:number}|null,sourceLocation?:SourceLocation|null}} FunctionHotspot */
/** @typedef {{version:1,scope:'navigation',duration:number,mainThreadTime:number,scriptingTime:number,renderingTime:number,paintingTime:number,gcTime:number,gcCount:number,longTaskCount:number,longTaskTime:number,maxTaskDuration:number,blockingTime:number,layoutCount:number,paintCount:number,functionTiming:'cpu-sampling'|'trace-events'|'unavailable',notes:string[],topFunctions:FunctionHotspot[],longTasks:{startTime:number,duration:number,blockingTime:number,url:string}[],gcEvents:{name:string,startTime:number,duration:number}[],artifact?:string}} PerformanceProfile */
/** @typedef {{id:number,name:string,type:string,edgeName:string|null,edgeType:string|null}} HeapPathStep */
/** @typedef {{id:number,name:string,type:string,selfSize:number,retainingPath:HeapPathStep[],pathStatus:'found'|'unreachable'|'depth-limit'}} HeapObjectProfile */
/** @typedef {{version:1,nodeCount:number,edgeCount:number,totalSelfSize:number,detachedNodeCount:number,typeStats:{type:string,count:number,selfSize:number}[],topConstructors:{name:string,type:string,count:number,selfSize:number}[],largestObjects:HeapObjectProfile[],detachedNodes:HeapObjectProfile[],capturedAt:string,artifact?:string}} HeapSnapshotProfile */
/** @typedef {{performance:PerformanceProfile|null,heapSnapshot:HeapSnapshotProfile|null,errors:string[],requested?:{performance:boolean,heapSnapshot:boolean}} RunProfiling */
/** @typedef {{runs:number,performance:({runs:number}&Record<string,number|null>)|null,heapSnapshot:({runs:number}&Record<string,number|null>)|null}} ProfilingSummary */
/** @typedef {{name:string,scope?:'keyboard-focus'|'business',repeat:number,memoryRequested:boolean,definitionHash:string,
 * interaction:{inp:number|null,tbt:number|null,cls:number|null,breakdown:{inputDelay:number,processingDuration:number,presentationDelay:number}|null,settings:object,warnings:string[]}|null,
 * memory:{checkpoints:{name:string,nodeCount:number,totalSelfSize:number,detachedNodeCount:number}[],comparison:{survivorCount:number,growingCount:number,growing:object[]},finalHeap:HeapSnapshotProfile}|null,errors:string[]}} ScenarioResult */
/** 仅含数值中位数，原始时间轴、热点、节点列表及时间戳仍在 runs[].memory。 */
/** @typedef {{ runs:number,
 *   heapSnapshot:{usedJsHeapSize:number|null,totalJsHeapSize:number|null,jsHeapSizeLimit:number|null,heapUsageRatio:number|null}|null,
 *   allocationTimeline:{samplingInterval:number|null,baselineMemory:number|null,peakMemory:number|null,growthRate:number|null,duration:number|null,growthRatePerSecond:number|null}|null,
 *   allocationSampling:{samplingInterval:number|null,duration:number|null,sampleCount:number|null,totalAllocatedBytes:number|null,allocationRate:number|null,allocationBytesPerSecond:number|null}|null,
 *   detachedElements:{detachedCount:number|null,detachedMemory:number|null}|null }} MemorySummary */
/** warnings：Lighthouse 的 runWarnings（例如加载超时），各次去重合并；旧轮次的 summary 没有这一项。 */
/** @typedef {{ page:string, slug:string, ok:boolean, error:string|null, finalUrl:string|null, warnings?:string[], runs:{index:number, ok:boolean, error:string|null, scores:Scores|null, metrics:Metrics|null, memory?:MemoryMetrics|null, profiling?:RunProfiling|null, scenarios?:ScenarioResult[]|null, warnings?:string[]}[], representative:number|null, median:{scores:Scores, metrics:Metrics, memory?:MemorySummary|null, profiling?:ProfilingSummary|null}|null, memory?:MemorySummary|MemoryMetrics|null, profiling?:ProfilingSummary|null }} PageSummary */
/** @typedef {{ id:string, name:string|null, partial:boolean, pagesRequested:string[], origin:string, startedAt:string, finishedAt:string|null,
 *   status:'running'|'complete'|'failed-pages'|'aborted', failedPages:string[], lighthouseVersion:string, visit:string, formFactor:string, runs:number, scanProfile:'default'|'quick'|'deep',
 *   git:{commit:string, dirty:boolean}|null, buildFingerprint:string|null,
 *   discovery?:{maxPages:number,maxDepth:number,visited:number,limited:boolean,limitReasons:string[],errors:number,skipped:{url:string,reason:string}[]} }} RoundMeta */
/** @typedef {{ url?:string, selector?:string, snippet?:string, label?:string, ms?:number, bytes?:number, generatedPosition?:{line:number,column:number}, source?:{file:string, share:number}|null, sourceLocation?:SourceLocation, modules?:{file:string,share:number,thirdParty:boolean}[] }} Evidence */
/** @typedef {{ id:string, category:string, group:string, title:string, advice:string, score:number|null, savings:{lcp:number,tbt:number,fcp:number,cls:number,bytes:number}, impact:number, evidence:Evidence[] }} Finding */
/** 新字段可选以兼容历史建议。 */
/** @typedef {{cause:string, fix:string, model:string, confidence?:'high'|'medium'|'low', evidence?:{file:string,quote:string}[], verification?:string[], carried?:boolean}} AiAdvice */
/** @typedef {Finding & { pages:string[], impactTotal:number, perPage:{page:string, impact:number, evidence:Evidence[]}[], ai:AiAdvice|null }} MergedFinding */
/** @typedef {{finding:MergedFinding, impact:'high'|'low', effort:'high'|'low', reasons:string[]}} PlaybookItem */
/** @typedef {{doFirst:PlaybookItem[], plan:PlaybookItem[], opportunistic:PlaybookItem[], defer:PlaybookItem[], unclassified:{finding:MergedFinding,impact:'high'|'low'|null,effort:'high'|'low'|null,reason:string}[]}} PlaybookClassification */
/** @typedef {{ lcpElement:{selector:string, snippet:string}|null, lcpPhases:{phase:string, ms:number}[], lcpPlaceholder?:boolean|null, topScripts:{url:string, ms:number, source:{file:string,share:number}|null}[] }} PageFacts */
/** aiSent：真正发送给 AI 的内容；aiPlanned：--ai-dry-run 时本会发送的内容（不进文档）。 */
/** @typedef {{ round:RoundMeta, pages:PageSummary[], findings:MergedFinding[], facts:Record<string,PageFacts>, lcpPlaceholderSelectors?:string[], aiSent:{finding:string, file:string, chars:number}[], aiPlanned?:{finding:string, file:string, chars:number}[] }} Analysis */
/** @typedef {{ roundId:string, name:string|null, partial:boolean, origin:string, lighthouseVersion:string, visit:string, formFactor:string, runs:number, scanProfile?:'default'|'quick'|'deep',
 *   git:{commit:string,dirty:boolean}|null, buildFingerprint:string|null, finishedAt:string, pages:Record<string,{scores:Scores, metrics:Metrics}> }} HistoryEntry */

export {}
