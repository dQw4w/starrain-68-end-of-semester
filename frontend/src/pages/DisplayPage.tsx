import { useEffect, useState } from 'react'
import { ConnDot } from '../components/ConnDot'
import { JoinQR, joinUrl } from '../components/JoinQR'
import { Podium } from '../components/Podium'
import { ScoreBar, ScoreTable } from '../components/Scoreboard'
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
        <div className="flex-1">{state && state.active_game !== '__podium' && <ScoreBar teams={state.teams} />}</div>
      </header>
      <main className="flex flex-1 items-center justify-center overflow-hidden">
        {!state ? (
          <div className="text-[2vw] text-slate-400">連線中…</div>
        ) : state.active_game === '__podium' ? (
          <Podium teams={state.teams} />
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
  const hasScores = state.teams.some((t) => t.score !== 0)
  return (
    <div className="grid w-full grid-cols-[auto_1fr] items-center gap-[4vw] px-[4vw]">
      <div className="flex flex-col items-center gap-[1vw]">
        <div className="text-[2.6vw] font-black">掃描加入 👇</div>
        <JoinQR url={joinUrl(state.join_url)} size={Math.round(window.innerWidth * 0.2)} />
      </div>
      <div>
        {hasScores ? (
          <ScoreTable teams={state.teams} games={state.games} large />
        ) : (
          <div className="grid grid-cols-2 gap-[1.5vw]">
            {state.teams.map((t) => (
              <div key={t.id} className="rounded-2xl p-[1.5vw] text-white" style={{ backgroundColor: t.color }}>
                <div className="text-[2.6vw] font-black">{t.name}</div>
                <div className="text-[1.6vw] opacity-90">{t.player_count} 人</div>
              </div>
            ))}
            {!state.teams.length && <div className="text-[2vw] text-slate-400">等待主持人建立隊伍…</div>}
          </div>
        )}
      </div>
    </div>
  )
}
