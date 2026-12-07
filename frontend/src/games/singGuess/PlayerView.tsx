import { useEffect, useState } from 'react'
import { BuzzButton } from '../../components/BuzzButton'
import { Stars } from '../../components/Stars'
import { TeamChip, teamById } from '../../components/TeamChip'
import { useTicker } from '../../lib/live'
import { cooldownLeft } from './cooldown'
import { SingerRules } from './SingerRules'
import type { PlayerViewProps } from '../types'
import type { SGPublic } from './types'

type Ack = { phaseKey: string; accepted: boolean; reason: string; late_by_ms?: number }

const REASON_TEXT: Record<string, string> = {
  closed: '這一輪搶答已結束',
  early: '太早了！還沒開放',
  out: '貴隊本題的機會用完了',
  cooldown: '答錯冷卻中',
  singer: '演唱者不能搶答',
}

const SINGER_ACK_TEXT: Record<string, string> = {
  rotate: '演唱者由主持人安排',
  closed: '這一題已經結束',
  not_singer_team: '這一題不是你們隊唱',
  taken: '已經有隊友當演唱者了',
  buzzed: '你已經搶答了，不能改當演唱者',
}

export function SingGuessPlayer({ state, game, live, me }: PlayerViewProps<SGPublic>) {
  const round = game?.round ?? null
  // A "phase" = one open period of one round. Re-opening after a wrong
  // answer gets a new opens_at, hence a new key.
  const phaseKey = round ? `${round.id}:${round.opens_at_ms ?? ''}` : ''
  const [sentKey, setSentKey] = useState<string | null>(null)
  const [ack, setAck] = useState<Ack | null>(null)
  const [singerError, setSingerError] = useState('')

  useEffect(
    () =>
      live.subscribe((msg) => {
        if (msg.type === 'buzz_ack' && msg.game === 'sing_guess') {
          setAck({ phaseKey: `${msg.round_id}:${round?.opens_at_ms ?? ''}`, accepted: msg.accepted, reason: msg.reason, late_by_ms: msg.late_by_ms })
          // Rejected only for being early (clock estimate slightly off): let them tap again.
          if (!msg.accepted && (msg.reason === 'early' || msg.reason === 'cooldown')) setSentKey(null)
        } else if (msg.type === 'singer_ack' && msg.game === 'sing_guess') {
          setSingerError(msg.ok ? '' : (SINGER_ACK_TEXT[msg.reason] ?? '無法變更演唱者'))
        }
      }),
    [live, round?.opens_at_ms],
  )

  // Re-render while our team's cooldown counts down (it ends without a new snapshot).
  const cooling = !!round && round.status === 'open' && round.cooldown_until_song?.[String(me.team_id)] != null
  useTicker(250, cooling)

  if (!round)
    return <Center title="等待第一題" sub="主持人準備中…" />

  const teams = state.teams
  const singer = teamById(teams, round.singer_team_id)
  const isSinger = round.singer_player_id === me.id
  // 'team' mode: the singing team decides who sings; whoever does presses 我來唱.
  const choosing = round.singer_mode === 'team' && round.singer_team_id === me.team_id && (round.status === 'ready' || round.status === 'open')
  // First to press 我來唱 sings; once chosen it can't be changed (except by the host).
  const claim = () => live.send({ type: 'game', game: 'sing_guess', action: 'claim_singer', round_id: round.id })
  const header = (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-slate-300">
      <span className="text-lg font-bold">第 {round.number} 題</span>
      <Stars value={round.difficulty} className="text-xl" />
      {round.language && <span className="rounded-full bg-slate-700 px-3 py-0.5 text-lg font-black text-white">{round.language}</span>}
      {singer && round.status !== 'revealed' && (
        <span className="text-sm">
          演唱 <TeamChip team={singer} className="text-xs" /> {round.singer_player_name}
        </span>
      )}
    </div>
  )

  // The singer hears the song through the headphones: no buzzing for them.
  if (isSinger && (round.status === 'ready' || round.status === 'open'))
    return (
      <div className="flex flex-col items-center gap-6 text-center">
        {header}
        <div className="w-full max-w-sm animate-pop rounded-3xl px-6 py-10 text-white shadow-2xl" style={{ backgroundColor: me.team_color }}>
          <div className="text-6xl">🎤</div>
          <div className="mt-3 text-4xl font-black">你是演唱者！</div>
          <div className="mt-3 text-lg opacity-90">
            {round.status === 'ready' ? '請到台上戴上耳機，準備開唱' : '聽到什麼就唱什麼，讓隊友猜出歌名！'}
          </div>
          <div className="mt-4 text-sm opacity-80">演唱者不能搶答</div>
        </div>
        <SingerRules className="w-full max-w-sm rounded-2xl bg-amber-900/40 px-4 py-3 text-sm text-amber-100" />
        {singerError && <div className="text-sm text-rose-300">{singerError}</div>}
        {round.status === 'open' && <WrongMarks round={round} teamId={me.team_id} />}
      </div>
    )

  // Our team sings this one: who's singing, or a 我來唱 button until someone claims it.
  const claimBox = choosing && (
    <div className="w-full max-w-sm rounded-2xl border-2 border-dashed px-4 py-4 text-center" style={{ borderColor: me.team_color }}>
      <div className="text-lg font-black">🎤 這一題輪到你們隊唱！</div>
      <div className="mt-1 text-sm text-slate-300">
        {round.singer_player_name ? `演唱者：${round.singer_player_name}` : '隊友討論一下誰要唱，唱的人按下面的按鈕'}
      </div>
      {!round.singer_player_id && (
        <>
          <button className="btn mt-3 px-6 py-3 text-lg text-white" style={{ backgroundColor: me.team_color }} onClick={claim}>
            我來唱
          </button>
          <SingerRules compact className="mt-3 rounded-xl bg-slate-800 px-3 py-2 text-xs text-slate-300" />
        </>
      )}
      {singerError && <div className="mt-2 text-sm text-rose-300">{singerError}</div>}
    </div>
  )

  if (round.status === 'ready')
    return (
      <div className="flex flex-col items-center gap-6">
        {header}
        {claimBox}
        <Center title="準備中…" sub="歌曲即將開始，準備搶答！" />
      </div>
    )

  if (round.status === 'open') {
    const out = round.locked_team_ids.includes(me.team_id)
    const coolSec = cooldownLeft(round, me.team_id, live)
    const sent = sentKey === phaseKey
    const myAck = ack && ack.phaseKey === phaseKey ? ack : null
    // A cooldown rejection only blocks until the cooldown ends.
    const ackBlocks = !!myAck && !myAck.accepted && myAck.reason !== 'early' && !(myAck.reason === 'cooldown' && coolSec === 0)
    let disabledLabel: string | undefined
    if (out) disabledLabel = '貴隊本題的\n機會用完了'
    else if (coolSec > 0) disabledLabel = `答錯冷卻中\n${coolSec}`
    else if (ackBlocks) disabledLabel = REASON_TEXT[myAck!.reason] ?? '無法搶答'
    else if (sent) disabledLabel = '已搶答！'
    return (
      <div className="flex flex-col items-center gap-6">
        {header}
        <BuzzButton
          opensAtMs={round.opens_at_ms}
          disabled={out || coolSec > 0 || sent || ackBlocks}
          disabledLabel={disabledLabel}
          color={me.team_color}
          clock={live.clock}
          onBuzz={(ts) => {
            if (live.send({ type: 'game', game: 'sing_guess', action: 'buzz', round_id: round.id, ts })) setSentKey(phaseKey)
          }}
        />
        {myAck && !myAck.accepted && myAck.reason === 'early' && !sent && <div className="text-amber-300">太早了！再按一次</div>}
        <WrongMarks round={round} teamId={me.team_id} />
        {choosing && !round.singer_player_id && (
          <button className="text-sm text-slate-400 underline" onClick={() => confirm('確定由你來唱？') && claim()}>
            🎤 我是這一題的演唱者
          </button>
        )}
        {singerError && <div className="text-sm text-rose-300">{singerError}</div>}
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
  const weSang = round.singer_team_id === me.team_id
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
              +{res.points}
              {weWon && ' 🎉'}
            </div>
            {res.bonus > 0 && singer && (
              <div className={`mt-1 text-base ${weSang ? 'font-bold text-amber-300' : 'text-slate-400'}`}>
                演唱加分 <TeamChip team={singer} className="text-xs" /> +{res.bonus}
              </div>
            )}
          </>
        ) : res?.reason === 'cheat' ? (
          <span className="text-rose-300">演唱者違規，本題跳過、不計分</span>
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
      本題貴隊已答錯 {wrong} 次（共 {round.max_attempts} 次機會）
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
