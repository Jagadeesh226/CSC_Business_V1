// Could two names be one person's? The same rule as the server's
// (customer_photo_service.same_name): first names must be the same, and one more
// word must agree when both have more.

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'shri', 'smt', 'kumari', 'dr', 'late'])
const words = (name: string): string[] => (name.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => !TITLES.has(w))

/** Letters two words share, in order (a small reading mistake still counts as the same word). */
function shared(a: string, b: string): number {
  let row = new Array<number>(b.length + 1).fill(0)
  for (const x of a) {
    const next = [0]
    for (let j = 0; j < b.length; j++) next.push(x === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]))
    row = next
  }
  return row[b.length]
}

function alike(a: string, b: string): boolean {
  if (a.length === 1 || b.length === 1) return a[0] === b[0]
  return (2 * shared(a, b)) / (a.length + b.length) >= 0.8
}

export function sameName(one: string, other: string): boolean {
  const a = words(one)
  const b = words(other)
  if (a.length === 0 || b.length === 0) return false
  if ([...a].sort().join(' ') === [...b].sort().join(' ') || a.join('') === b.join('')) return true
  if (a[0].length < 2 || a[0] !== b[0]) return false
  return a.length === 1 || b.length === 1 || a.slice(1).some((x) => b.slice(1).some((y) => alike(x, y)))
}
