import { useEffect, useState } from 'react'
import { ConnDot } from '../components/ConnDot'
import { JoinQR, joinUrl, joinUrlIsLocal, TeamQR, teamJoinUrl } from '../components/JoinQR'
import { Podium } from '../components/Podium'
import { ScoreBar } from '../components/Scoreboard'
import { isPodium, podiumGame, scoreView } from '../lib/scoreView'
import { GAME_FRONTENDS } from '../games/registry'
import { useLive } from '../lib/live'
import { sfx } from '../lib/sfx'
import type { PublicState } from '../types'

/** The projector screen. Read-only; the admin drives everything. */
export default function DisplayPage() {
  const live = useLive('display', null)
  const [armed, setArmed] = useState(false)
  const state = live.state

  useEffect(
    () =>
      live.subscribe((msg) => {
        if (msg.type === 'display_cmd' && msg.action === 'reload') location.reload()
      }),
    [live],
  )

  const arm = () => {
    sfx.unlock()
    document.documentElement.requestFullscreen?.().catch(() => {})
    setArmed(true)
  }

  const game = state?.active_game ? GAME_FRONTENDS[state.active_game] : undefined
  const view = state ? scoreView(state) : null
  const podium = isPodium(state?.active_game)
  const podiumKey = podiumGame(state?.active_game)
  const breakdown = view?.perGame ? state!.games.map((g) => ({ key: g.key, label: GAME_FRONTENDS[g.key]?.emoji ?? g.title })) : undefined
  return (
    <div className="flex h-full flex-col overflow-hidden bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-[1.5vw]">
      {!armed && (
        <button onClick={arm} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/80 text-white">
          <span className="text-[6vw]">📽️</span>
          <span className="text-[3vw] font-black">點一下開始投影</span>
          <span className="text-[1.5vw] text-slate-400">（啟用聲音與全螢幕；之後由主持人操作）</span>
        </button>
      )}
      <header className="mb-[1.5vw] flex items-start gap-[2vw]">
        <div className="shrink-0">
          <div className="text-[2.2vw] font-black leading-tight">{state?.event_title ?? '…'}</div>
          <div className="text-[1.4vw] text-slate-400">{game ? `${game.emoji} ${game.title}` : ''}</div>
        </div>
        <div className="flex-1">{state && view && !podium && <ScoreBar teams={view.teams} breakdown={breakdown} />}</div>
      </header>
      <main className="flex flex-1 items-center justify-center overflow-hidden">
        {!state ? (
          <div className="text-[2vw] text-slate-400">連線中…</div>
        ) : podium ? (
          <Podium
            teams={view!.teams}
            title={podiumKey ? `🏆 ${GAME_FRONTENDS[podiumKey]?.title ?? podiumKey} 排名` : '🏆 最終排名'}
          />
        ) : game ? (
          <game.DisplayView state={state} game={state.game} live={live} />
        ) : (
          <Lobby state={state} />
        )}
      </main>
      <footer className="flex justify-between pt-2 text-slate-500">
        <ConnDot connected={live.connected} />
        <span className="text-[1vw]">加入遊戲：{joinUrl(state?.join_url).replace(/^https?:\/\//, '')}</span>
      </footer>
    </div>
  )
}

function Lobby({ state }: { state: PublicState }) {
  const teams = state.teams
  if (!teams.length)
    return (
      <div className="flex flex-col items-center gap-[1vw]">
        <div className="text-[2.6vw] font-black">掃描加入 👇</div>
        <JoinQR url={joinUrl(state.join_url)} size={Math.round(window.innerWidth * 0.2)} />
        <div className="text-[2vw] text-slate-400">等待主持人建立隊伍…</div>
      </div>
    )
  // One QR per team: scanning it joins that team directly.
  const cols = Math.min(teams.length, teams.length <= 4 ? 4 : Math.ceil(teams.length / 2))
  const rows = Math.ceil(teams.length / cols)
  const size = Math.round(Math.min((window.innerWidth * 0.8) / cols - 60, (window.innerHeight * 0.62) / rows - 110))
  const local = joinUrlIsLocal(joinUrl(state.join_url))
  return (
    <div className="flex w-full flex-col items-center gap-[1.5vw]">
      <div className="text-[2.6vw] font-black">掃描「你們隊」的 QR code 加入 👇</div>
      <div className="grid gap-[2vw]" style={{ gridTemplateColumns: `repeat(${cols}, auto)` }}>
        {teams.map((t) => (
          <TeamQR key={t.id} url={teamJoinUrl(state.join_url, t.id)} name={t.name} color={t.color} size={Math.max(120, size)} sub={`${t.player_count} 人`} />
        ))}
      </div>
      {local && <div className="text-[1.3vw] text-amber-300">⚠️ 手機無法開啟 localhost，請到主持人「總覽」設定加入網址</div>}
    </div>
  )
}
