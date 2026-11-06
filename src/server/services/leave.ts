// Leave requests: submitted → approved | rejected; submitted → cancelled by
// owner/admin. Decided rows are immutable (audit lives in leave_events).
// Balances are computed, never stored: policy + hire date + worked minutes −
// approved usage. Leave never blocks time entries (parallel model).

import { and, asc, count, desc, eq, gte, inArray, isNull, lte, notExists, sql, type SQL } from 'drizzle-orm'
import { localDateOf, localDayBoundariesUtcMs } from '~/lib/dayMath'
import { HttpError } from '~/lib/errors'
import {
  accrualYears,
  computeAvailableMinutes,
  requestMinutes,
  workdaysInclusive,
  type LeavePolicy,
} from '~/lib/leaveMath'
import {
  ApproveLeaveInput,
  CancelLeaveInput,
  LeaveRequestInput,
  RejectLeaveInput,
} from '~/lib/schemas/leave'
import type { LeaveTypeInput } from '~/lib/schemas/leave'
import { hasRole, type SessionContext } from '~/server/context'
import { existsRow, insertIf } from '~/server/conditionalWrite'
import { schema, type Db } from '~/server/db'
import { inChunks } from '~/server/inChunks'
import { assertCanEditWorker } from '~/server/guards/worker'
import type { Deps } from './deps'

const { leaveTypes, leaveRequests, leaveEvents, workers, intervals, humanWorkers, user } = schema

export type LeaveTypeView = {
  id: string
  key: string
  name: string
  paid: boolean
  accrualMethod: 'annual_allotment' | 'monthly_prorata' | 'per_hours_worked'
  minutesPerYear: number
  accrualRatePer10k: number
  maxCarryOverMinutes: number
  yearBasis: 'calendar' | 'anniversary'
}

export type LeaveBalanceView = {
  type: LeaveTypeView
  availableMinutes: number
  pendingMinutes: number
  usedMinutesThisYear: number
}

export type LeaveRequestView = {
  id: string
  workerId: string
  workerName: string
  typeId: string
  typeName: string
  startDay: string
  endDay: string
  minutesPerDay: number
  minutes: number
  status: 'submitted' | 'approved' | 'rejected' | 'cancelled'
  reason: string | null
  submittedAt: Date
  decidedAt: Date | null
  decidedBy: string | null
  decisionReason: string | null
}

const asView = (t: typeof leaveTypes.$inferSelect): LeaveTypeView => ({
  id: t.id,
  key: t.key,
  name: t.name,
  paid: t.paid,
  accrualMethod: t.accrualMethod as LeaveTypeView['accrualMethod'],
  minutesPerYear: t.minutesPerYear,
  accrualRatePer10k: t.accrualRatePer10k,
  maxCarryOverMinutes: t.maxCarryOverMinutes,
  yearBasis: t.yearBasis as LeaveTypeView['yearBasis'],
})

const policyOf = (t: LeaveTypeView): LeavePolicy => ({
  key: t.key,
  accrualMethod: t.accrualMethod,
  minutesPerYear: t.minutesPerYear,
  accrualRatePer10k: t.accrualRatePer10k,
  maxCarryOverMinutes: t.maxCarryOverMinutes,
  yearBasis: t.yearBasis,
})

export async function listLeaveTypes(
  deps: Deps,
  _ctx: SessionContext,
  includeArchived = false,
): Promise<LeaveTypeView[]> {
  const rows = await deps.db
    .select()
    .from(leaveTypes)
    .where(includeArchived ? undefined : isNull(leaveTypes.archivedAt))
    .orderBy(leaveTypes.key)
  return rows.map(asView)
}

export async function upsertLeaveType(
  deps: Deps,
  ctx: SessionContext,
  input: LeaveTypeInput,
): Promise<LeaveTypeView> {
  if (!hasRole(ctx, 'admin')) throw new HttpError(403, 'FORBIDDEN')
  const now = deps.now()
  const values = {
    id: input.id ?? crypto.randomUUID(),
    key: input.key,
    name: input.name,
    paid: input.paid,
    accrualMethod: input.accrualMethod,
    minutesPerYear: input.minutesPerYear,
    accrualRatePer10k: input.accrualRatePer10k,
    maxCarryOverMinutes: input.maxCarryOverMinutes,
    yearBasis: input.yearBasis,
    createdAt: now,
    updatedAt: now,
  }
  const [row] = await deps.db
    .insert(leaveTypes)
    .values(values)
    .onConflictDoUpdate({ target: leaveTypes.key, set: { ...values, id: sql`${leaveTypes.id}` } }) // keep the existing id on update
    .returning()
  return asView(row!)
}

