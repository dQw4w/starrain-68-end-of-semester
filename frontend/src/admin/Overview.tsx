import { useEffect, useState } from 'react'
import { adminCall, api } from '../api'
import { joinUrl, joinUrlIsLocal } from '../components/JoinQR'
import { ScoreTable } from '../components/Scoreboard'
import { TeamChip, teamById } from '../components/TeamChip'
import { GAME_FRONTENDS } from '../games/registry'
import type { AdminState, ScoreEvent } from '../types'

export function Overview({ admin }: { admin: AdminState }) {
  const [title, setTitle] = useState(admin.event_title)
  useEffect(() => setTitle(admin.event_title), [admin.event_title])
  const [join, setJoin] = useState(admin.join_url_custom)
  useEffect(() => setJoin(admin.join_url_custom), [admin.join_url_custom])
  const effectiveJoin = joinUrl(admin.join_url)
  const setScreen = (key: string | null) => void adminCall('/api/admin/event', { set_active_game: true, active_game: key }, 'PUT')

  const screens: { key: string | null; label: string }[] = [
    { key: null, label: '🏠 大廳（QR code＋比分）' },
    ...admin.games.map((g) => ({ key: g.key, label: `${GAME_FRONTENDS[g.key]?.emoji ?? '🎮'} ${g.title}` })),
    // Separate scoring has no grand total: one podium per game instead.
    ...(admin.score_mode === 'separate'
      ? admin.games.map((g) => ({ key: `__podium:${g.key}`, label: `🏆 頒獎台：${g.title}` }))
      : [{ key: '__podium', label: '🏆 頒獎台' }]),
  ]

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card space-y-3">
        <div className="font-bold">投影幕 / 玩家手機目前顯示</div>
        <div className="flex flex-wrap gap-2">
          {screens.map((s) => (
            <button key={s.key ?? 'lobby'} className={`chip ${admin.active_game === s.key ? 'chip-on' : ''}`} onClick={() => setScreen(s.key)}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="flex items-end gap-2">
          <label className="label flex-1">
            活動名稱
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <button className="btn" disabled={title === admin.event_title} onClick={() => void adminCall('/api/admin/event', { event_title: title }, 'PUT')}>
            儲存
          </button>
        </div>
        <div className="flex items-end gap-2">
          <label className="label flex-1">
            玩家加入網址（QR code）
            <input className="input" placeholder={admin.join_url || '留空＝投影幕自己的網址'} value={join} onChange={(e) => setJoin(e.target.value)} />
          </label>
          <button className="btn" disabled={join === admin.join_url_custom} onClick={() => void adminCall('/api/admin/event', { join_url: join }, 'PUT')}>
            儲存
          </button>
        </div>
        <div className={`text-xs ${joinUrlIsLocal(effectiveJoin) ? 'text-amber-300' : 'text-slate-400'}`}>
          目前：{effectiveJoin}
          {joinUrlIsLocal(effectiveJoin) && '（手機連不到！在本機跑時請填電腦的區網 IP，例如 http://192.168.0.23:8002 ；投影幕本身請繼續用 localhost 開，YouTube 才能播放）'}
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <span className="text-slate-400">投影幕遙控：</span>
          <button className="btn" onClick={() => void adminCall('/api/admin/display', { action: 'reload' })}>
            重新整理投影幕
          </button>
        </div>
      </div>

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-bold">比分</span>
          <span className="flex gap-1 text-sm">
            {(
              [
                ['combined', '合併計分（各遊戲加總）'],
                ['separate', '分開計分（每個遊戲各自排名）'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                className={`chip ${admin.score_mode === mode ? 'chip-on' : ''}`}
                onClick={() => admin.score_mode !== mode && void adminCall('/api/admin/event', { score_mode: mode }, 'PUT')}
              >
                {label}
              </button>
            ))}
          </span>
        </div>
        <div className="text-xs text-slate-400">
          {admin.score_mode === 'separate'
            ? '投影幕與手機顯示「目前遊戲」的分數與名次；大廳顯示各遊戲分數；頒獎台每個遊戲各一個。'
            : '投影幕與手機顯示所有遊戲的總分與名次。'}
          隨時可以切換，分數紀錄不受影響。
        </div>
        <ScoreTable teams={admin.teams} games={admin.games} separate={admin.score_mode === 'separate'} />
        <ManualAdjust admin={admin} />
      </div>

      <ScoreLog admin={admin} />

      <div className="card space-y-2">
        <div className="font-bold text-rose-300">重置</div>
        <div className="text-sm text-slate-400">每個遊戲也可以在自己的「規則設定」裡單獨重置。</div>
        <div className="flex flex-wrap gap-2">
          <button
            className="btn btn-danger"
            onClick={() =>
              confirm('清除所有遊戲進度與所有分數（含手動調整）？隊伍、玩家、題庫保留。') &&
              void adminCall('/api/admin/reset', { clear_manual_scores: true })
            }
          >
            清除所有進度與分數
          </button>
          <button
            className="btn btn-danger"
            onClick={() =>
              confirm('全部重來？清除所有進度、分數，並把所有玩家登出（隊伍與題庫保留）。') &&
              void adminCall('/api/admin/reset', { clear_manual_scores: true, clear_players: true })
            }
          >
            全部重來（含玩家）
          </button>
        </div>
      </div>
    </div>
  )
}

function ManualAdjust({ admin }: { admin: AdminState }) {
  const [teamId, setTeamId] = useState<number | ''>('')
  const [points, setPoints] = useState('5')
  const [note, setNote] = useState('')
  const separate = admin.score_mode === 'separate'
  const onScreen = admin.games.some((g) => g.key === admin.active_game) ? admin.active_game! : null
  const [gameKey, setGameKey] = useState<string>(onScreen ?? (separate ? admin.games[0]?.key ?? 'manual' : 'manual'))
  // Separate scoring: an adjustment has to belong to a game to count anywhere.
  useEffect(() => {
    if (separate && gameKey === 'manual') setGameKey(onScreen ?? admin.games[0]?.key ?? 'manual')
  }, [separate, gameKey, onScreen, admin.games])
  const submit = async (sign: 1 | -1) => {
    const p = Math.abs(Math.floor(Number(points)))
    if (!teamId || !p) return
    if (await adminCall('/api/admin/scores', { team_id: teamId, points: sign * p, note, game_key: gameKey })) setNote('')
  }
  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-slate-700 pt-3 text-sm">
      <label className="label">
        手動調整
        <select className="input" value={teamId} onChange={(e) => setTeamId(e.target.value ? Number(e.target.value) : '')}>
          <option value="">選隊伍</option>
          {admin.teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label className="label">
        計入
        <select className="input" value={gameKey} onChange={(e) => setGameKey(e.target.value)}>
          {!separate && <option value="manual">不分遊戲</option>}
          {admin.games.map((g) => (
            <option key={g.key} value={g.key}>
              {g.title}
            </option>
          ))}
        </select>
      </label>
      <label className="label w-20">
        分數
        <input className="input" type="number" min={1} value={points} onChange={(e) => setPoints(e.target.value)} />
      </label>
      <label className="label flex-1">
        原因（選填）
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button className="btn btn-success" disabled={!teamId} onClick={() => void submit(1)}>
        ＋加分
      </button>
      <button className="btn btn-danger" disabled={!teamId} onClick={() => void submit(-1)}>
        −扣分
      </button>
    </div>
  )
}

function ScoreLog({ admin }: { admin: AdminState }) {
  const [events, setEvents] = useState<ScoreEvent[]>([])
  const scoreKey = admin.teams.map((t) => `${t.id}:${t.score}`).join(',')
  useEffect(() => {
    api<ScoreEvent[]>('/api/admin/scores?limit=100', { admin: true }).then(setEvents).catch(() => {})
  }, [scoreKey])
  const gameTitle = (k: string) => admin.games.find((g) => g.key === k)?.title ?? (k === 'manual' ? '手動' : k)
  return (
    <div className="card space-y-2 lg:col-span-2">
      <div className="font-bold">得分紀錄</div>
      <div className="max-h-72 overflow-y-auto">
        <table className="w-full text-sm">
          <tbody>
            {events.map((e) => (
              <tr key={e.id} className="border-t border-slate-700/60">
                <td className="p-1.5 text-xs text-slate-500">{new Date(e.created_at).toLocaleTimeString()}</td>
                <td className="p-1.5">
                  <TeamChip team={teamById(admin.teams, e.team_id)} className="text-xs" />
                </td>
                <td className={`p-1.5 text-right font-bold tabular-nums ${e.points > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                  {e.points > 0 ? `+${e.points}` : e.points}
                </td>
                <td className="p-1.5 text-slate-400">
                  {e.reason === 'manual' && e.game_key !== 'manual' ? `手動・${gameTitle(e.game_key)}` : gameTitle(e.game_key)}
                </td>
                <td className="p-1.5">{e.note}</td>
                <td className="p-1.5 text-right">
                  {e.reason === 'manual' && (
                    <button
                      className="text-xs text-rose-300 underline"
                      onClick={() => confirm('刪除這筆手動調整？') && void adminCall(`/api/admin/scores/${e.id}`, undefined, 'DELETE')}
                    >
                      刪除
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!events.length && (
              <tr>
                <td className="p-3 text-slate-500">還沒有任何得分</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
