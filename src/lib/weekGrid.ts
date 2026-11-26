import { dayBoundariesWithin, localDateOf, mergeRanges, minutesBetween, splitRangeAtBoundaries, type Range } from './dayMath'
import { weekBoundariesUtcMs, weekDates } from './week'

export type GridInterval = { workerId: string; jobId: string; startMs: number; endMs: number }

export type WeekGridRow = { jobId: string; minutesByDay: number[]; totalMin: number }

export type WeekGrid = {
  days: string[] // Mon..Sun, 'YYYY-MM-DD'
  rows: WeekGridRow[] // largest total first
  onTheClockByDay: number[]
  onTheClockTotal: number
}

// Cells are effort per job per local day. On the clock is each worker's union summed across workers (#7).
export function weekGrid(weekStart: string, intervals: GridInterval[], tz: string): WeekGrid {
  const days = weekDates(weekStart)
  const week = weekBoundariesUtcMs(weekStart, tz)
  const dayIndex = new Map(days.map((d, i) => [d, i]))

  const byJob = new Map<string, number[]>()
  const rangesByDayWorker = days.map(() => new Map<string, Range[]>())

  for (const iv of intervals) {
    // Stored intervals are minute-aligned (#22); flooring keeps an unsaved running end from throwing.
    const startMs = Math.max(floorMinute(iv.startMs), week.startMs)
    const endMs = Math.min(floorMinute(iv.endMs), week.endMs)
    if (endMs <= startMs) continue
    const range = { startMs, endMs }
    for (const piece of splitRangeAtBoundaries(range, dayBoundariesWithin(range, tz))) {
      const i = dayIndex.get(localDateOf(piece.startMs, tz))!
      const cells = byJob.get(iv.jobId) ?? days.map(() => 0)
      cells[i]! += minutesBetween(piece.startMs, piece.endMs)
      byJob.set(iv.jobId, cells)
      const perWorker = rangesByDayWorker[i]!
      perWorker.set(iv.workerId, [...(perWorker.get(iv.workerId) ?? []), piece])
    }
  }

  const rows = [...byJob]
    .map(([jobId, minutesByDay]) => ({ jobId, minutesByDay, totalMin: minutesByDay.reduce((s, m) => s + m, 0) }))
    .sort((a, b) => b.totalMin - a.totalMin || a.jobId.localeCompare(b.jobId))

  const onTheClockByDay = rangesByDayWorker.map((perWorker) =>
    [...perWorker.values()].reduce((s, ranges) => s + mergeRanges(ranges).reduce((t, r) => t + minutesBetween(r.startMs, r.endMs), 0), 0),
  )

  return { days, rows, onTheClockByDay, onTheClockTotal: onTheClockByDay.reduce((s, m) => s + m, 0) }
}

const floorMinute = (ms: number) => ms - (((ms % 60000) + 60000) % 60000)
