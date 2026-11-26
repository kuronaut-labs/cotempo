import type { Range } from './dayMath'
import { assignRows, hourTicks, stripWindow } from './stripLayout'

export type LaneEntry = { id: string; workerId: string; startMs: number; endMs: number }

export type LaneBlock = { id: string; clippedStart: number; clippedEnd: number; row: number; leftPct: number; widthPct: number }

export type Lane = { workerId: string; rowCount: number; blocks: LaneBlock[] }

// `peak` is the most entries running at once inside the band, for the ×N tag (LD5).
export type OverlapBand = { startMs: number; endMs: number; peak: number; leftPct: number; widthPct: number }

export type DayLanes = {
  window: Range
  ticks: ReturnType<typeof hourTicks>
  lanes: Lane[]
  overlaps: OverlapBand[]
}

// One lane per worker in `workerOrder`, even when empty, so callers decide what to collapse (LD10).
// Bands span every lane: they mark where two or more visible entries run at once.
export function dayLanes(day: Range, allEntries: LaneEntry[], workerOrder: string[], tz: string): DayLanes {
  const shown = new Set(workerOrder)
  const entries = allEntries.filter((e) => shown.has(e.workerId))
  const window = stripWindow(day, entries, tz)
  const span = window.endMs - window.startMs
  const pct = (ms: number) => (span === 0 ? 0 : ((ms - window.startMs) / span) * 100)

  const clipped = entries
    .map((e) => ({ ...e, clippedStart: Math.max(e.startMs, window.startMs), clippedEnd: Math.min(e.endMs, window.endMs) }))
    .filter((e) => e.clippedEnd > e.clippedStart)
    .sort((a, b) => a.clippedStart - b.clippedStart || a.clippedEnd - b.clippedEnd || a.id.localeCompare(b.id))

  const lanes = workerOrder.map((workerId): Lane => {
    const mine = clipped.filter((e) => e.workerId === workerId)
    // Keyed by position, since pieces of one split interval share an id.
    const rows = assignRows(mine.map((e, i) => ({ id: String(i), clippedStart: e.clippedStart, clippedEnd: e.clippedEnd })))
    const blocks = mine.map((e, i) => ({
      id: e.id,
      clippedStart: e.clippedStart,
      clippedEnd: e.clippedEnd,
      row: rows.get(String(i))!,
      leftPct: pct(e.clippedStart),
      widthPct: pct(e.clippedEnd) - pct(e.clippedStart),
    }))
    return { workerId, rowCount: blocks.length === 0 ? 0 : Math.max(...blocks.map((b) => b.row)) + 1, blocks }
  })

  const overlaps = concurrencyBands(clipped.map((e) => ({ startMs: e.clippedStart, endMs: e.clippedEnd }))).map((b) => ({
    ...b,
    leftPct: pct(b.startMs),
    widthPct: pct(b.endMs) - pct(b.startMs),
  }))

  return { window, ticks: hourTicks(window, tz), lanes, overlaps }
}

function concurrencyBands(ranges: Range[]): { startMs: number; endMs: number; peak: number }[] {
  const deltas = new Map<number, number>()
  for (const r of ranges) {
    deltas.set(r.startMs, (deltas.get(r.startMs) ?? 0) + 1)
    deltas.set(r.endMs, (deltas.get(r.endMs) ?? 0) - 1)
  }
  // All changes at one instant apply together, so a handover inside a band doesn't split it
  // and back-to-back entries never count as overlapping.
  const out: { startMs: number; endMs: number; peak: number }[] = []
  let running = 0
  let open: { startMs: number; peak: number } | null = null
  for (const [ms, delta] of [...deltas].sort((a, b) => a[0] - b[0])) {
    running += delta
    if (running >= 2) {
      if (!open) open = { startMs: ms, peak: running }
      else open.peak = Math.max(open.peak, running)
    } else if (open) {
      out.push({ startMs: open.startMs, endMs: ms, peak: open.peak })
      open = null
    }
  }
  return out
}
