import { describe, expect, it } from 'vitest'
import { NavigationType } from 'react-router-dom'
import { arrive, backLabel, pageBefore, parentOf, type Stop } from './backTrail'

const { Push, Replace, Pop } = NavigationType
const walk = (...steps: [string, NavigationType, number | null, string?][]) =>
  steps.reduce<Stop[]>((trail, [path, how, at, key]) => arrive(trail, { key: key ?? `${path}@${at}`, path, at }, how), [])

describe('back trail', () => {
  it('goes to the page before, passing over the same page with another tab or filter', () => {
    const trail = walk(['/jobs', Push, 0], ['/jobs/21', Push, 1], ['/documents/90', Push, 2], ['/documents/90', Push, 3])
    expect(pageBefore(trail)).toEqual({ path: '/jobs/21', steps: 2 })
  })

  it('counts steps in the real history, so pages that are not remembered are stepped over too', () => {
    // 1 was the change-password page, which has no Back button of its own.
    expect(pageBefore(walk(['/customers/7', Push, 0], ['/', Push, 2]))).toEqual({ path: '/customers/7', steps: 2 })
  })

  it('forgets the pages ahead after going back, and a replaced address', () => {
    const back = walk(['/jobs', Push, 0], ['/jobs/21', Push, 1], ['/documents/90', Push, 2], ['/jobs/21', Pop, 1])
    expect(back.map((s) => s.path)).toEqual(['/jobs', '/jobs/21'])
    const replaced = walk(['/jobs', Push, 0], ['/documents', Push, 1], ['/documents/90', Replace, 1])
    expect(replaced.map((s) => s.path)).toEqual(['/jobs', '/documents/90'])
  })

  it('has nothing before in a new browser tab, even when an old trail was copied into it', () => {
    const copied = walk(['/jobs', Push, 0], ['/jobs/21', Push, 1])
    expect(pageBefore(arrive(copied, { key: 'x', path: '/customers/7', at: 0 }, Pop))).toBeNull()
  })

  it('works without history numbers, and arriving twice changes nothing', () => {
    const trail = walk(['/jobs', Pop, null], ['/jobs/21', Push, null], ['/documents/90', Push, null])
    expect(arrive(trail, trail[2], Push)).toEqual(trail)
    expect(pageBefore(trail)).toEqual({ path: '/jobs/21', steps: 1 })
    expect(arrive(trail, trail[0], Pop).map((s) => s.path)).toEqual(['/jobs'])
    expect(arrive(trail, { key: 'new', path: '/reports', at: null }, Pop).map((s) => s.path)).toEqual(['/reports'])
  })

  it('knows where a page belongs when it was opened directly', () => {
    expect(['/', '/jobs', '/jobs/21', '/leaderboard/me', '/departments/2/services/5'].map(parentOf)).toEqual([
      null, '/', '/jobs', '/leaderboard', '/departments/2',
    ])
    expect(['/electricity-bills', '/electricity-bills/61'].map(parentOf)).toEqual(['/departments', '/electricity-bills'])
  })

  it('says where it goes', () => {
    expect(['/', '/customers', '/customers/7', '/jobs/21', '/jobs/new', '/documents', '/reminders', '/x/y'].map(backLabel)).toEqual([
      'Back to Home', 'Back to Customers', 'Back to the customer', 'Back to the job', 'Back to the job', 'Back to Documents', 'Back to Reminders', 'Back',
    ])
    expect(['/electricity-bills', '/electricity-bills/61'].map(backLabel)).toEqual(['Back to Electricity Bill', 'Back to the bill'])
    expect(backLabel(null)).toBe('Back')
  })
})
