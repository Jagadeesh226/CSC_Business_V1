/**
 * Copies text during a click. The copy event finishes before a link opens its new tab;
 * the newer clipboard API can be refused once this page has lost the focus, so it is the fallback.
 */
export async function copyText(text: string): Promise<boolean> {
  let copied = false
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
    e.stopImmediatePropagation()
    copied = true
  }
  document.addEventListener('copy', onCopy, true)
  try {
    copied = document.execCommand('copy') && copied
  } catch {
    copied = false
  } finally {
    document.removeEventListener('copy', onCopy, true)
  }
  if (copied) return true
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