// ---- balances -----------------------------------------------------------

// asOfDay lets leaveReport snapshot balances at a period end instead of now.
async function leaveBalancesFor(
  deps: Deps,
  ctx: SessionContext,
  workerId: string,
  asOfDay = localDateOf(deps.now().getTime(), deps.tz),
): Promise<LeaveBalanceView[]> {
  const types = await listLeaveTypes(deps, ctx)
  const [worker] = await deps.db.select().from(workers).where(eq(workers.id, workerId)).limit(1)
  if (!worker) throw new HttpError(404, 'NOT_FOUND', 'workerId')
  const hireDay = localDateOf(worker.createdAt.getTime(), deps.tz)

  const requests = await deps.db
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.workerId, workerId),
        inArray(leaveRequests.status, ['submitted', 'approved']),
      ),
    )

  const balances: LeaveBalanceView[] = []
  for (const t of types) {
    const policy = policyOf(t)
    // bucket approved usage + pending per accrual year (by startDay)
    const years = accrualYears(policy, hireDay, asOfDay)
    const usedByYear = years.map(() => 0)
    let pendingMinutes = 0
    let usedMinutesThisYear = 0
    for (const r of requests) {
      if (r.typeId !== t.id) continue
      const mins = requestMinutes(r.startDay, r.endDay, r.minutesPerDay)
      if (r.status === 'submitted') {
        pendingMinutes += mins
        continue
      }
      const i = years.findIndex(
        (y, j) => r.startDay >= y.startDay && (j === years.length - 1 || r.startDay < years[j + 1]!.startDay),
      )
      if (i >= 0) usedByYear[i]! += mins
    }

    // worked minutes per year, only when the policy needs them
    const workedByYear = years.map(() => 0)
    if (policy.accrualMethod === 'per_hours_worked' && years.length > 0) {
      const rows = await deps.db
        .select({ startedAt: intervals.startedAt, endedAt: intervals.endedAt })
        .from(intervals)
        .where(and(eq(intervals.workerId, workerId), isNull(intervals.deletedAt)))
      for (const row of rows) {
        years.forEach((y, i) => {
          const ws = localDayBoundariesUtcMs(y.startDay, deps.tz).startMs
          const we = localDayBoundariesUtcMs(y.endDay, deps.tz).endMs
          const nextStart =
            i === years.length - 1
              ? Number.MAX_SAFE_INTEGER
              : localDayBoundariesUtcMs(years[i + 1]!.startDay, deps.tz).startMs
          const lo = Math.max(row.startedAt.getTime(), ws)
          const hi = Math.min(row.endedAt.getTime(), we, nextStart)
          if (hi > lo) workedByYear[i]! += Math.round((hi - lo) / 60_000)
        })
      }
    }

    if (years.length > 0) {
      usedMinutesThisYear = usedByYear[years.length - 1]!
    }
    const available =
      years.length === 0 ? 0 : computeAvailableMinutes(policy, hireDay, asOfDay, usedByYear, workedByYear)
    balances.push({ type: t, availableMinutes: available, pendingMinutes, usedMinutesThisYear })
  }
  return balances
}

export async function myLeave(
  deps: Deps,
  ctx: SessionContext,
): Promise<{ balances: LeaveBalanceView[]; requests: LeaveRequestView[] }> {
  if (!ctx.workerId) throw new HttpError(403, 'FORBIDDEN')
  const balances = await leaveBalancesFor(deps, ctx, ctx.workerId)
  const requests = await requestViewsFor(deps, ctx.workerId)
  return { balances, requests }
}

// ---- lifecycle ----------------------------------------------------------

const leaveEventRow = (
  requestId: string,
  kind: 'submit' | 'approve' | 'reject' | 'cancel',
  actorWorkerId: string,
  reason: string | null,
  at: Date,
) => ({
  id: crypto.randomUUID(),
  requestId,
  kind,
  actorWorkerId,
  reason,
  at,
})

