import { useEffect, useMemo, useRef, useState } from 'react'
import { adminCall } from '../../api'
import { Stars } from '../../components/Stars'
import { TeamChip, teamById } from '../../components/TeamChip'
import { useTicker, type Live } from '../../lib/live'
import type { AdminState, Team } from '../../types'
import type { AdminPanelProps } from '../types'
import { cooldownLeft, hasCooldowns } from './cooldown'
import { SongAudioPlayer, type SongAudioHandle } from './SongAudioPlayer'
import { applyFilter, emptyFilter, FilterBar, SongLibrary, useSongs, type SongFilter } from './SongLibrary'
import { SG, type SGAdmin, type SGConfig, type SGPublic, type SGRound, type SongRow } from './types'

const STATUS_LABEL: Record<string, string> = { ready: '準備中', open: '搶答開放', judging: '判定中', revealed: '已公布' }
const STATUS_COLOR: Record<string, string> = { ready: 'bg-slate-600', open: 'bg-amber-600', judging: 'bg-fuchsia-600', revealed: 'bg-emerald-700' }

export function SingGuessAdmin({ admin, gameAdmin, live }: AdminPanelProps<SGAdmin>) {
  const [tab, setTab] = useState<'control' | 'library' | 'settings'>('control')
  if (!gameAdmin) return <div className="text-slate-400">載入中…</div>
  const pub = gameAdmin.public
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {(
          [
            ['control', '🎛 控制台'],
            ['library', `🎵 題庫 (${gameAdmin.song_count})`],
            ['settings', '⚙️ 規則設定'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`tab ${tab === k ? 'tab-on' : ''}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {/* Stays mounted on the other tabs so the headphone audio keeps playing. */}
      <div className={tab === 'control' ? '' : 'hidden'}>
        <Control admin={admin} ga={gameAdmin} pub={pub} live={live} />
      </div>
      {tab === 'library' && <SongLibrary refreshKey={gameAdmin.song_count} />}
      {tab === 'settings' && <Settings cfg={gameAdmin.config} />}
    </div>
  )
}

// ------------------------------------------------------------------ control
function Control({ admin, ga, pub, live }: { admin: AdminState; ga: SGAdmin; pub: SGPublic | null; live: Live }) {
  const round = pub?.round ?? null
  const inactive = admin.active_game !== 'sing_guess'
  const needsPicker = !round || round.status === 'revealed'
  return (
    <div className="space-y-4">
      {inactive && (
        <div className="flex items-center justify-between rounded-lg bg-amber-900/40 p-3 text-amber-200">
          <span>投影幕與玩家目前沒有顯示「你唱我猜」{needsPicker ? '，出題時會自動切換' : ''}。</span>
          <button className="btn" onClick={() => void adminCall('/api/admin/event', { set_active_game: true, active_game: 'sing_guess' }, 'PUT')}>
            現在切換
          </button>
        </div>
      )}
      {!admin.teams.length && <div className="rounded-lg bg-rose-900/40 p-3 text-rose-200">還沒有隊伍！先到「隊伍與玩家」建立隊伍。</div>}
      {round && <RoundCard round={round} ga={ga} admin={admin} live={live} />}
      {needsPicker && <Picker admin={admin} ga={ga} />}
      <History ga={ga} teams={admin.teams} />
    </div>
  )
}

function RoundCard({ round, ga, admin, live }: { round: SGRound; ga: SGAdmin; admin: AdminState; live: Live }) {
  const player = useRef<SongAudioHandle>(null)
  const song = ga.current_song
  const teams = admin.teams
  const [busy, setBusy] = useState(false)

  // Auto-pause the headphones the moment someone buzzes.
  const prevStatus = useRef(round.status)
  useEffect(() => {
    if (prevStatus.current !== 'judging' && round.status === 'judging' && ga.config.auto_pause_on_buzz) player.current?.pause()
    if (round.status === 'revealed') player.current?.pause()
    prevStatus.current = round.status
  }, [round.status, ga.config.auto_pause_on_buzz])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  const post = (path: string, body?: unknown) => adminCall(`${SG}/${path}`, body ?? {})

  // Wait for the singer (我來唱, or the host's pick). The admin state is pushed
  // live, so this flips as soon as someone claims it.
  const noSinger = !round.singer_player_id
  const start = () => {
    if (noSinger && !confirm(`還沒有演唱者${round.singer_mode === 'team' ? '（還沒有人按「我來唱」）' : ''}。確定要直接開始播放並開放搶答？`)) return
    return run(async () => {
      player.current?.playFromStart() // inside the click: satisfies autoplay rules
      await post('start')
    })
  }
  const judge = (correct: boolean) =>
    run(async () => {
      const r = await post('judge', { correct })
      if (!r) return
      if (!correct && !r.revealed && ga.config.auto_pause_on_buzz) player.current?.resume()
      if (r.revealed) player.current?.pause()
    })

  const buzzTeam = teamById(teams, round.buzz?.team_id)
  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-2xl font-black">第 {round.number} 題</span>
        <span className={`rounded-full px-3 py-0.5 text-sm font-bold ${STATUS_COLOR[round.status]}`}>{STATUS_LABEL[round.status]}</span>
        {round.status === 'open' && <OpenCountdown round={round} live={live} />}
      </div>

      {song ? (
        <div className="flex flex-wrap items-center gap-3">
          {song.cover_url && <img src={song.cover_url} alt="" className="h-16 w-16 rounded object-cover" />}
          <div>
            <div className="text-xl font-bold">
              {song.title} <span className="text-base font-normal text-slate-400">{song.artist}</span>
            </div>
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <Stars value={song.difficulty} /> {song.language}
              {song.notes && <span>· {song.notes}</span>}
            </div>
          </div>
        </div>
      ) : (
        <div className="text-rose-300">（這題的歌曲已被刪除）</div>
      )}

      <SongAudioPlayer ref={player} song={song} />

      <SingerEditor round={round} admin={admin} />

      <TeamLockRow round={round} teams={teams} live={live} />

      {round.status === 'judging' && (
        <div className="rounded-xl p-4 text-white" style={{ backgroundColor: buzzTeam?.color ?? '#475569' }}>
          <div className="text-sm opacity-90">{buzzTeam?.name} 搶答</div>
          <div className="text-4xl font-black">{round.buzz?.player_name}</div>
          {round.buzz_list.length > 1 && (
            <div className="mt-1 text-xs opacity-80">
              其後：
              {round.buzz_list
                .slice(1, 6)
                .map((b) => `${b.player_name} +${(b.delta_ms / 1000).toFixed(3)}s`)
                .join('、')}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {round.status === 'ready' && (
          <div className="flex flex-wrap items-center gap-3">
            <button className={`btn px-6 py-3 text-lg ${noSinger ? 'bg-slate-600 text-slate-200' : 'btn-primary'}`} disabled={busy} onClick={() => void start()}>
              ▶ 開始播放並開放搶答
            </button>
            {noSinger ? (
              <span className="animate-pulse text-sm font-bold text-amber-300">
                ⏳ 等待演唱者{round.singer_mode === 'team' ? '按「我來唱」' : ''}…
              </span>
            ) : (
              <span className="text-sm text-emerald-300">✓ 演唱者：{round.singer_player_name}</span>
            )}
          </div>
        )}
        {round.status === 'judging' && (
          <>
            <button className="btn btn-success px-8 py-3 text-xl" disabled={busy} onClick={() => void judge(true)}>
              ✔ 答對
            </button>
            <button className="btn btn-danger px-8 py-3 text-xl" disabled={busy} onClick={() => void judge(false)}>
              ✘ 答錯
            </button>
          </>
        )}
        {round.status !== 'revealed' && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              if (round.status === 'ready' || confirm('直接公布答案（本題無人得分）？')) {
                player.current?.pause()
                void run(() => post('reveal'))
              }
            }}
          >
            公布答案（跳過）
          </button>
        )}
        {ga.can_undo && (
          <button className="btn" disabled={busy} onClick={() => confirm('撤銷上一次的答對/答錯判定？') && void run(() => post('undo'))}>
            ↶ 撤銷判定
          </button>
        )}
        {round.singer_team_id && round.status !== 'ready' && round.result?.reason !== 'cheat' && (
          <button
            className="btn border border-rose-500 text-rose-300"
            disabled={busy}
            title="只哼旋律、說出歌名、唱的段落和耳機不同…"
            onClick={() => {
              const msg =
                round.status === 'revealed'
                  ? '判定演唱者作弊？本題改為跳過，已給的分數（含答對隊伍）全部收回。'
                  : '判定演唱者作弊？本題直接跳過，所有隊伍本題都不得分。'
              if (confirm(msg)) {
                player.current?.pause()
                void run(() => post('singer-cheat'))
              }
            }}
          >
            🚫 演唱者作弊
          </button>
        )}
        <button
          className="btn btn-danger ml-auto"
          disabled={busy}
          onClick={() => confirm('刪除本題？（本題的分數會一併移除，歌曲會回到未出過）') && void run(() => post('delete-round'))}
        >
          刪除本題
        </button>
      </div>

      {round.status === 'revealed' && <RevealControls round={round} teams={teams} />}
    </div>
  )
}

function OpenCountdown({ round, live }: { round: SGRound; live: Live }) {
  const remaining = (round.opens_at_ms ?? 0) - live.clock.serverNow()
  useTicker(100, remaining > 0)
  return <span className="text-sm text-amber-300">{remaining > 0 ? `${(remaining / 1000).toFixed(1)} 秒後開放` : '玩家可以搶答了'}</span>
}

function SingerEditor({ round, admin }: { round: SGRound; admin: AdminState }) {
  const editable = round.status !== 'revealed'
  const teamPlayers = admin.players.filter((p) => p.team_id === round.singer_team_id)
  const currentPlayerId = round.singer_player_id ?? ''
  const update = (team_id: number | null, player_id: number | null, auto = false) => void adminCall(`${SG}/singer`, { team_id, player_id, auto })
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-slate-400">演唱隊伍</span>
      <select
        className="input"
        disabled={!editable}
        value={round.singer_team_id ?? ''}
        onChange={(e) => update(e.target.value ? Number(e.target.value) : null, null, true)}
      >
        <option value="">（無）</option>
        {admin.teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      <span className="text-slate-400">演唱者</span>
      <select
        className="input"
        disabled={!editable || !round.singer_team_id}
        value={currentPlayerId}
        onChange={(e) => update(round.singer_team_id, e.target.value ? Number(e.target.value) : null)}
      >
        <option value="">{round.singer_mode === 'team' ? '（隊伍決定中）' : '（無）'}</option>
        {teamPlayers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.online ? '' : '（離線）'}
          </option>
        ))}
        {round.singer_player_id && !teamPlayers.some((p) => p.id === round.singer_player_id) && (
          <option value={round.singer_player_id}>{round.singer_player_name}</option>
        )}
      </select>
      <span className="text-xs text-slate-500">演唱者不能搶答；任何隊伍答對，演唱隊伍都得演唱加分</span>
    </div>
  )
}

function TeamLockRow({ round, teams, live }: { round: SGRound; teams: Team[]; live: Live }) {
  useTicker(500, round.status !== 'ready' && hasCooldowns(round))
  if (round.status === 'ready') return null
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      {teams.map((t) => {
        const w = round.wrong_counts[String(t.id)] ?? 0
        const out = round.locked_team_ids.includes(t.id)
        const cool = cooldownLeft(round, t.id, live)
        return (
          <TeamChip key={t.id} team={t} className={out ? 'opacity-40' : ''}>
            {w > 0 && <span>{'✘'.repeat(w)}</span>}
            {out && <span className="text-xs">出局</span>}
            {!out && cool > 0 && <span className="text-xs tabular-nums">⏳{cool}</span>}
          </TeamChip>
        )
      })}
      <span className="text-xs text-slate-500">
        每隊 {round.max_attempts} 次機會，答錯冷卻 {round.cooldown_sec} 秒
      </span>
    </div>
  )
}

function RevealControls({ round, teams }: { round: SGRound; teams: Team[] }) {
  const res = round.result
  const cmd = (action: string) => void adminCall('/api/admin/display', { action })
  return (
    <div className="space-y-2 rounded-lg bg-slate-900/60 p-3">
      <div>
        {res?.reason === 'correct' ? (
          <>
            <TeamChip team={teamById(teams, res.winner_team_id)} /> {res.winner_player_name} 答對：+{res.points}
            {res.bonus > 0 && (
              <>
                ，演唱加分 <TeamChip team={teamById(teams, round.singer_team_id)} /> +{res.bonus}
              </>
            )}
          </>
        ) : res?.reason === 'cheat' ? (
          <span className="text-rose-300">演唱者作弊，本題跳過、不計分</span>
        ) : res?.reason === 'exhausted' ? (
          '所有隊伍都答錯，自動公布'
        ) : (
          '已跳過，無人得分'
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-slate-400">投影幕 MV：</span>
        <button className="btn" onClick={() => cmd('play')}>
          ▶
        </button>
        <button className="btn" onClick={() => cmd('pause')}>
          ⏸
        </button>
        <button className="btn" onClick={() => cmd('restart')}>
          ⟲ 重播
        </button>
        <button className="btn" onClick={() => cmd('mute')}>
          🔇
        </button>
        <button className="btn" onClick={() => cmd('unmute')}>
          🔊
        </button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------- picker
function Picker({ admin, ga }: { admin: AdminState; ga: SGAdmin }) {
  const { songs } = useSongs(`${ga.song_count}:${ga.public.round_count}:${ga.history.length}`)
  const [filter, setFilter] = useState<SongFilter>({ ...emptyFilter, unplayed: true })
  const [candidate, setCandidate] = useState<SongRow | null>(null)
  const [singerTeam, setSingerTeam] = useState<number | null>(ga.next_singer_team_id)
  const [singerPlayer, setSingerPlayer] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setSingerTeam(ga.next_singer_team_id)
    setSingerPlayer(null)
  }, [ga.next_singer_team_id])

  const list = useMemo(() => applyFilter(songs, filter), [songs, filter])
  const pickRandom = () => {
    const pool = list.filter((s) => s.id !== candidate?.id)
    const src = pool.length ? pool : list
    if (!src.length) return alert('沒有符合條件的歌曲')
    setCandidate(src[Math.floor(Math.random() * src.length)])
  }
  const go = async () => {
    if (!candidate) return
    setBusy(true)
    const ok = await adminCall(`${SG}/round`, { song_id: candidate.id, singer_team_id: singerTeam, singer_player_id: singerPlayer })
    setBusy(false)
    if (ok) setCandidate(null)
  }
  const teamPlayers = admin.players.filter((p) => p.team_id === singerTeam)

  return (
    <div className="card space-y-3">
      <div className="text-lg font-bold">下一題</div>
      <FilterBar songs={songs} filter={filter} onChange={setFilter} />
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" onClick={pickRandom}>
          🎲 依條件隨機抽（{list.length} 首）
        </button>
      </div>

      {candidate && (
        <div className="space-y-3 rounded-xl border border-indigo-500/60 bg-indigo-950/40 p-3">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <div className="text-xl font-bold">
                {candidate.title} <span className="text-base font-normal text-slate-400">{candidate.artist}</span>
              </div>
              <div className="flex items-center gap-2 text-sm text-slate-400">
                <Stars value={candidate.difficulty} /> {candidate.language}
                {!candidate.has_audio && <span className="text-amber-300">{candidate.youtube_id ? '無音檔（用 YouTube 音訊）' : '⚠ 無任何音源'}</span>}
                {candidate.times_played > 0 && <span className="text-amber-300">已出過 {candidate.times_played} 次</span>}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-400">演唱隊伍</span>
            <select
              className="input"
              value={singerTeam ?? ''}
              onChange={(e) => {
                setSingerTeam(e.target.value ? Number(e.target.value) : null)
                setSingerPlayer(null)
              }}
            >
              <option value="">（無）</option>
              {admin.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.id === ga.next_singer_team_id ? '（輪到）' : ''}
                </option>
              ))}
            </select>
            <span className="text-slate-400">演唱者</span>
            <select className="input" value={singerPlayer ?? ''} disabled={!singerTeam} onChange={(e) => setSingerPlayer(e.target.value ? Number(e.target.value) : null)}>
              <option value="">
                {ga.config.singer_mode === 'team'
                  ? '隊伍自己決定（手機按「我來唱」）'
                  : `自動輪替${singerTeam && ga.next_singers[String(singerTeam)] ? `（${ga.next_singers[String(singerTeam)].name}）` : ''}`}
              </option>
              {teamPlayers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.online ? '' : '（離線）'}
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-500">演唱者的手機會顯示「你是演唱者」，不能搶答</span>
          </div>
          <div className="flex gap-2">
            <button className="btn btn-primary px-6 text-lg" disabled={busy} onClick={() => void go()}>
              出這題 →
            </button>
            <button className="btn" onClick={pickRandom}>
              🎲 重抽
            </button>
            <button className="btn" onClick={() => setCandidate(null)}>
              取消
            </button>
          </div>
        </div>
      )}

      <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-700/60">
        <table className="w-full text-sm">
          <tbody>
            {list.map((s) => (
              <tr
                key={s.id}
                className={`cursor-pointer border-t border-slate-700/60 first:border-0 hover:bg-slate-800 ${candidate?.id === s.id ? 'bg-indigo-900/50' : ''}`}
                onClick={() => setCandidate(s)}
              >
                <td className="p-2 font-bold">{s.title}</td>
                <td className="p-2 text-slate-400">{s.artist}</td>
                <td className="p-2">{s.language}</td>
                <td className="p-2">
                  <Stars value={s.difficulty} />
                </td>
                <td className="p-2 text-xs">{s.has_audio ? '🎧' : s.youtube_id ? '▶️' : '⚠️'}</td>
                <td className="p-2 text-xs text-slate-500">{s.times_played ? `出過${s.times_played}` : ''}</td>
              </tr>
            ))}
            {!list.length && (
              <tr>
                <td className="p-4 text-center text-slate-500">{songs.length ? '沒有符合條件的歌曲' : '題庫是空的，先到「題庫」新增歌曲'}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ history
function History({ ga, teams }: { ga: SGAdmin; teams: Team[] }) {
  if (!ga.history.length) return null
  return (
    <details className="card">
      <summary className="cursor-pointer font-bold">出題紀錄（{ga.history.length}）</summary>
      <table className="mt-2 w-full text-sm">
        <tbody>
          {ga.history.map((h) => (
            <tr key={h.id} className="border-t border-slate-700/60">
              <td className="p-1.5 text-slate-400">#{h.number}</td>
              <td className="p-1.5 font-bold">{h.title ?? '（已刪除）'}</td>
              <td className="p-1.5 text-slate-400">{h.artist}</td>
              <td className="p-1.5">
                <TeamChip team={teamById(teams, h.singer_team_id)} className="text-xs" />
              </td>
              <td className="p-1.5">
                {h.reveal_reason === 'correct' ? (
                  <>
                    <TeamChip team={teamById(teams, h.winner_team_id)} className="text-xs" /> {h.winner_player_name} +{h.points_awarded}
                    {h.bonus_awarded > 0 && <span className="text-amber-300">（演唱 +{h.bonus_awarded}）</span>}
                  </>
                ) : h.reveal_reason === 'cheat' ? (
                  <span className="text-rose-300">演唱者作弊</span>
                ) : h.status === 'revealed' ? (
                  <span className="text-slate-500">無人答對</span>
                ) : (
                  <span className="text-amber-300">{STATUS_LABEL[h.status]}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}

// ----------------------------------------------------------------- settings
function Settings({ cfg }: { cfg: SGConfig }) {
  const [c, setC] = useState<SGConfig>(cfg)
  const [saved, setSaved] = useState(true)
  useEffect(() => {
    if (saved) setC(cfg)
  }, [cfg, saved])
  const set = <K extends keyof SGConfig>(k: K, v: SGConfig[K]) => {
    setC((p) => ({ ...p, [k]: v }))
    setSaved(false)
  }
  const save = async () => {
    if (await adminCall(`${SG}/config`, c, 'PUT')) setSaved(true)
  }
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0))
  return (
    <div className="card max-w-2xl space-y-4">
      <div className="space-y-2">
        <div className="font-bold">計分方式</div>
        <div className="flex gap-2">
          <button className={`chip ${c.scoring_mode === 'flat' ? 'chip-on' : ''}`} onClick={() => set('scoring_mode', 'flat')}>
            統一分數
          </button>
          <button className={`chip ${c.scoring_mode === 'difficulty' ? 'chip-on' : ''}`} onClick={() => set('scoring_mode', 'difficulty')}>
            依難度
          </button>
        </div>
        {c.scoring_mode === 'flat' ? (
          <label className="label w-40">
            每題分數
            <input className="input" type="number" value={c.flat_points} onChange={(e) => set('flat_points', num(e.target.value))} />
          </label>
        ) : (
          <div className="flex flex-wrap gap-2">
            {[1, 2, 3, 4, 5].map((d) => (
              <label key={d} className="label w-20">
                {d}★
                <input
                  className="input"
                  type="number"
                  value={c.difficulty_points[String(d)] ?? 0}
                  onChange={(e) => set('difficulty_points', { ...c.difficulty_points, [String(d)]: num(e.target.value) })}
                />
              </label>
            ))}
          </div>
        )}
      </div>
      <label className="label w-56">
        演唱加分（任何隊伍答對，演唱隊伍就得分；要比答對分數少）
        <input className="input" type="number" value={c.singer_bonus} onChange={(e) => set('singer_bonus', num(e.target.value))} />
      </label>
      <div className="flex flex-wrap gap-4">
        <label className="label w-56">
          每隊每題可以答錯幾次
          <input className="input" type="number" min={1} max={10} value={c.max_attempts} onChange={(e) => set('max_attempts', Math.min(10, Math.max(1, num(e.target.value))))} />
        </label>
        <label className="label w-56">
          答錯後冷卻秒數（這段時間不能搶答）
          <input className="input" type="number" min={0} max={600} value={c.wrong_cooldown_sec} onChange={(e) => set('wrong_cooldown_sec', Math.min(600, num(e.target.value)))} />
        </label>
      </div>
      <div className="text-xs text-slate-400">答錯的隊伍冷卻期間其他隊伍可以繼續搶答；所有隊伍的機會都用完時自動公布答案。</div>
      <div className="space-y-1">
        <div className="font-bold">公布答案時投影幕播放</div>
        <div className="flex gap-2">
          <button className={`chip ${c.reveal_media === 'youtube' ? 'chip-on' : ''}`} onClick={() => set('reveal_media', 'youtube')}>
            YouTube MV
          </button>
          <button className={`chip ${c.reveal_media === 'cover' ? 'chip-on' : ''}`} onClick={() => set('reveal_media', 'cover')}>
            封面＋音檔（保證無廣告）
          </button>
        </div>
      </div>
      <div className="space-y-1">
        <div className="font-bold">演唱者</div>
        <div className="flex flex-wrap gap-2">
          <button className={`chip ${c.singer_mode === 'team' ? 'chip-on' : ''}`} onClick={() => set('singer_mode', 'team')}>
            隊伍自己決定
          </button>
          <button className={`chip ${c.singer_mode === 'rotate' ? 'chip-on' : ''}`} onClick={() => set('singer_mode', 'rotate')}>
            自動輪替
          </button>
        </div>
        <div className="text-xs text-slate-400">
          {c.singer_mode === 'team'
            ? '輪到的隊伍自己討論誰唱，唱的人在手機按「我來唱」（按了就不能換人）。主持人也可以直接指定。'
            : '每題自動指定演唱隊伍裡的下一位隊員（依加入順序輪流，優先選連線中的人）。主持人可以改。'}
          演唱者的手機不能搶答。
        </div>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={c.auto_pause_on_buzz} onChange={(e) => set('auto_pause_on_buzz', e.target.checked)} />
        有人搶答時自動暫停耳機音樂，答錯後自動繼續
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={c.language_hint} onChange={(e) => set('language_hint', e.target.checked)} />
        語言提示：開始播放後，在投影幕和手機顯示歌曲的語言（準備中不顯示，避免隊伍依語言挑演唱者）
      </label>
      <div className="flex items-center gap-3">
        <button className="btn btn-primary" disabled={saved} onClick={() => void save()}>
          {saved ? '已儲存' : '儲存設定'}
        </button>
        {!saved && (
          <button className="btn" onClick={() => setSaved(true)}>
            還原
          </button>
        )}
      </div>
      <hr className="border-slate-700" />
      <button
        className="btn btn-danger"
        onClick={() =>
          confirm('重置「你唱我猜」？所有出題紀錄與本遊戲的得分都會清除（題庫保留）。') &&
          void adminCall('/api/admin/reset', { game_key: 'sing_guess' })
        }
      >
        重置本遊戲進度
      </button>
    </div>
  )
}
