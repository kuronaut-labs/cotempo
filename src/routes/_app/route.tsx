import { createFileRoute, Link, Outlet, redirect, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Clock, ChartBar, ShieldCheck, Gear, Logout, CalendarDays, Users, Buildings, Folder, Calendar, More } from 'reicon-react'
import { authClient } from '~/lib/auth-client'
import { getSessionCtxFn, getSessionFn } from '~/server/fns/auth'
import { listPendingWeeksFn } from '~/server/fns/approvals'

export const Route = createFileRoute('/_app')({
  beforeLoad: async () => {
    const [session, ctx] = await Promise.all([getSessionFn(), getSessionCtxFn()])
    if (!session) throw redirect({ to: '/login' })
    return { session, ctx }
  },
  component: AppLayout,
})

const canApprove = (roles: string[] | undefined) => !!roles && (roles.includes('billing') || roles.includes('admin'))

function AppLayout() {
  const { session, ctx } = Route.useRouteContext()
  const approver = canApprove(ctx?.roles)
  const isAdmin = !!ctx?.roles.includes('admin')
  const pendingCount = usePendingCount(approver, ctx?.userId ?? session.email)

  // Until the My week page lands (wave 4) it lives at /approvals?show=mine. Operators only have
  // that view, so their whole /approvals page is My week. Approvals stays inactive on show=mine.
  const myWeek = approver ? ({ to: '/approvals', search: { show: 'mine' } } as const) : ({ to: '/approvals' } as const)
  const approvalsActive = { explicitUndefined: true } as const

  return (
    <div className="app-shell">
      <nav className="app-nav" aria-label="Main">
        <Link to="/today" activeProps={{ className: 'active' }}>
          <Clock size={15} /> Today
        </Link>
        <Link {...myWeek} activeProps={{ className: 'active' }}>
          <Calendar size={15} /> My week
        </Link>
        {approver && (
          <Link to="/approvals" search={{ show: undefined }} activeOptions={approvalsActive} activeProps={{ className: 'active' }}>
            <ShieldCheck size={15} /> Approvals <PendingBadge count={pendingCount} />
          </Link>
        )}
        <Link to="/reports" activeProps={{ className: 'active' }}>
          <ChartBar size={15} /> Reports
        </Link>
        <span className="nav-spacer" />
        <AccountMenu className="nav-menu" label={session.name} isAdmin={isAdmin}>
          {session.name}
        </AccountMenu>
      </nav>
      <Outlet />
      <nav className="tab-bar" aria-label="Main">
        <Link to="/today" className="tab-bar-item" activeProps={{ className: 'active' }}>
          <Clock size={22} /> Today
        </Link>
        <Link {...myWeek} className="tab-bar-item" activeProps={{ className: 'active' }}>
          <Calendar size={22} /> My week
        </Link>
        {approver && (
          <Link to="/approvals" search={{ show: undefined }} activeOptions={approvalsActive} className="tab-bar-item" activeProps={{ className: 'active' }}>
            <span className="tab-bar-icon">
              <ShieldCheck size={22} />
              <PendingBadge count={pendingCount} />
            </span>
            Approvals
          </Link>
        )}
        <AccountMenu className="tab-bar-more" label="More" isAdmin={isAdmin} withReports>
          <More size={22} /> More
        </AccountMenu>
      </nav>
    </div>
  )
}

// listPendingWeeks computes red flags per week, so the badge reuses the approvals page's queue
// when it is loaded and otherwise refetches at most once a minute per user.
function usePendingCount(approver: boolean, userId: string): number | null {
  const queueLength = useRouterState({
    select: (s) => (s.matches.find((m) => m.routeId === '/_app/approvals')?.loaderData as { queue?: unknown[] } | undefined)?.queue?.length,
  })
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [cached, setCached] = useState<{ userId: string; count: number; at: number } | null>(null)

  useEffect(() => {
    if (!approver) return
    if (queueLength !== undefined) {
      setCached({ userId, count: queueLength, at: Date.now() })
      return
    }
    if (cached && cached.userId === userId && Date.now() - cached.at < 60_000) return
    let live = true
    // The badge is a hint; a failed count just leaves it off.
    listPendingWeeksFn()
      .then((weeks) => live && setCached({ userId, count: weeks.length, at: Date.now() }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [approver, userId, pathname, queueLength, cached])

  if (!approver) return null
  if (queueLength !== undefined) return queueLength
  return cached?.userId === userId ? cached.count : null
}

function PendingBadge({ count }: { count: number | null }) {
  if (!count) return null
  return (
    <span className="nav-badge" aria-label={`${count} waiting`}>
      {count}
    </span>
  )
}

// Desktop account menu and the phone "More" tab share this list, so every page stays two clicks away.
// The phone tab bar has no Reports tab, so More carries it.
function AccountMenu({
  className,
  label,
  isAdmin,
  withReports = false,
  children,
}: {
  className: string
  label: string
  isAdmin: boolean
  withReports?: boolean
  children: ReactNode
}) {
  const navigate = useNavigate()
  const router = useRouter()
  const ref = useRef<HTMLDetailsElement>(null)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const close = () => {
    ref.current?.removeAttribute('open')
  }

  // <details> has no light dismiss: close on route change, outside press and Escape.
  useEffect(() => close(), [pathname])
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && ref.current?.open) {
        close()
        ref.current.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  return (
    <details className={className} ref={ref}>
      <summary aria-label={`${label} menu`}>{children}</summary>
      <div className="menu-list" onClick={close}>
        {withReports && (
          <Link to="/reports" activeProps={{ className: 'active' }}>
            <ChartBar size={15} /> Reports
          </Link>
        )}
        <Link to="/clients" activeProps={{ className: 'active' }}>
          <Buildings size={15} /> Clients
        </Link>
        <Link to="/projects" activeProps={{ className: 'active' }}>
          <Folder size={15} /> Projects
        </Link>
        <Link to="/team" activeProps={{ className: 'active' }}>
          <Users size={15} /> Team
        </Link>
        <Link to="/leave" activeProps={{ className: 'active' }}>
          <CalendarDays size={15} /> Leave
        </Link>
        {isAdmin && (
          <Link to="/admin/jobs" activeProps={{ className: 'active' }}>
            <Gear size={15} /> Admin
          </Link>
        )}
        <button
          type="button"
          className="menu-signout"
          onClick={async () => {
            await authClient.signOut()
            // Drop cached loader data so the next user never sees this user's numbers.
            await router.invalidate()
            navigate({ to: '/login' })
          }}
        >
          <Logout size={15} /> Sign out
        </button>
      </div>
    </details>
  )
}