// mirrors approvals.ts workerNames(): humanWorkers -> user name, else worker name
export async function workerDisplayName(deps: Deps, workerId: string): Promise<string> {
  const [row] = await deps.db
    .select({ userName: user.name, workerName: workers.name })
    .from(workers)
    .leftJoin(humanWorkers, eq(humanWorkers.workerId, workers.id))
    .leftJoin(user, eq(user.id, humanWorkers.userId))
    .where(eq(workers.id, workerId))
    .limit(1)
  return row?.userName ?? row?.workerName ?? '?'
}

async function workerDisplayNames(deps: Deps, workerIds: string[]): Promise<Map<string, string>> {
  const rows = await inChunks(workerIds, (chunk) =>
    deps.db
      .select({ id: workers.id, userName: user.name, workerName: workers.name })
      .from(workers)
      .leftJoin(humanWorkers, eq(humanWorkers.workerId, workers.id))
      .leftJoin(user, eq(user.id, humanWorkers.userId))
      .where(inArray(workers.id, chunk))
      .all(),
  )
  return new Map(rows.map((r) => [r.id, r.userName ?? r.workerName ?? '?']))
}

async function leaveTypeNames(deps: Deps): Promise<Map<string, string>> {
  const rows = await deps.db.select({ id: leaveTypes.id, name: leaveTypes.name }).from(leaveTypes).all()
  return new Map(rows.map((t) => [t.id, t.name]))
}

/** Views for many requests with two lookups in total, not three per request. */
async function toViews(deps: Deps, rows: (typeof leaveRequests.$inferSelect)[]): Promise<LeaveRequestView[]> {
  const [names, types] = await Promise.all([workerDisplayNames(deps, rows.map((r) => r.workerId)), leaveTypeNames(deps)])
  return rows.map((r) => ({ ...toViewShell(r), typeName: types.get(r.typeId) ?? '?', workerName: names.get(r.workerId) ?? '?' }))
}

async function requestViewById(deps: Deps, id: string): Promise<LeaveRequestView | null> {
  const [r] = await deps.db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).limit(1)
  if (!r) return null
  const [t] = await deps.db
    .select({ name: leaveTypes.name })
    .from(leaveTypes)
    .where(eq(leaveTypes.id, r.typeId))
    .limit(1)
  return { ...toViewShell(r), typeName: t?.name ?? '?', workerName: await workerDisplayName(deps, r.workerId) }
}

const LIVE_STATUSES: ('submitted' | 'approved')[] = ['submitted', 'approved']

const gatesOnBalance = (t: { minutesPerYear: number; accrualRatePer10k: number }) =>
  t.minutesPerYear > 0 || t.accrualRatePer10k > 0

// Inclusive-day overlap against this worker's submitted/approved leave, any type.
const overlappingLeaveQuery = (db: Db, workerId: string, startDay: string, endDay: string) =>
  db
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.workerId, workerId),
        inArray(leaveRequests.status, LIVE_STATUSES),
        lte(leaveRequests.startDay, endDay),
        gte(leaveRequests.endDay, startDay),
      ),
    )

async function assertNoLeaveOverlap(db: Db, workerId: string, startDay: string, endDay: string): Promise<void> {
  const [conflict] = await overlappingLeaveQuery(db, workerId, startDay, endDay).limit(1)
  if (conflict) throw new HttpError(409, 'LEAVE_OVERLAP', 'endDay', { conflictingId: conflict.id })
}

async function assertSubmitBalance(deps: Deps, ctx: SessionContext, workerId: string, typeId: string, minutes: number): Promise<void> {
  const balances = await leaveBalancesFor(deps, ctx, workerId)
  const b = balances.find((x) => x.type.id === typeId)
  const available = b?.availableMinutes ?? 0
  if (available - (b?.pendingMinutes ?? 0) - minutes < 0) {
    throw new HttpError(409, 'LEAVE_INSUFFICIENT_BALANCE', 'typeId', { availableMinutes: available })
  }
}

async function assertApproveBalance(deps: Deps, ctx: SessionContext, workerId: string, typeId: string, minutes: number): Promise<void> {
  const balances = await leaveBalancesFor(deps, ctx, workerId)
  const available = balances.find((x) => x.type.id === typeId)?.availableMinutes ?? 0
  if (available - minutes < 0) {
    throw new HttpError(409, 'LEAVE_INSUFFICIENT_BALANCE', 'typeId', { availableMinutes: available })
  }
}

// Balances are computed in JS, so the write can't re-check them. It checks this count instead. Requests are
// never deleted and approved rows never change status, so a count can only rise; read it before the balance.
const requestCountQuery = (db: Db, workerId: string, typeId: string, status?: 'approved') =>
  db
    .select({ n: count() })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.workerId, workerId),
        eq(leaveRequests.typeId, typeId),
        status ? eq(leaveRequests.status, status) : undefined,
      ),
    )

