import { useEffect, useState } from 'react'
import { useTicker, type Live } from '../../lib/live'
import type { PlayerViewProps } from '../types'
import { fmtElapsed, fmtSeconds, type DGPrivate, type DGPublic, type DGQuestion, type DGTeam } from './types'
import { DrawRules } from './DrawRules'

const ACK_TEXT: Record<string, string> = {
  empty: '請輸入答案',
  not_started: '題目還沒開始',
  closed: '這一題已經結束',
  time_up: '時間到了',
  not_guesser: '你不是這一題的猜題者',
  dq: '這一題你們隊被 DQ 了',
  correct: '已經答對了！',
  out: '猜題機會已經用完',
  pending: '上一個答案還在等待判定',
}

export function DrawGuessPlayer({ game, live, me }: PlayerViewProps<DGPublic>) {
  const q = game?.question ?? null
  const priv = live.privateState.draw_guess as DGPrivate | undefined
  const mine = priv && q && priv.question_id === q.id ? priv : null
  const team = q?.teams.find((t) => t.team_id === me.team_id)

  if (!q) return <Center emoji="✏️" title="你畫我猜" sub="等待第一題…" />
  if (!team) return <Center emoji="⏳" title={`第 ${q.number} 題`} sub="你們隊不在這一題，請等下一題" />

  const isGuesser = mine?.role ? mine.role === 'guesser' : team.guesser_player_id === me.id
  const header = (
    <div className="flex items-center justify-center gap-3 text-slate-300">
      <span className="text-lg font-bold">第 {q.number} 題</span>
      {q.status === 'active' && <Clock q={q} live={live} />}
      {isGuesser && q.status === 'active' && q.category && (
        <span className="rounded-full bg-slate-700 px-3 py-0.5 text-lg font-black text-white">提示：{q.category}</span>
      )}
    </div>
  )

  // The guesser must know at a glance: first thing on the screen.
  const guesserBanner = isGuesser && (
    <div className="w-full animate-pop rounded-3xl px-5 py-5 text-white shadow-2xl" style={{ backgroundColor: me.team_color }}>
      <div className="text-5xl">🙈</div>
      <div className="mt-1 text-3xl font-black">你是這一題的猜題者！</div>
      <div className="mt-2 inline-block rounded-full bg-black/25 px-4 py-1 text-xl font-black">👉 請坐到最前面</div>
      <div className="mt-2 text-sm opacity-90">
        {q.status === 'ready'
          ? '開始後不要看隊友的手機，只能看自己隊的畫，不能偷看別隊的。隊友畫完後，在這裡輸入答案。'
          : '不要看隊友的手機，只能看自己隊的畫，不能偷看別隊的。隊友畫完後在下面輸入答案'}
      </div>
    </div>
  )

  // Guesser: banner pinned to the top of the screen, the rest centred below it.
  const withBanner = (children: React.ReactNode) =>
    isGuesser ? (
      <div className="flex w-full max-w-sm flex-1 flex-col items-center gap-5 text-center">
        {guesserBanner}
        <div className="flex w-full flex-1 flex-col items-center justify-center gap-5">{children}</div>
      </div>
    ) : (
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">{children}</div>
    )

  if (q.status === 'revealed')
    return (
      <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
        {header}
        <div className="text-sm text-slate-400">答案是</div>
        <div className="animate-pop text-4xl font-black">{q.word}</div>
        <Result team={team} />
        <TeamGuesses mine={mine} held={team.held} />
      </div>
    )

  if (q.status === 'ready')
    return withBanner(
      <>
        {header}
        {isGuesser ? (
          <>
            <div className="text-slate-400">等待主持人開始…</div>
            <DrawRules className="w-full rounded-2xl bg-amber-900/40 px-4 py-3 text-sm text-amber-100" />
          </>
        ) : (
          <>
            <Center emoji="🖍️" title="準備作畫" sub={`猜題者：${team.guesser_name ?? '（未指定）'}。題目開始後會顯示在這裡。`} />
            <DrawRules className="w-full rounded-2xl bg-amber-900/40 px-4 py-3 text-sm text-amber-100" />
          </>
        )}
      </>,
    )

  // active
  return withBanner(
    <>
      {header}
      {isGuesser ? <GuessBox q={q} team={team} live={live} /> : <WordCard word={mine?.word} guesser={team.guesser_name} />}
      {team.status !== 'guessing' && !isGuesser && <Result team={team} />}
      <TeamGuesses mine={mine} held={team.held} />
    </>,
  )
}

function WordCard({ word, guesser }: { word?: string | null; guesser: string | null }) {
  return (
    <>
      <div className="w-full rounded-3xl bg-white px-6 py-8 text-slate-900 shadow-2xl">
        <div className="text-sm font-bold text-slate-500">題目（不要給猜題者看！）</div>
        <div className="mt-2 break-words text-5xl font-black">{word ?? '…'}</div>
      </div>
      <div className="text-slate-300">
        一人一筆，輪流畫！
        <div className="text-sm text-slate-400">猜題者：{guesser ?? '（未指定）'}</div>
      </div>
      <DrawRules className="w-full rounded-2xl bg-amber-900/40 px-4 py-3 text-sm text-amber-100" />
    </>
  )
}

