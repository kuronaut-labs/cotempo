import { localDateOf, localHHMM } from './dayMath'
import { formatHmm } from './money'
import type { Flag } from './redFlags'

export type FlagEntry = { startMs: number; endMs: number; jobName: string; createdAt: number; editCount: number }

export type FlagSentenceContext = {
  tz: string
  entry?: FlagEntry // the flag's interval, when it has one
  dayWallMin?: number // On the clock for a gap flag's day
  createdByName?: string // for non_supervisor
}

// Plain-language version of a red flag for the UI. `Flag.detail` stays as is because contract tests lock it.
export function flagSentence(flag: Flag, ctx: FlagSentenceContext): string {
  const { tz, entry } = ctx
  if (flag.kind === 'gap') {
    const day = flag.day ? weekday(flag.day) : 'A weekday'
    return ctx.dayWallMin ? `${day}: only ${formatHmm(ctx.dayWallMin)} on the clock.` : `${day}: no time logged.`
  }
  if (!entry) return genericSentence(flag)

  const startDate = localDateOf(entry.startMs, tz)
  const createdDate = localDateOf(entry.createdAt, tz)
  const lead = `${weekday(startDate)}: ${entry.jobName} (${span(entry, tz)})`
  switch (flag.kind) {
    case 'late_entry':
      return `${lead} was entered on ${dateLabel(createdDate, startDate)}, after the late-entry window.`
    case 'multi_edit':
      return `${lead} was edited ${entry.editCount} times.`
    case 'retroactive':
      return `${lead} was entered later, on ${weekday(createdDate)} ${dateLabel(createdDate, startDate)}.`
    case 'non_supervisor':
      return ctx.createdByName
        ? `${lead} was entered by ${ctx.createdByName}, who isn't this worker or their supervisor.`
        : `${lead} was entered by someone who isn't this worker or their supervisor.`
  }
}

function genericSentence(flag: Flag): string {
  switch (flag.kind) {
    case 'late_entry':
      return 'An entry was added after the late-entry window.'
    case 'multi_edit':
      return 'An entry was edited several times.'
    case 'retroactive':
      return 'An entry was added on a later day than it started.'
    case 'non_supervisor':
      return "An entry was added by someone who isn't this worker or their supervisor."
    case 'gap':
      return 'A weekday has little or no time logged.'
  }
}

// Entries can run up to 7 days (INTERVAL_TOO_LONG), so name the end day when it isn't the next one.
function span(entry: FlagEntry, tz: string): string {
  const startDate = localDateOf(entry.startMs, tz)
  const endDate = localDateOf(entry.endMs - 1, tz)
  const days = (utcDate(endDate).getTime() - utcDate(startDate).getTime()) / 86_400_000
  const times = `${localHHMM(entry.startMs, tz)}–${localHHMM(entry.endMs, tz)}`
  if (days === 0) return times
  if (days === 1) return `${times} next day`
  return `${times} on ${weekday(endDate)} ${dateLabel(endDate, startDate)}`
}

// Calendar dates carry no zone, so formatting them at UTC midnight is exact.
const utcDate = (isoDate: string) => {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d))
}
const weekday = (isoDate: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(utcDate(isoDate))
// The year shows only when it differs from `refIsoDate`, e.g. a January entry for December work.
const dateLabel = (isoDate: string, refIsoDate: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(isoDate.slice(0, 4) !== refIsoDate.slice(0, 4) && { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(utcDate(isoDate))