const unchangedCount = (query: ReturnType<typeof requestCountQuery>, seen: number) => sql`(${query}) = ${seen}`

// The event goes first, written only if the request is still submitted (and `guard` holds); the status
// change applies only if that event landed. Returns whether it did.
async function decide(
  db: Db,
  id: string,
  event: ReturnType<typeof leaveEventRow>,
  set: Partial<typeof leaveRequests.$inferInsert>,
  guard?: SQL,
): Promise<boolean> {
  await db.batch([
    insertIf(db, leaveEvents, event, existsRow(db, leaveRequests.id, id, eq(leaveRequests.status, 'submitted'), guard)),
    db.update(leaveRequests).set(set).where(and(eq(leaveRequests.id, id), existsRow(db, leaveEvents.id, event.id))),
  ])
  return !!(await db.select({ id: leaveEvents.id }).from(leaveEvents).where(eq(leaveEvents.id, event.id)).get())
}

export async function submitLeaveRequest(
  deps: Deps,
  ctx: SessionContext,
  input: LeaveRequestInput,
): Promise<LeaveRequestView> {
  const workerId = input.workerId ?? ctx.workerId
  if (!workerId) throw new HttpError(403, 'FORBIDDEN')
  await assertCanEditWorker(ctx, workerId)
  const { db } = deps
  const [type] = await db
    .select()
    .from(leaveTypes)
    .where(and(eq(leaveTypes.id, input.typeId), isNull(leaveTypes.archivedAt)))
    .limit(1)
  if (!type) throw new HttpError(404, 'LEAVE_TYPE_NOT_FOUND', 'typeId')
  // zod refines this; the service re-checks for direct callers (#25, like NOT_A_MONDAY)
  if (input.endDay < input.startDay) throw new HttpError(400, 'END_BEFORE_START', 'endDay')
  if (workdaysInclusive(input.startDay, input.endDay) === 0) throw new HttpError(400, 'LEAVE_NO_WORKDAYS', 'endDay')

  await assertNoLeaveOverlap(db, workerId, input.startDay, input.endDay)
  const minutes = requestMinutes(input.startDay, input.endDay, input.minutesPerDay)
  const gated = gatesOnBalance(type)
  const [seen] = await requestCountQuery(db, workerId, type.id)
  if (gated) await assertSubmitBalance(deps, ctx, workerId, type.id, minutes)

  const now = deps.now()
  const id = crypto.randomUUID()
  const row = {
    id,
    workerId,
    typeId: type.id,
    startDay: input.startDay,
    endDay: input.endDay,
    minutesPerDay: input.minutesPerDay,
    status: 'submitted' as const,
    reason: input.reason ?? null,
    submittedAt: now,
    submittedBy: ctx.workerId!,
  }
  await db.batch([
    insertIf(
      db,
      leaveRequests,
      row,
      and(
        notExists(overlappingLeaveQuery(db, workerId, input.startDay, input.endDay)),
        gated ? unchangedCount(requestCountQuery(db, workerId, type.id), seen!.n) : undefined,
      )!,
    ),
    insertIf(db, leaveEvents, leaveEventRow(id, 'submit', ctx.workerId!, input.reason ?? null, now), existsRow(db, leaveRequests.id, id)),
  ])
  const view = await requestViewById(deps, id)
  if (view) return view
  await assertNoLeaveOverlap(db, workerId, input.startDay, input.endDay)
  if (gated) await assertSubmitBalance(deps, ctx, workerId, type.id, minutes)
  throw new HttpError(409, 'EDIT_CONFLICT')
}

export async function cancelLeaveRequest(
  deps: Deps,
  ctx: SessionContext,
  input: CancelLeaveInput,
): Promise<LeaveRequestView> {
  const [r] = await deps.db.select().from(leaveRequests).where(eq(leaveRequests.id, input.id)).limit(1)
  if (!r) throw new HttpError(404, 'LEAVE_NOT_FOUND', 'id')
  // cancel is owner-or-admin — narrower than assertCanEditWorker (no supervisor cancel)
  if (r.workerId !== ctx.workerId && !hasRole(ctx, 'admin')) throw new HttpError(403, 'FORBIDDEN_TARGET', 'workerId')
  const now = deps.now()
  const landed = await decide(deps.db, input.id, leaveEventRow(input.id, 'cancel', ctx.workerId!, null, now), {
    status: 'cancelled',
    decidedAt: now,
    decidedBy: ctx.workerId!,
  })
  if (!landed) throw new HttpError(409, 'INVALID_TRANSITION')
  return (await requestViewById(deps, input.id))!
}