function GuessBox({ q, team, live }: { q: DGQuestion; team: DGTeam; live: Live }) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  useTicker(500, !!q.ends_at_ms)
  const timeUp = !!q.ends_at_ms && live.clock.serverNow() > q.ends_at_ms

  useEffect(
    () =>
      live.subscribe((msg) => {
        if (msg.type !== 'guess_ack' || msg.game !== 'draw_guess') return
        setSending(false)
        if (msg.accepted) {
          setText('')
          setError('')
        } else setError(ACK_TEXT[msg.reason] ?? '無法送出')
      }),
    [live],
  )

  if (team.status === 'correct') return <Result team={team} />
  if (team.status === 'dq' || team.status === 'out') return <Result team={team} />
  if (team.status === 'pending')
    return (
      <div className="w-full rounded-2xl bg-amber-500/20 px-6 py-8">
        <div className="text-3xl font-black text-amber-300">{team.held ? '等待判定…' : '等待主持人判定…'}</div>
        {team.held && <div className="mt-2 text-sm text-amber-100/80">{HELD_NOTE}</div>}
      </div>
    )
  if (timeUp) return <Center emoji="⏰" title="時間到！" />

  const left = q.max_attempts - team.attempts.length
  const lastWrong = team.attempts[team.attempts.length - 1]?.verdict === 'wrong'
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (!t || sending) return
    setError('')
    if (live.send({ type: 'game', game: 'draw_guess', action: 'guess', question_id: q.id, text: t })) setSending(true)
    else setError('連線中斷，請稍候再送出')
  }
  return (
    <form onSubmit={submit} className="w-full space-y-3">
      {lastWrong && (
        <div key={team.attempts.length} className="w-full animate-pop rounded-2xl bg-rose-600/90 px-5 py-4 text-white">
          <div className="text-2xl font-black">😢 很可惜你猜錯了！</div>
          <div className="mt-1 text-sm opacity-90">再試一次（還有 {left} 次機會）</div>
        </div>
      )}
      <input
        className="input block w-full min-w-0 py-4 text-center text-2xl"
        value={text}
        maxLength={40}
        onChange={(e) => setText(e.target.value)}
        placeholder="輸入你的答案"
        autoComplete="off"
        enterKeyHint="send"
      />
      <button className="btn btn-primary w-full py-4 text-xl" disabled={!text.trim() || sending}>
        {sending ? '送出中…' : `送出答案（剩 ${left} 次機會）`}
      </button>
      {error && <div className="text-rose-300">{error}</div>}
    </form>
  )
}

function Result({ team }: { team: DGTeam }) {
  if (team.status === 'correct')
    return (
      <div className="w-full animate-pop rounded-2xl bg-emerald-600 px-6 py-6 text-white">
        <div className="text-3xl font-black">🎉 答對了！</div>
        <div className="mt-1">
          第 {team.rank} 名・第 {team.attempt_no} 次猜中・{fmtSeconds(team.correct_after_ms)}
        </div>
        <div className="mt-1 text-2xl font-black">
          +{team.points + team.bonus}
          {team.bonus > 0 && <span className="ml-2 text-base font-normal">（含速度 +{team.bonus}）</span>}
        </div>
      </div>
    )
  if (team.status === 'dq') return <div className="w-full rounded-2xl bg-rose-900/60 px-6 py-6 text-2xl font-black text-rose-200">🚫 本題 DQ（0 分）</div>
  if (team.status === 'out') return <div className="w-full rounded-2xl bg-slate-800 px-6 py-6 text-2xl font-black text-slate-300">機會用完了 😵</div>
  if (team.status === 'pending')
    return team.held ? (
      <div className="text-amber-300">
        等待判定…<div className="text-sm text-amber-100/80">{HELD_NOTE}</div>
      </div>
    ) : (
      <div className="text-amber-300">等待主持人判定…</div>
    )
  return <div className="text-slate-400">本題沒有猜中</div>
}

// A held team's answer needs no verdict of its own (exact match); it waits
// for another team's earlier answer to be judged.
const HELD_NOTE = '其他隊還有答案在等主持人判定，判定完就會公布結果'

function TeamGuesses({ mine, held }: { mine: DGPrivate | null; held: boolean }) {
  const guesses = mine?.team_guesses ?? []
  if (!guesses.length) return null
  return (
    <div className="w-full rounded-xl bg-slate-800/70 p-3 text-left">
      <div className="mb-1 text-xs text-slate-400">我們隊的答案</div>
      <ol className="space-y-1">
        {guesses.map((g, i) => (
          <li key={i} className="flex items-center gap-2">
            <span className="w-5 text-slate-500">{i + 1}.</span>
            <span className="flex-1 font-bold">{g.text}</span>
            <span className={g.verdict === 'correct' ? 'text-emerald-300' : g.verdict === 'wrong' ? 'text-rose-300' : 'text-amber-300'}>
              {g.verdict === 'correct' ? '✔' : g.verdict === 'wrong' ? '✘' : held ? '等待中' : '判定中'}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Clock({ q, live }: { q: DGQuestion; live: Live }) {
  useTicker(500)
  const now = live.clock.serverNow()
  if (q.ends_at_ms) {
    const left = q.ends_at_ms - now
    return <span className={`font-mono font-bold tabular-nums ${left < 10_000 ? 'text-rose-400' : ''}`}>{left > 0 ? fmtElapsed(left + 999) : '時間到'}</span>
  }
  return <span className="font-mono tabular-nums">{fmtElapsed(now - (q.started_at_ms ?? now))}</span>
}

function Center({ emoji, title, sub }: { emoji: string; title: string; sub?: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <div className="text-6xl">{emoji}</div>
      <div className="text-3xl font-black">{title}</div>
      {sub && <div className="text-slate-400">{sub}</div>}
    </div>
  )
}
