import { describe, expect, it } from 'vitest'
import { localInstantIso } from '../../src/lib/dayMath'
import { flagSentence } from '../../src/lib/flagSentence'

const TZ = 'America/Los_Angeles'
const at = (day: string, hhmm: string) => Date.parse(localInstantIso(day, hhmm, TZ))
const entry = (over: Partial<{ createdAt: number; editCount: number; endMs: number }> = {}) => ({
  startMs: at('2026-11-04', '17:10'),
  endMs: at('2026-11-04', '21:40'),
  jobName: 'API migration',
  createdAt: at('2026-11-04', '21:45'),
  editCount: 0,
  ...over,
})

describe('flagSentence', () => {
  it('names the weekday, job and local times instead of ids', () => {
    const s = flagSentence({ kind: 'multi_edit', intervalId: 'iv_123', detail: 'Interval iv_123 edited 4 times.' }, { tz: TZ, entry: entry({ editCount: 4 }) })
    expect(s).toBe('Wednesday: API migration (17:10–21:40) was edited 4 times.')
    expect(s).not.toContain('iv_123')
  })

  it('describes late and retroactive entries with the entry date', () => {
    const late = entry({ createdAt: at('2026-11-18', '09:00') })
    expect(flagSentence({ kind: 'late_entry', intervalId: 'x', detail: '' }, { tz: TZ, entry: late })).toBe(
      'Wednesday: API migration (17:10–21:40) was entered on 18 Nov, after the late-entry window.',
    )
    const retro = entry({ createdAt: at('2026-11-06', '09:00') })
    expect(flagSentence({ kind: 'retroactive', intervalId: 'x', detail: '' }, { tz: TZ, entry: retro })).toBe(
      'Wednesday: API migration (17:10–21:40) was entered later, on Friday 6 Nov.',
    )
  })

  it('names who entered it when known', () => {
    const flag = { kind: 'non_supervisor' as const, intervalId: 'x', detail: 'Interval x entered by w_9.' }
    expect(flagSentence(flag, { tz: TZ, entry: entry(), createdByName: 'Priya Nair' })).toBe(
      "Wednesday: API migration (17:10–21:40) was entered by Priya Nair, who isn't this worker or their supervisor.",
    )
    expect(flagSentence(flag, { tz: TZ, entry: entry() })).not.toContain('w_9')
  })

  it('marks an entry that ends the next local day', () => {
    const late = entry({ endMs: at('2026-11-05', '01:30'), editCount: 3 })
    expect(flagSentence({ kind: 'multi_edit', intervalId: 'x', detail: '' }, { tz: TZ, entry: late })).toBe(
      'Wednesday: API migration (17:10–01:30 next day) was edited 3 times.',
    )
  })

  it('names the end day for entries longer than one night', () => {
    const long = entry({ endMs: at('2026-11-07', '10:00'), editCount: 3 })
    expect(flagSentence({ kind: 'multi_edit', intervalId: 'x', detail: '' }, { tz: TZ, entry: long })).toBe(
      'Wednesday: API migration (17:10–10:00 on Saturday 7 Nov) was edited 3 times.',
    )
  })

  it('adds the year when the entry date is in a later year', () => {
    const dec = { ...entry(), startMs: at('2026-12-30', '09:00'), endMs: at('2026-12-30', '10:00'), createdAt: at('2027-01-12', '09:00') }
    expect(flagSentence({ kind: 'late_entry', intervalId: 'x', detail: '' }, { tz: TZ, entry: dec })).toBe(
      'Wednesday: API migration (09:00–10:00) was entered on 12 Jan 2027, after the late-entry window.',
    )
  })

  it('words gap flags from the day and On the clock minutes', () => {
    expect(flagSentence({ kind: 'gap', day: '2026-11-06', detail: '' }, { tz: TZ })).toBe('Friday: no time logged.')
    expect(flagSentence({ kind: 'gap', day: '2026-11-06', detail: '' }, { tz: TZ, dayWallMin: 375 })).toBe('Friday: only 6:15 on the clock.')
  })

  it('falls back to a plain sentence without ids when the entry is missing', () => {
    const s = flagSentence({ kind: 'late_entry', intervalId: 'iv_9', detail: 'Interval iv_9 entered after the late-entry window.' }, { tz: TZ })
    expect(s).toBe('An entry was added after the late-entry window.')
  })
})
