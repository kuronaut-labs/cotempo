import { createFileRoute, redirect } from '@tanstack/react-router'

// Stub until the My week page lands (redesign wave 4); the nav link needs a target now.
export const Route = createFileRoute('/_app/week')({
  beforeLoad: () => {
    throw redirect({ to: '/approvals', search: { show: 'mine' } })
  },
})
