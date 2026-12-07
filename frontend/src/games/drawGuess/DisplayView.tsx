import { useEffect, useRef } from 'react'
import { teamById } from '../../components/TeamChip'
import { useTicker, type Live } from '../../lib/live'
import { sfx } from '../../lib/sfx'
import type { Team } from '../../types'
import type { DisplayViewProps } from '../types'
import { fmtElapsed, fmtSeconds, STATUS_TEXT, type DGPublic, type DGQuestion, type DGTeam } from './types'
import { DrawRules } from './DrawRules'

/** Projector. Never shows the word before the reveal (guessers can see the screen). */
export function DrawGuessDisplay({ state, game, live }: DisplayViewProps<DGPublic>) {
  const q = game?.question ?? null
  useSoundCues(q)
  if (!q)
    return (
      <div className="flex flex-col items-center gap-[1.5vw] text-center">
        <div className="text-[5vw] leading-none">✏️</div>
        <div className="text-[4.5vw] font-black leading-tight">你畫我猜</div>
        <ul className="space-y-[0.5vw] text-[1.9vw] text-slate-300">
          <li>隊友輪流畫，猜題者看不到題目，用手機輸入答案</li>
          <li>越少次、越快猜中，分數越高</li>
        </ul>
        <DrawRules className="rounded-2xl bg-amber-900/40 px-[2vw] py-[1.2vw] text-[2vw] text-amber-100" />
      </div>
    )
  return <QuestionView q={q} teams={state.teams} live={live} />
}

function QuestionView({ q, teams, live }: { q: DGQuestion; teams: Team[]; live: Live }) {
  const revealed = q.status === 'revealed'
  const cols = q.teams.length <= 2 ? 'grid-cols-2' : q.teams.length === 3 ? 'grid-cols-3' : 'grid-cols-4'
  return (
    <div className={`flex w-full flex-col items-center ${revealed ? 'gap-[1.2vw]' : 'gap-[2vw]'}`}>
      <div className="flex items-baseline gap-[2vw]">
        <span className="text-[3vw] font-black text-slate-300">第 {q.number} 題</span>
        {q.status === 'ready' && <span className="text-[2.4vw] font-bold text-amber-300">準備中・猜題者請就位</span>}
        {q.status === 'active' && <Timer q={q} live={live} />}
        {revealed && (
          <span className="animate-pop">
            <span className="mr-[1vw] text-[2vw] text-slate-400">答案</span>
            <span className="text-[5vw] font-black leading-none">{q.word}</span>
          </span>
        )}
      </div>
      {q.status === 'ready' && (
        <DrawRules className="rounded-2xl bg-amber-900/40 px-[2vw] py-[1vw] text-[1.6vw] text-amber-100" />
      )}
      <div className={`grid w-full gap-[1.5vw] ${cols}`}>
        {q.teams.map((t) => (
          <TeamCard key={t.team_id} t={t} team={teamById(teams, t.team_id)} q={q} />
        ))}
      </div>
    </div>
  )
}

function Timer({ q, live }: { q: DGQuestion; live: Live }) {
  useTicker(250)
  const now = live.clock.serverNow() // server clock: this laptop's own clock may be off
  const started = q.started_at_ms ?? now
  if (q.ends_at_ms) {
    const left = q.ends_at_ms - now
    return (
      <span className={`font-mono text-[3vw] font-black tabular-nums ${left <= 10_000 ? 'text-rose-400' : 'text-white'}`}>
        {left > 0 ? fmtElapsed(left + 999) : '時間到！'}
      </span>
    )
  }
  return <span className="font-mono text-[3vw] font-black tabular-nums">{fmtElapsed(now - started)}</span>
}

