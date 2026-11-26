import { describe, expect, it } from 'vitest'
import { localInstantIso } from '../../src/lib/dayMath'
import { weekGrid } from '../../src/lib/weekGrid'

const at = (day: string, hhmm: string, tz: string) => Date.parse(localInstantIso(day, hhmm, tz))

describe('weekGrid', () => {
  const TZ = 'Australia/Sydney'
  const WEEK = '2026-11-02'
  const iv = (workerId: string, jobId: string, day: string, from: string, to: string) => ({
    workerId,
    jobId,
    startMs: at(day, from, TZ),
    endMs: at(day, to, TZ),
  })

  it('sums minutes per job per day and orders jobs by total', () => {
    const g = weekGrid(WEEK, [iv('w', 'support', '2026-11-02', '13:00', '14:00'), iv('w', 'api', '2026-11-02', '09:00', '13:00'), iv('w', 'api', '2026-11-04', '09:00', '14:00')], TZ)
    expect(g.days[0]).toBe('2026-11-02')
    expect(g.rows.map((r) => [r.jobId, r.totalMin])).toEqual([
      ['api', 540],
      ['support', 60],
    ])
    expect(g.rows[0]!.minutesByDay).toEqual([240, 0, 300, 0, 0, 0, 0])
    expect(g.onTheClockByDay).toEqual([300, 0, 300, 0, 0, 0, 0])
    expect(g.onTheClockTotal).toBe(600)
  })

  it("counts a worker's overlapping entries once on the clock but fully per job", () => {
    const g = weekGrid(WEEK, [iv('w', 'a', '2026-11-03', '09:00', '12:00'), iv('w', 'b', '2026-11-03', '10:00', '11:00')], TZ)
    expect(g.rows.map((r) => r.minutesByDay[1])).toEqual([180, 60])
    expect(g.onTheClockByDay[1]).toBe(180)
  })

  it('sums each worker’s union when several workers are included (#7)', () => {
    const g = weekGrid(WEEK, [iv('w', 'a', '2026-11-03', '09:00', '12:00'), iv('agent', 'b', '2026-11-03', '10:00', '11:00')], TZ)
    expect(g.onTheClockByDay[1]).toBe(240)
  })

  it('splits an entry across local midnight and drops minutes outside the week', () => {
    const g = weekGrid(
      WEEK,
      [
        { workerId: 'w', jobId: 'a', startMs: at('2026-11-03', '22:00', TZ), endMs: at('2026-11-04', '01:30', TZ) },
        { workerId: 'w', jobId: 'a', startMs: at('2026-11-08', '23:00', TZ), endMs: at('2026-11-09', '02:00', TZ) },
      ],
      TZ,
    )
    expect(g.rows[0]!.minutesByDay).toEqual([0, 120, 90, 0, 0, 0, 60])
  })

  it('uses real minutes on a fall-back day (25h)', () => {
    // 2026-10-25 London: 02:00 BST falls back to 01:00 GMT.
    const LON = 'Europe/London'
    const g = weekGrid('2026-10-19', [{ workerId: 'w', jobId: 'a', startMs: at('2026-10-25', '00:00', LON), endMs: at('2026-10-26', '00:00', LON) }], LON)
    expect(g.rows[0]!.minutesByDay[6]).toBe(25 * 60)
    expect(g.onTheClockByDay[6]).toBe(25 * 60)
  })

  it('floors an unaligned end instead of throwing', () => {
    const end = at('2026-11-03', '10:00', TZ) + 37_412
    const g = weekGrid(WEEK, [{ workerId: 'w', jobId: 'a', startMs: at('2026-11-03', '09:00', TZ), endMs: end }], TZ)
    expect(g.rows[0]!.minutesByDay[1]).toBe(60)
  })
})
