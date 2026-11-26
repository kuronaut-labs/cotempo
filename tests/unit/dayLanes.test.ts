import { describe, expect, it } from 'vitest'
import { dayLanes } from '../../src/lib/dayLanes'
import { localDayBoundariesUtcMs, localInstantIso } from '../../src/lib/dayMath'

const TZ = 'Europe/London'
const at = (day: string, hhmm: string) => Date.parse(localInstantIso(day, hhmm, TZ))

// The Today mockup (Thu 12 Nov): You, Scout and Atlas.
const MOCK = '2026-11-12'
const m = (hhmm: string) => at(MOCK, hhmm)
const mockEntries = [
  { id: 'you-api-am', workerId: 'you', startMs: m('09:00'), endMs: m('11:30') },
  { id: 'you-support', workerId: 'you', startMs: m('11:30'), endMs: m('12:15') },
  { id: 'you-api-pm', workerId: 'you', startMs: m('13:00'), endMs: m('15:30') },
  { id: 'you-discovery', workerId: 'you', startMs: m('15:30'), endMs: m('17:00') },
  { id: 'scout-tests', workerId: 'scout', startMs: m('09:30'), endMs: m('12:00') },
  { id: 'scout-triage', workerId: 'scout', startMs: m('13:30'), endMs: m('14:45') },
  { id: 'atlas-digest', workerId: 'atlas', startMs: m('14:00'), endMs: m('16:30') },
]

describe('dayLanes', () => {
  it("finds the mockup's two overlap bands across every lane", () => {
    const out = dayLanes(localDayBoundariesUtcMs(MOCK, TZ), mockEntries, ['you', 'scout', 'atlas'], TZ)
    expect(out.overlaps.map((b) => [b.startMs, b.endMs])).toEqual([
      [m('09:30'), m('12:00')],
      [m('13:30'), m('16:30')],
    ])
    expect(out.overlaps.map((b) => b.peak)).toEqual([2, 3])
  })

  it('keeps one lane per worker in the given order, on one row when nothing self-overlaps', () => {
    const out = dayLanes(localDayBoundariesUtcMs(MOCK, TZ), mockEntries, ['you', 'scout', 'atlas', 'idle'], TZ)
    expect(out.lanes.map((l) => [l.workerId, l.blocks.length, l.rowCount])).toEqual([
      ['you', 4, 1],
      ['scout', 2, 1],
      ['atlas', 1, 1],
      ['idle', 0, 0],
    ])
  })

  it('positions blocks as percentages of the 06–22 window', () => {
    const out = dayLanes(localDayBoundariesUtcMs(MOCK, TZ), mockEntries, ['you'], TZ)
    const first = out.lanes[0]!.blocks[0]!
    expect(first.leftPct).toBeCloseTo((3 / 16) * 100) // 09:00 is 3h into 06–22
    expect(first.widthPct).toBeCloseTo((2.5 / 16) * 100)
    expect(out.ticks[0]!.label).toBe('06:00')
  })

  it('stacks a worker’s own concurrent entries on separate rows', () => {
    const entries = [
      { id: 'a', workerId: 'w', startMs: m('09:00'), endMs: m('12:00') },
      { id: 'b', workerId: 'w', startMs: m('10:00'), endMs: m('11:00') },
    ]
    const lane = dayLanes(localDayBoundariesUtcMs(MOCK, TZ), entries, ['w'], TZ).lanes[0]!
    expect(lane.blocks.map((b) => b.row)).toEqual([0, 1])
    expect(lane.rowCount).toBe(2)
  })

  it('ignores workers without a lane when finding bands', () => {
    const entries = [
      { id: 'a', workerId: 'w', startMs: m('09:00'), endMs: m('10:00') },
      { id: 'b', workerId: 'hidden', startMs: m('09:00'), endMs: m('10:00') },
    ]
    expect(dayLanes(localDayBoundariesUtcMs(MOCK, TZ), entries, ['w'], TZ).overlaps).toEqual([])
  })

  it('gives pieces sharing an id their own rows', () => {
    const entries = [
      { id: 'iv1', workerId: 'w', startMs: m('09:00'), endMs: m('11:00') },
      { id: 'iv1', workerId: 'w', startMs: m('10:00'), endMs: m('12:00') },
    ]
    const lane = dayLanes(localDayBoundariesUtcMs(MOCK, TZ), entries, ['w'], TZ).lanes[0]!
    expect(lane.blocks.map((b) => b.row)).toEqual([0, 1])
  })

  it('keeps an evening entry inside the window on a fall-back day', () => {
    const FB = '2026-10-25'
    const entries = [{ id: 'a', workerId: 'w', startMs: at(FB, '21:00'), endMs: at(FB, '21:45') }]
    const out = dayLanes(localDayBoundariesUtcMs(FB, TZ), entries, ['w'], TZ)
    expect(out.lanes[0]!.blocks).toHaveLength(1)
    expect(out.ticks[0]!.label).toBe('06:00')
  })

  it('does not count back-to-back entries as overlapping', () => {
    const entries = [
      { id: 'a', workerId: 'w', startMs: m('09:00'), endMs: m('10:00') },
      { id: 'b', workerId: 'v', startMs: m('10:00'), endMs: m('11:00') },
    ]
    expect(dayLanes(localDayBoundariesUtcMs(MOCK, TZ), entries, ['w', 'v'], TZ).overlaps).toEqual([])
  })

  it('measures bands in real minutes across the spring-forward gap', () => {
    // 2026-03-29 London: 01:00 GMT jumps to 02:00 BST.
    const DST = '2026-03-29'
    const entries = [
      { id: 'a', workerId: 'w', startMs: at(DST, '00:30'), endMs: at(DST, '03:30') }, // 2h real
      { id: 'b', workerId: 'v', startMs: at(DST, '00:45'), endMs: at(DST, '02:30') }, // 00:45Z–01:30Z
    ]
    const out = dayLanes(localDayBoundariesUtcMs(DST, TZ), entries, ['w', 'v'], TZ)
    expect(out.overlaps).toHaveLength(1)
    expect((out.overlaps[0]!.endMs - out.overlaps[0]!.startMs) / 60000).toBe(45)
    expect(out.window.startMs).toBeLessThanOrEqual(entries[0]!.startMs)
  })

  it('clips entries from neighbouring days to the window', () => {
    const entries = [{ id: 'a', workerId: 'w', startMs: at('2026-11-11', '22:00'), endMs: m('02:00') }]
    const day = localDayBoundariesUtcMs(MOCK, TZ)
    const block = dayLanes(day, entries, ['w'], TZ).lanes[0]!.blocks[0]!
    expect(block.clippedStart).toBe(day.startMs)
    expect(block.leftPct).toBe(0)
  })
})
