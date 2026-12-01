import type { Team } from '../types'
import { rankTeams } from './Scoreboard'

/** Final-results screen: top three on a podium, the rest listed below. */
export function Podium({ teams, title = '🏆 最終排名' }: { teams: Team[]; title?: string }) {
  const ranked = rankTeams(teams)
  const top = ranked.slice(0, 3)
  const rest = ranked.slice(3)
  // Visual order: 2nd, 1st, 3rd
  const order = [top[1], top[0], top[2]].filter(Boolean) as Team[]
  const height = (t: Team) => (t === top[0] ? '17vw' : t === top[1] ? '12vw' : '8vw')
  const medal = (t: Team) => (t === top[0] ? '🥇' : t === top[1] ? '🥈' : '🥉')
  return (
    <div className="flex w-full flex-col items-center gap-[1.5vw]">
      <div className="text-[3.4vw] font-black">{title}</div>
      <div className="flex items-end justify-center gap-[2vw]">
        {order.map((t, i) => (
          <div key={t.id} className="flex w-[20vw] flex-col items-center" style={{ animation: `pop .6s ${0.4 + i * 0.5}s both cubic-bezier(.2,1.4,.4,1)` }}>
            <div className="text-[3.4vw]">{medal(t)}</div>
            <div className="truncate text-[2.4vw] font-black">{t.name}</div>
            <div className="text-[2.4vw] font-bold tabular-nums">{t.score}</div>
            <div className="mt-2 w-full rounded-t-2xl" style={{ height: height(t), backgroundColor: t.color }} />
          </div>
        ))}
      </div>
      {rest.length > 0 && (
        <div className="flex flex-wrap justify-center gap-[2vw] text-[1.8vw] text-slate-300">
          {rest.map((t, i) => (
            <span key={t.id}>
              {i + 4}. {t.name} <b className="tabular-nums">{t.score}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