function TeamCard({ t, team, q }: { t: DGTeam; team?: Team | null; q: DGQuestion }) {
  const revealed = q.status === 'revealed'
  const dim = t.status === 'dq' || t.status === 'out' || t.status === 'absent'
  return (
    <div className={`overflow-hidden rounded-[1.2vw] bg-slate-800/80 shadow-xl ${t.status === 'correct' ? 'ring-[0.3vw] ring-emerald-400' : ''}`}>
      <div className={`px-[1.2vw] font-black text-white ${revealed ? 'py-[0.3vw] text-[2vw]' : 'py-[0.6vw] text-[2.4vw]'}`} style={{ backgroundColor: team?.color ?? '#475569' }}>
        {team?.name ?? '?'}
      </div>
      <div className={`p-[1.2vw] ${revealed ? 'space-y-[0.3vw]' : 'space-y-[0.6vw]'} ${dim ? 'opacity-60' : ''}`}>
        <div className="text-[1.5vw] text-slate-300">
          猜題者 <span className="font-bold text-white">{t.guesser_name ?? '—'}</span>
        </div>
        <Dots t={t} max={q.max_attempts} />
        <div className={`text-[2.2vw] font-black ${statusColor(t)}`}>
          {t.status === 'correct'
            ? t.held
              ? '✔ 答對！'
              : `✔ 第 ${t.rank} 名`
            : t.status === 'dq'
              ? '🚫 DQ'
              : q.status === 'ready'
                ? '準備中'
                : revealed && (t.status === 'guessing' || t.status === 'pending')
                  ? '沒有猜中'
                  : STATUS_TEXT[t.status]}
        </div>
        {t.status === 'correct' && (
          <div className="text-[1.5vw] text-slate-300">
            第 {t.attempt_no} 次猜中・{fmtSeconds(t.correct_after_ms)}
            {t.held ? (
              <div className="text-[1.4vw] font-bold text-amber-300">⏳ 等其他答案判定完，再公布名次與分數</div>
            ) : (
              <div className="text-[2vw] font-black text-emerald-300">
                +{t.points}
                {t.bonus > 0 && <span className="ml-[0.6vw] text-amber-300">速度 +{t.bonus}</span>}
              </div>
            )}
          </div>
        )}
        {revealed && t.attempts.length > 0 && (
          <ol className="text-[1.3vw] leading-snug">
            {t.attempts.map((a, i) => (
              <li key={i} className={a.verdict === 'correct' ? 'text-emerald-300' : a.verdict === 'wrong' ? 'text-rose-300 line-through' : 'text-slate-300'}>
                {i + 1}. {a.text}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

function Dots({ t, max }: { t: DGTeam; max: number }) {
  const cells = Array.from({ length: Math.max(max, t.attempts.length) }, (_, i) => t.attempts[i])
  return (
    <div className="flex gap-[0.5vw]">
      {cells.map((a, i) => (
        <span
          key={i}
          className={`flex h-[2.6vw] w-[2.6vw] items-center justify-center rounded-full text-[1.6vw] font-black ${
            !a ? 'border-[0.2vw] border-slate-600' : a.verdict === 'correct' ? 'bg-emerald-500' : a.verdict === 'wrong' ? 'bg-rose-500' : 'animate-pulse bg-amber-400 text-slate-900'
          }`}
        >
          {a ? (a.verdict === 'correct' ? '✔' : a.verdict === 'wrong' ? '✘' : '?') : ''}
        </span>
      ))}
    </div>
  )
}

function statusColor(t: DGTeam) {
  return t.status === 'correct'
    ? 'text-emerald-300'
    : t.status === 'pending'
      ? 'text-amber-300'
      : t.status === 'dq' || t.status === 'out'
        ? 'text-rose-300'
        : 'text-slate-200'
}

function useSoundCues(q: DGQuestion | null) {
  const prev = useRef<{ id: number; status: string; correct: number; wrong: number } | null>(null)
  useEffect(() => {
    if (!q) return
    const correct = q.teams.filter((t) => t.status === 'correct').length
    const wrong = q.teams.reduce((n, t) => n + t.attempts.filter((a) => a.verdict === 'wrong').length, 0)
    const p = prev.current
    prev.current = { id: q.id, status: q.status, correct, wrong }
    if (!p || p.id !== q.id) return
    if (q.status === 'active' && p.status === 'ready') sfx.open()
    else if (correct > p.correct) sfx.correct()
    else if (wrong > p.wrong) sfx.wrong()
  }, [q])
}
