import { useEffect, useState } from 'react'
import { BuzzButton } from '../../components/BuzzButton'
import { Stars } from '../../components/Stars'
import { TeamChip, teamById } from '../../components/TeamChip'
import type { PlayerViewProps } from '../types'
import type { SGPublic } from './types'

type Ack = { phaseKey: string; accepted: boolean; reason: string; late_by_ms?: number }

const REASON_TEXT: Record<string, string> = {
  closed: '這一輪搶答已結束',
  early: '太早了！還沒開放',
  locked: '貴隊本題暫時不能搶答',
}

export function SingGuessPlayer({ state, game, live, me }: PlayerViewProps<SGPublic>) {
  const round = game?.round ?? null
  // A "phase" = one open period of one round. Re-opening after a wrong
  // answer gets a new opens_at, hence a new key.
  const phaseKey = round ? `${round.id}:${round.opens_at_ms ?? ''}` : ''
  const [sentKey, setSentKey] = useState<string | null>(null)
  const [ack, setAck] = useState<Ack | null>(null)

  useEffect(
    () =>
      live.subscribe((msg) => {
        if (msg.type === 'buzz_ack' && msg.game === 'sing_guess') {
          setAck({ phaseKey: `${msg.round_id}:${round?.opens_at_ms ?? ''}`, accepted: msg.accepted, reason: msg.reason, late_by_ms: msg.late_by_ms })
          // Rejected only for being early (clock estimate slightly off): let them tap again.
          if (!msg.accepted && msg.reason === 'early') setSentKey(null)
        }
      }),
    [live, round?.opens_at_ms],
  )

  if (!round)
    return <Center title="等待第一題" sub="主持人準備中…" />

  const teams = state.teams
  const singer = teamById(teams, round.singer_team_id)
  const header = (
    <div className="flex items-center justify-center gap-3 text-slate-300">
      <span className="text-lg font-bold">第 {round.number} 題</span>
      <Stars value={round.difficulty} className="text-xl" />
      {singer && round.status !== 'revealed' && (
        <span className="text-sm">
          演唱 <TeamChip team={singer} className="text-xs" />
        </span>
      )}
    </div>
  )

  if (round.status === 'ready')
    return (
      <div className="flex flex-col items-center gap-8">
        {header}
        <Center title="準備中…" sub="歌曲即將開始，準備搶答！" />
      </div>
    )

  if (round.status === 'open') {
    const locked = round.locked_team_ids.includes(me.team_id)
    const sent = sentKey === phaseKey
    const myAck = ack && ack.phaseKey === phaseKey ? ack : null
    let disabledLabel: string | undefined
    if (locked) disabledLabel = '貴隊答錯了\n等其他隊伍…'
    else if (myAck && !myAck.accepted && myAck.reason !== 'early') disabledLabel = REASON_TEXT[myAck.reason] ?? '無法搶答'
    else if (sent) disabledLabel = '已搶答！'
    return (
      <div className="flex flex-col items-center gap-6">
        {header}
        <BuzzButton
          opensAtMs={round.opens_at_ms}
          disabled={locked || sent || (!!myAck && !myAck.accepted && myAck.reason !== 'early')}
          disabledLabel={disabledLabel}
          color={me.team_color}
          clock={live.clock}
          onBuzz={(ts) => {
            if (live.send({ type: 'game', game: 'sing_guess', action: 'buzz', round_id: round.id, ts })) setSentKey(phaseKey)
          }}
        />
        {myAck && !myAck.accepted && myAck.reason === 'early' && !sent && <div className="text-amber-300">太早了！再按一次</div>}
        <WrongMarks round={round} teamId={me.team_id} />
        {!live.clock.synced && <div className="text-xs text-amber-400">時間同步中…</div>}
      </div>
    )
  }

  if (round.status === 'judging') {
    const buzz = round.buzz
    const mine = buzz?.player_id === me.id
    const myTeam = buzz?.team_id === me.team_id
    const myEntry = round.buzz_list.find((b) => b.player_id === me.id)
    const lateAck = ack && ack.reason === 'late' && ack.phaseKey === phaseKey ? ack : null
    const team = teamById(teams, buzz?.team_id)
    return (
      <div className="flex flex-col items-center gap-6 text-center">
        {header}
        {mine ? (
          <div className="animate-pop rounded-3xl px-8 py-10 text-white shadow-2xl" style={{ backgroundColor: me.team_color }}>
            <div className="text-5xl font-black">你搶到了！</div>
            <div className="mt-3 text-xl">大聲說出歌名 🎤</div>
          </div>
        ) : (
          <div className="rounded-3xl px-8 py-8 text-white" style={{ backgroundColor: team?.color ?? '#475569' }}>
            <div className="text-lg opacity-90">{team?.name}</div>
            <div className="text-4xl font-black">{buzz?.player_name}</div>
            <div className="mt-1 text-lg">搶到了{myTeam ? '（你的隊友！）' : ''}</div>
          </div>
        )}
        {myEntry && !mine && <div className="text-slate-300">你慢了 {(myEntry.delta_ms / 1000).toFixed(3)} 秒</div>}
        {!myEntry && lateAck?.late_by_ms != null && (
          <div className="text-slate-300">你慢了 {(lateAck.late_by_ms / 1000).toFixed(3)} 秒</div>
        )}
      </div>
    )
  }

  // revealed
  const res = round.result
  const winner = teamById(teams, res?.winner_team_id)
  const weWon = res?.winner_team_id === me.team_id
  return (
    <div className="flex flex-col items-center gap-5 text-center">
      {header}
      <div className="text-sm text-slate-400">答案是</div>
      <div className="animate-pop text-4xl font-black">{round.song?.title}</div>
      {round.song?.artist && <div className="text-xl text-slate-300">{round.song.artist}</div>}
      <div className="mt-2 rounded-2xl bg-slate-800 px-6 py-4 text-lg">
        {res?.reason === 'correct' && winner ? (
          <>
            <TeamChip team={winner} /> {res.winner_player_name} 答對
            <div className={`mt-1 text-2xl font-black ${weWon ? 'text-emerald-300' : 'text-slate-300'}`}>
              +{res.points + res.bonus}
              {weWon && ' 🎉'}
            </div>
          </>
        ) : (
          '本題無人答對'
        )}
      </div>
    </div>
  )
}

function WrongMarks({ round, teamId }: { round: NonNullable<SGPublic['round']>; teamId: number }) {
  const wrong = round.wrong_counts[String(teamId)] ?? 0
  if (!wrong) return null
  return (
    <div className="text-sm text-rose-300">
      本題貴隊已答錯 {wrong} 次（最多 {round.max_wrong_cycles} 輪）
    </div>
  )
}

function Center({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-16 text-center">
      <div className="text-6xl">🎧</div>
      <div className="text-3xl font-black">{title}</div>
      {sub && <div className="text-slate-400">{sub}</div>}
    </div>
  )
}
