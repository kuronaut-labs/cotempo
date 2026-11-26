import { localDateOf, localHHMM, localInstantIso, type Range } from '~/lib/dayMath'

/* Layout maths for the worked-window day strip (LD4/LD5). Pure, unit-tested;
   `stripBlocks` (rule 10) stays byte-identical — this complements it. */

/** The hour window the strip draws: 06–22 local by default, expanded to whole
    hours to cover any interval, clamped to the day. Empty intervals → the day. */
export function stripWindow(day: Range, intervals: { startMs: number; endMs: number }[], tz: string, defaultStartHour = 6, defaultEndHour = 22): Range {
  // Edges are real instants, not day.startMs + wall minutes, which drift an hour on DST days.
  const date = localDateOf(day.startMs, tz)
  const localHour = (h: number) => Date.parse(localInstantIso(date, `${String(h).padStart(2, '0')}:00`, tz))
  let startMs = localHour(defaultStartHour)
  let endMs = localHour(defaultEndHour)
  for (const iv of intervals) {
    // intersect with day to ignore neighbours
    const s = Math.max(iv.startMs, day.startMs)
    const e = Math.min(iv.endMs, day.endMs)
    if (e <= s) continue
    startMs = Math.min(startMs, s - minuteOfHour(s, tz) * 60000)
    const endMinute = minuteOfHour(e, tz)
    endMs = Math.max(endMs, endMinute === 0 ? e : e + (60 - endMinute) * 60000)
  }
  return { startMs: Math.max(day.startMs, startMs), endMs: Math.min(day.endMs, endMs) }
}

/** Greedy row assignment by clippedStart: first row whose last end ≤ this start. */
export function assignRows(blocks: { id: string; clippedStart: number; clippedEnd: number }[]): Map<string, number> {
  const rows: number[] = []
  const out = new Map<string, number>()
  for (const b of blocks) {
    let placed = false
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]! <= b.clippedStart) {
        rows[i] = b.clippedEnd
        out.set(b.id, i)
        placed = true
        break
      }
    }
    if (!placed) {
      rows.push(b.clippedEnd)
      out.set(b.id, rows.length - 1)
    }
  }
  return out
}

/** Hairline ticks across the window, every `everyHours` hours; a label when the
    hour hits the 3h rhythm from the window start (06/09/12 when everyHours=3). */
export function hourTicks(window: Range, tz: string, everyHours = 2): { ms: number; leftPct: number; label: string | null }[] {
  const span = window.endMs - window.startMs
  const out: { ms: number; leftPct: number; label: string | null }[] = []
  for (let m = 0; ; m += everyHours * 60) {
    const ms = window.startMs + m * 60000
    if (ms > window.endMs) break
    const hhmm = localHHMM(ms, tz)
    const [h] = hhmm.split(':').map(Number) as [number, number]
    const labelled = h % 3 === 0
    out.push({ ms, leftPct: span === 0 ? 0 : ((ms - window.startMs) / span) * 100, label: labelled ? hhmm : null })
  }
  return out
}

/** Which legend items the strip needs: only explain glyphs that actually appear. */
export function legendItems(
  blocks: { leadingClip: string; trailingClip: string }[],
  overlapCount: number,
): { leading: boolean; trailing: boolean; overlap: boolean } {
  return {
    leading: blocks.some((b) => b.leadingClip !== ''),
    trailing: blocks.some((b) => b.trailingClip !== ''),
    overlap: overlapCount > 0,
  }
}

const minuteOfHour = (ms: number, tz: string) => Number(localHHMM(ms, tz).slice(3))
