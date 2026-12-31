/**
 * 打字输入比对的纯函数工具。
 * 独立小模块、零依赖：请勿在此引入 stores/组件等，避免在应用入口形成循环依赖。
 */

const ACCENT_MARKS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g

/** 将带重音的字母折叠为基本字母（ñ→n、é→e），使其可以用标准键盘输入 */
export function foldAccent(text: string) {
  if (!text) return text
  return text.normalize('NFD').replace(ACCENT_MARKS, '')
}

/**
 * 打字输入比对：始终忽略重音（标准键盘打不出 ñ/é 等字母，如 el niño），
 * 可再按设置忽略大小写
 */
export function isTypingTextEqual(a: string, b: string, ignoreCase: boolean) {
  const fa = foldAccent(a)
  const fb = foldAccent(b)
  if (fa === fb) return true
  if (!ignoreCase) return false
  return fa.localeCompare(fb, undefined, { sensitivity: 'base', usage: 'search' }) === 0
}
