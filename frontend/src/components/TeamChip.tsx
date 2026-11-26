import type { Team } from '../types'

export function TeamChip({ team, className = '', children }: { team?: Pick<Team, 'name' | 'color'> | null; className?: string; children?: React.ReactNode }) {
  if (!team) return <span className={`text-slate-400 ${className}`}>—</span>
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-bold text-white ${className}`}
      style={{ backgroundColor: team.color }}
    >
      {team.name}
      {children}
    </span>
  )
}

export function teamById(teams: Team[] | undefined, id: number | null | undefined) {
  return teams?.find((t) => t.id === id) ?? null
}
