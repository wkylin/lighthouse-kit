// LCP 代表 Lighthouse 选中的元素，不一定是用户可用的业务内容。
export function lcpContextSection(analysis, lines) {
  if (!analysis.lcpPlaceholderSelectors?.length) return
  const pages = analysis.pages.filter((page) => page.ok && page.representative != null)
  const placeholder = pages.filter((page) => analysis.facts?.[page.page]?.lcpPlaceholder === true)
  const other = pages.filter((page) => analysis.facts?.[page.page]?.lcpPlaceholder === false)
  const unknown = pages.length - placeholder.length - other.length
  lines.push('## LCP 元素与业务就绪', '')
  lines.push(`- 在 ${pages.length} 个成功页面的代表运行中，${placeholder.length} 个 LCP 元素匹配配置的加载遮罩，${other.length} 个未匹配，${unknown} 个缺少可判断的元素证据。`)
  lines.push('- 此分类仅检查 Lighthouse 保存的元素选择器，不代表每次运行都相同；未匹配也不证明业务内容已就绪。页面指标可能是多次运行的中位数，元素来自代表运行。')
  lines.push('- 遮罩 LCP 不能当作业务内容可用时间。建议另外测量遮罩消失和页面关键业务内容可见的时间；本报告没有采集这些时间。', '')
}
