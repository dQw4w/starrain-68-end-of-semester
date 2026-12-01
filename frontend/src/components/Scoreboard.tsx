import { useEffect, useRef, useState } from 'react'
import type { GameInfo, Team } from '../types'

/** Number that briefly flashes + shows the delta when it changes. */
function AnimatedScore({ value, className = '' }: { value: number; className?: string }) {
  const prev = useRef(value)
  const [delta, setDelta] = useState<number | null>(null)
  useEffect(() => {
    if (value !== prev.current) {
      setDelta(value - prev.current)
      prev.current = value
      const t = window.setTimeout(() => setDelta(null), 2500)
      return () => window.clearTimeout(t)
    }
  }, [value])
  return (
    <span className={`relative tabular-nums ${className}`}>
      {value}
      {delta !== null && (
        <span
          key={value}
          className={`absolute -top-4 left-full ml-1 animate-pop text-[0.45em] font-black ${delta > 0 ? 'text-emerald-300' : 'text-rose-300'}`}
        >
          {delta > 0 ? `+${delta}` : delta}
        </span>
      )}
    </span>
  )
}

export function rankTeams(teams: Team[]) {
  return [...teams].sort((a, b) => b.score - a.score || a.sort_order - b.sort_order)
}

/** Projector header bar: every team with its score (or, given `breakdown`, each game's score). */
export function ScoreBar({ teams, highlightId, breakdown }: { teams: Team[]; highlightId?: number | null; breakdown?: { key: string; label: string }[] }) {
  if (!teams.length) return null
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${Math.min(teams.length, 8)}, minmax(0, 1fr))` }}>
      {teams.map((t) => (
        <div
          key={t.id}
          className={`rounded-2xl px-4 py-2 text-white shadow-lg transition ${highlightId === t.id ? 'ring-4 ring-white scale-105' : ''}`}
          style={{ backgroundColor: t.color }}
        >
          <div className="truncate text-[1.6vw] font-bold leading-tight opacity-90">{t.name}</div>
          {breakdown ? (
            <div className="flex flex-wrap gap-x-[1vw] text-[2vw] font-black leading-tight">
              {breakdown.map((b) => (
                <span key={b.key}>
                  <span className="mr-[0.3vw] text-[1.3vw] font-normal opacity-80">{b.label}</span>
                  <AnimatedScore value={t.scores_by_game[b.key] ?? 0} />
                </span>
              ))}
            </div>
          ) : (
            <AnimatedScore value={t.score} className="text-[3.4vw] font-black leading-none" />
          )}
        </div>
      ))}
    </div>
  )
}

/** Ranked table with per-game breakdown (lobby / final results / admin). */
export function ScoreTable({ teams, games, large = false, separate = false }: { teams: Team[]; games: GameInfo[]; large?: boolean; separate?: boolean }) {
  // Separate scoring: no grand total to rank by; every game is its own column.
  const ranked = separate ? [...teams].sort((a, b) => a.sort_order - b.sort_order) : rankTeams(teams)
  const keys = [...games.map((g) => g.key), 'manual'].filter((k) => (separate && k !== 'manual') || teams.some((t) => t.scores_by_game[k]))
  const title = (k: string) => games.find((g) => g.key === k)?.title ?? (k === 'manual' ? (separate ? '未分配的調整' : '調整') : k)
  return (
    <table className={`w-full ${large ? 'text-[2vw]' : 'text-sm'}`}>
      <thead>
        <tr className="text-left text-slate-400">
          <th className="py-1 pr-2">#</th>
          <th className="py-1 pr-2">隊伍</th>
          {keys.map((k) => (
            <th key={k} className="py-1 pr-2 text-right font-normal">
              {title(k)}
            </th>
          ))}
          {!separate && <th className="py-1 text-right">總分</th>}
        </tr>
      </thead>
      <tbody>
        {ranked.map((t, i) => (
          <tr key={t.id} className="border-t border-slate-700/60">
            <td className="py-1 pr-2 text-slate-400">{separate ? '' : i + 1}</td>
            <td className="py-1 pr-2">
              <span className="mr-2 inline-block h-3 w-3 rounded-full align-middle" style={{ backgroundColor: t.color }} />
              <span className="font-bold">{t.name}</span>
            </td>
            {keys.map((k) => (
              <td key={k} className="py-1 pr-2 text-right tabular-nums text-slate-300">
                {t.scores_by_game[k] ?? 0}
              </td>
            ))}
            {!separate && <td className="py-1 text-right font-black tabular-nums">{t.score}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
