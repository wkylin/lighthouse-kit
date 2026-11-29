// 无业务回调时也实际记录输入与连续堆快照；自动探测只覆盖键盘焦点往返。
async function probeKeyboardFocus({ page }) {
  await page.keyboard.press('Tab')
  await page.keyboard.down('Shift')
  try {
    await page.keyboard.press('Tab')
  } finally {
    await page.keyboard.up('Shift')
  }
}

export const DEFAULT_SCENARIOS = Object.freeze([
  Object.freeze({ name: 'keyboard-focus', run: probeKeyboardFocus, repeat: 3, memory: true, timeoutMs: 60000 }),
])
