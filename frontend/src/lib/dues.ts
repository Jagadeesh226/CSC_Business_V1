/** True when a decimal string such as "250.00" is more than zero. */
export function hasBalance(value: string | null | undefined): boolean {
  const n = Number(value)
  return Number.isFinite(n) && n > 0
}
