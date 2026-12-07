const HIGH_IMPACT_TOTAL = 100
const HIGH_IMPACT_BYTES = 102400

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const byteSavings = (finding) => finite(finding.savings?.bytes) ? finding.savings.bytes : 0
const impactTotal = (finding) => finite(finding.impactTotal) ? finding.impactTotal : 0
const affectedPageCount = (finding) => Array.isArray(finding.pages) ? finding.pages.length : 0
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function classifyImpact(finding) {
  const total = impactTotal(finding)
  const bytes = byteSavings(finding)
  if (total >= HIGH_IMPACT_TOTAL) {
    return { impact: 'high', reason: `impactTotal ${total} >= ${HIGH_IMPACT_TOTAL}` }
  }
  if (bytes >= HIGH_IMPACT_BYTES) {
    return { impact: 'high', reason: `savings.bytes ${bytes} >= ${HIGH_IMPACT_BYTES}` }
  }
  const hasSavings = Object.values(finding.savings ?? {}).some((value) => finite(value) && value > 0)
  if (hasSavings) return { impact: 'low', reason: 'savings are non-zero and below the high-impact thresholds' }
  return { impact: null, reason: 'impact evidence is insufficient: no high impact total or non-zero savings' }
}

function isThirdPartyFile(file) {
  return file.includes('(node_modules)') || /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(file)
}

function classifyEffort(finding) {
  const firstPartyFiles = new Set()
  let hasSourceEvidence = false
  let hasThirdPartyEvidence = false

  const addFile = (file, thirdParty) => {
    if (typeof file !== 'string' || !file) return
    hasSourceEvidence = true
    if (thirdParty === true || (thirdParty !== false && isThirdPartyFile(file))) {
      hasThirdPartyEvidence = true
    } else {
      firstPartyFiles.add(file)
    }
  }

  for (const evidence of Array.isArray(finding.evidence) ? finding.evidence : []) {
    for (const module of Array.isArray(evidence?.modules) ? evidence.modules : []) {
      addFile(module?.file, module?.thirdParty)
    }
    addFile(evidence?.source?.file)
    addFile(evidence?.sourceLocation?.file)
  }

  if (!hasSourceEvidence) {
    return { effort: null, reason: 'effort evidence is unknown: no source files are identified' }
  }
  if (firstPartyFiles.size === 0 && hasThirdPartyEvidence) {
    return { effort: 'high', reason: 'evidence identifies third-party code only' }
  }
  if (firstPartyFiles.size > 2) {
    return { effort: 'high', reason: `${firstPartyFiles.size} distinct first-party source files (> 2)` }
  }
  return { effort: 'low', reason: `${firstPartyFiles.size} distinct first-party source file(s) (1–2)` }
}

function sortItems(a, b) {
  return impactTotal(b.finding) - impactTotal(a.finding)
    || byteSavings(b.finding) - byteSavings(a.finding)
    || affectedPageCount(b.finding) - affectedPageCount(a.finding)
    || compareText(String(a.finding.id ?? ''), String(b.finding.id ?? ''))
}

/**
 * Classify performance findings by estimated impact and implementation effort.
 * The savings values are Lighthouse estimates, not measured improvements.
 * @param {import('../types.mjs').MergedFinding[]} findings
 * @returns {import('../types.mjs').PlaybookClassification}
 */
export function classifyPlaybook(findings) {
  const result = { doFirst: [], plan: [], opportunistic: [], defer: [], unclassified: [] }

  for (const finding of Array.isArray(findings) ? findings : []) {
    if (finding?.group !== 'performance') {
      result.unclassified.push({ finding, impact: null, effort: null, reason: 'only performance findings are classified' })
      continue
    }

    const impact = classifyImpact(finding)
    const effort = classifyEffort(finding)
    if (!impact.impact || !effort.effort) {
      result.unclassified.push({
        finding,
        impact: impact.impact,
        effort: effort.effort,
        reason: [impact.impact ? null : impact.reason, effort.effort ? null : effort.reason].filter(Boolean).join('; '),
      })
      continue
    }

    const item = { finding, impact: impact.impact, effort: effort.effort, reasons: [impact.reason, effort.reason] }
    const quadrant = impact.impact === 'high'
      ? effort.effort === 'low' ? 'doFirst' : 'plan'
      : effort.effort === 'low' ? 'opportunistic' : 'defer'
    result[quadrant].push(item)
  }

  for (const quadrant of [result.doFirst, result.plan, result.opportunistic, result.defer]) {
    quadrant.sort(sortItems)
  }
  return result
}