const assertModerator = (ctx: SessionContext) => {
  if (!hasRole(ctx, 'billing') && !hasRole(ctx, 'admin')) throw new HttpError(403, 'FORBIDDEN')
}

const assertNotOwnRequest = (ctx: SessionContext, workerId: string) => {
  if (ctx.workerId === workerId && !hasRole(ctx, 'admin')) throw new HttpError(409, 'SELF_APPROVAL')
}

export async function approveLeaveRequest(
  deps: Deps,
  ctx: SessionContext,
  input: ApproveLeaveInput,
): Promise<LeaveRequestView> {
  assertModerator(ctx)
  const { db } = deps
  const [r] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, input.id)).limit(1)
  if (!r) throw new HttpError(404, 'LEAVE_NOT_FOUND', 'id')
  assertNotOwnRequest(ctx, r.workerId)
  // re-check the balance at decision time — other requests may have been approved since submit
  const [type] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, r.typeId)).limit(1)
  const minutes = requestMinutes(r.startDay, r.endDay, r.minutesPerDay)
  const gated = !!type && gatesOnBalance(type)
  const [seen] = await requestCountQuery(db, r.workerId, r.typeId, 'approved')
  if (gated) await assertApproveBalance(deps, ctx, r.workerId, r.typeId, minutes)
  const now = deps.now()
  const landed = await decide(
    db,
    input.id,
    leaveEventRow(input.id, 'approve', ctx.workerId!, input.comment ?? null, now),
    { status: 'approved', decidedAt: now, decidedBy: ctx.workerId!, decisionReason: input.comment ?? null },
    gated ? unchangedCount(requestCountQuery(db, r.workerId, r.typeId, 'approved'), seen!.n) : undefined,
  )
  if (!landed) {
    const [current] = await db.select({ status: leaveRequests.status }).from(leaveRequests).where(eq(leaveRequests.id, input.id)).limit(1)
    if (current?.status !== 'submitted') throw new HttpError(409, 'INVALID_TRANSITION')
    if (gated) await assertApproveBalance(deps, ctx, r.workerId, r.typeId, minutes)
    throw new HttpError(409, 'EDIT_CONFLICT')
  }
  return (await requestViewById(deps, input.id))!
}

export async function rejectLeaveRequest(
  deps: Deps,
  ctx: SessionContext,
  input: RejectLeaveInput,
): Promise<LeaveRequestView> {
  assertModerator(ctx)
  const [r] = await deps.db.select().from(leaveRequests).where(eq(leaveRequests.id, input.id)).limit(1)
  if (!r) throw new HttpError(404, 'LEAVE_NOT_FOUND', 'id')
  assertNotOwnRequest(ctx, r.workerId)
  const now = deps.now()
  const landed = await decide(deps.db, input.id, leaveEventRow(input.id, 'reject', ctx.workerId!, input.reason, now), {
    status: 'rejected',
    decidedAt: now,
    decidedBy: ctx.workerId!,
    decisionReason: input.reason,
  })
  if (!landed) throw new HttpError(409, 'INVALID_TRANSITION')
  return (await requestViewById(deps, input.id))!
}

export async function leaveQueue(deps: Deps, ctx: SessionContext): Promise<LeaveRequestView[]> {
  assertModerator(ctx)
  const rows = await deps.db
    .select()
    .from(leaveRequests)
    .where(eq(leaveRequests.status, 'submitted'))
    .orderBy(asc(leaveRequests.submittedAt))
  return toViews(deps, rows)
}

export type LeaveReportView = {
  workerId: string
  workerName: string
  typeId: string
  typeName: string
  takenMinutes: number
  requests: number
  pendingMinutes: number
  balanceMinutes: number
}

