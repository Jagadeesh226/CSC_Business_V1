/** The home page greeting, by the time of day in India (IST), whatever the computer's time zone. */
const istHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' })
const istLongDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

export function hourInIndia(now: Date = new Date()): number {
  return Number(istHour.format(now)) % 24
}

/** "Good morning" from 5:00 to 11:59, "Good afternoon" to 16:59, otherwise "Good evening". */
export function dayGreeting(now: Date = new Date()): string {
  const h = hourInIndia(now)
  if (h >= 5 && h < 12) return 'Good morning'
  if (h >= 12 && h < 17) return 'Good afternoon'
  return 'Good evening'
}

/** "Good morning, Asha": the first word of the user's name. */
export function greetingFor(name: string | undefined, now: Date = new Date()): string {
  const first = (name ?? '').trim().split(/\s+/)[0]
  return first ? `${dayGreeting(now)}, ${first}` : dayGreeting(now)
}

/** "Monday, 14 December 2026", in India. */
export function longDateInIndia(now: Date = new Date()): string {
  return istLongDate.format(now)
}
