export function pagesForPreset({ preset, requestedPages, config }) {
  if (preset === 'quick') {
    const pages = requestedPages.length ? requestedPages : config.pages
    return { pages: [...pages], discover: false, seeds: [] }
  }
  if (preset === 'deep') {
    const seeds = requestedPages.length ? requestedPages : config.pages
    return { pages: [...seeds], discover: true, seeds: [...seeds] }
  }
  if (requestedPages.length) {
    return { pages: [...requestedPages], discover: false, seeds: [] }
  }
  if (config.crawl.enabled) {
    const entry = config.pages[0]
    return { pages: [entry], discover: true, seeds: [entry] }
  }
  return { pages: [...config.pages], discover: false, seeds: [] }
}