export async function leaveReport(
  deps: Deps,
  ctx: SessionContext,
  input: { from: string; to: string },
): Promise<LeaveReportView[]> {
  assertModerator(ctx)
  const all = await deps.db
    .select()
    .from(leaveRequests)
    .where(and(gte(leaveRequests.startDay, input.from), lte(leaveRequests.startDay, input.to)))
  const groups = new Map<
    string,
    {
      workerId: string
      workerName: string
      typeId: string
      typeName: string
      takenMinutes: number
      requests: number
      pendingMinutes: number
    }
  >()
  const live = all.filter((r) => r.status === 'approved' || r.status === 'submitted')
  const [names, types] = await Promise.all([workerDisplayNames(deps, live.map((r) => r.workerId)), leaveTypeNames(deps)])
  for (const r of live) {
    const key = `${r.workerId}|${r.typeId}`
    const g =
      groups.get(key) ??
      {
        workerId: r.workerId,
        workerName: names.get(r.workerId) ?? '?',
        typeId: r.typeId,
        typeName: types.get(r.typeId) ?? '?',
        takenMinutes: 0,
        requests: 0,
        pendingMinutes: 0,
      }
    const mins = requestMinutes(r.startDay, r.endDay, r.minutesPerDay)
    if (r.status === 'approved') {
      g.takenMinutes += mins
      g.requests += 1
    } else {
      g.pendingMinutes += mins
    }
    groups.set(key, g)
  }
  // balance snapshot at the period end, not "now" — reports describe the period; once per worker, not per type
  const balancesByWorker = new Map<string, LeaveBalanceView[]>()
  for (const workerId of new Set([...groups.values()].map((g) => g.workerId))) {
    balancesByWorker.set(workerId, await leaveBalancesFor(deps, ctx, workerId, input.to))
  }
  const out: LeaveReportView[] = []
  for (const g of groups.values()) {
    const b = balancesByWorker.get(g.workerId)!.find((x) => x.type.id === g.typeId)
    out.push({ ...g, balanceMinutes: b?.availableMinutes ?? 0 })
  }
  return out
}

// shared view builder — B2 extends this file with the lifecycle functions
async function requestViewsFor(deps: Deps, workerId: string): Promise<LeaveRequestView[]> {
  const rows = await deps.db
    .select()
    .from(leaveRequests)
    .where(eq(leaveRequests.workerId, workerId))
    .orderBy(desc(leaveRequests.submittedAt))
  return toViews(deps, rows)
}

function toViewShell(
  r: typeof leaveRequests.$inferSelect,
): Omit<LeaveRequestView, 'workerName' | 'typeName'> {
  return {
    id: r.id,
    workerId: r.workerId,
    typeId: r.typeId,
    startDay: r.startDay,
    endDay: r.endDay,
    minutesPerDay: r.minutesPerDay,
    minutes: requestMinutes(r.startDay, r.endDay, r.minutesPerDay),
    status: r.status as LeaveRequestView['status'],
    reason: r.reason,
    submittedAt: r.submittedAt,
    decidedAt: r.decidedAt,
    decidedBy: r.decidedBy,
    decisionReason: r.decisionReason,
  }
}

export type LeaveExportRow = {
  workerName: string
  typeName: string
  startDay: string
  endDay: string
  minutes: number
  status: LeaveRequestView['status']
  decidedBy: string | null
}

export async function leaveExportRows(
  deps: Deps,
  ctx: SessionContext,
  input: { from: string; to: string },
): Promise<LeaveExportRow[]> {
  if (!hasRole(ctx, 'billing')) throw new HttpError(403, 'FORBIDDEN')
  const rows = await deps.db
    .select({
      workerId: leaveRequests.workerId,
      typeId: leaveRequests.typeId,
      startDay: leaveRequests.startDay,
      endDay: leaveRequests.endDay,
      minutesPerDay: leaveRequests.minutesPerDay,
      status: leaveRequests.status,
      decidedById: leaveRequests.decidedBy,
    })
    .from(leaveRequests)
    .where(and(gte(leaveRequests.startDay, input.from), lte(leaveRequests.startDay, input.to)))
    .all()
  const names = await workerDisplayNames(deps, rows.flatMap((r) => [r.workerId, r.decidedById].filter((x): x is string => !!x)))
  const typeNames = await leaveTypeNames(deps)
  return rows.map((r) => ({
    workerName: names.get(r.workerId) ?? '?',
    typeName: typeNames.get(r.typeId) ?? '?',
      startDay: r.startDay,
      endDay: r.endDay,
      minutes: requestMinutes(r.startDay, r.endDay, r.minutesPerDay),
    status: r.status,
    decidedBy: r.decidedById ? (names.get(r.decidedById) ?? '?') : null,
  }))
}
