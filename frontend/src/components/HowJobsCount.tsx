import { Help } from './Help'

/** The counting rules in plain words, the same on every page that shows places, targets or bonuses. */
export function HowJobsCount() {
  return (
    <Help label="How jobs are counted">
      <p>Only completed jobs count, never pending or cancelled ones. Each job counts once, for the employee who finished it.</p>
      <p>A job that is opened again stops counting. Finished again, it goes back to the day it was first finished, so it cannot count twice.</p>
      <p>Whoever is first at the end of the day wins a gold star. Equal numbers share a place.</p>
    </Help>
  )
}
