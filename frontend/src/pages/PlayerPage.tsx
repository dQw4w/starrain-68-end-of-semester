import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import { ConnDot } from '../components/ConnDot'
import { rankTeams } from '../components/Scoreboard'
import { GAME_FRONTENDS } from '../games/registry'
import { useLive } from '../lib/live'
import { isPodium, podiumGame, scoreView } from '../lib/scoreView'
import { playerToken, setPlayerToken } from '../lib/sessions'
import type { Me, Team } from '../types'

export default function PlayerPage() {
  const [token, setToken] = useState<string | null>(() => playerToken())
  const [me, setMe] = useState<Me | null>(null)
  const [checking, setChecking] = useState(!!token)

  const logout = useCallback(() => {
    setPlayerToken(null)
    setToken(null)
    setMe(null)
  }, [])

  const loadMe = useCallback(
    async (t: string) => {
      try {
        setMe(await api<Me>('/api/players/me', { playerToken: t }))
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) logout()
      } finally {
        setChecking(false)
      }
    },
    [logout],
  )

  useEffect(() => {
    if (token) void loadMe(token)
  }, [token, loadMe])

  const live = useLive('player', me ? token : null, logout)

  useEffect(
    () =>
      live.subscribe((msg) => {
        if (msg.type === 'kicked') logout()
        else if (msg.type === 'me_changed' && token) void loadMe(token)
      }),
    [live, logout, loadMe, token],
  )

  // Team/name may be changed by the admin: refresh "me" whenever state changes.
  const myTeam = live.state?.teams.find((t) => t.id === me?.team_id)
  useEffect(() => {
    if (token && me && live.state && (!myTeam || myTeam.name !== me.team_name || myTeam.color !== me.team_color)) void loadMe(token)
  }, [live.state, myTeam, me, token, loadMe])

  useWakeLock(!!me)

  if (checking) return <div className="p-8 text-center text-slate-400">載入中…</div>
  if (!token || !me)
    return (
      <JoinForm
        onJoined={(t, m) => {
          setPlayerToken(t)
          setToken(t)
          setMe(m)
        }}
      />
    )

  const state = live.state
  const game = state?.active_game ? GAME_FRONTENDS[state.active_game] : undefined
  const view = state ? scoreView(state) : null
  // Separate scoring in the lobby: no single ranking, show each game's score.
  const perGame = !!view?.perGame
  const ranked = view ? (perGame ? [...view.teams].sort((a, b) => a.sort_order - b.sort_order) : rankTeams(view.teams)) : []
  const rank = perGame ? 0 : ranked.findIndex((t) => t.id === me.team_id) + 1
  const mine = ranked.find((t) => t.id === me.team_id)
  const breakdown = (t: Team) =>
    (state?.games ?? []).map((g) => `${GAME_FRONTENDS[g.key]?.emoji ?? g.title}${t.scores_by_game[g.key] ?? 0}`).join(' ')
  const podiumKey = podiumGame(state?.active_game)

  return (
    <div className="flex min-h-full flex-col" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <header className="flex items-center gap-2 px-4 py-2 text-white" style={{ backgroundColor: me.team_color }}>
        <div className="min-w-0 flex-1">
          <div className="truncate text-lg font-black">{me.name}</div>
          <div className="text-sm opacity-90">{me.team_name}</div>
        </div>
        <div className="text-right">
          {perGame ? (
            <div className="text-lg font-black tabular-nums">{mine ? breakdown(mine) : ''}</div>
          ) : (
            <div className="text-2xl font-black tabular-nums">{mine?.score ?? 0}</div>
          )}
          {rank > 0 && (
            <div className="text-xs opacity-90">
              {view?.gameKey ? `${GAME_FRONTENDS[view.gameKey]?.title ?? ''} ` : ''}第 {rank} 名
            </div>
          )}
        </div>
      </header>
      <main className="flex flex-1 flex-col items-center justify-center p-4">
        {!state ? (
          <div className="text-slate-400">連線中…</div>
        ) : isPodium(state.active_game) ? (
          <div className="w-full max-w-sm space-y-2">
            <div className="text-center text-3xl font-black">
              {podiumKey ? `🏆 ${GAME_FRONTENDS[podiumKey]?.title ?? ''} 排名` : '🏆 最終排名'}
            </div>
            {ranked.map((t, i) => (
              <div key={t.id} className={`flex items-center gap-3 rounded-xl px-4 py-3 text-white ${i === 0 ? 'text-2xl' : 'text-lg'}`} style={{ backgroundColor: t.color }}>
                <span className="w-8 font-black">{['🥇', '🥈', '🥉'][i] ?? i + 1}</span>
                <span className="flex-1 font-bold">{t.name}</span>
                <span className="font-black tabular-nums">{t.score}</span>
              </div>
            ))}
          </div>
        ) : game ? (
          <game.PlayerView state={state} game={state.game} live={live} me={me} />
        ) : (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <div className="text-6xl">🎉</div>
            <div className="text-2xl font-black">已加入 {me.team_name}！</div>
            <div className="text-slate-400">等待主持人開始遊戲…</div>
          </div>
        )}
      </main>
      <footer className="space-y-2 border-t border-slate-800 px-4 py-3">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
          {ranked.map((t) => (
            <span key={t.id} className={t.id === me.team_id ? 'font-black' : 'text-slate-400'}>
              <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: t.color }} />
              {t.name} {perGame ? breakdown(t) : t.score}
            </span>
          ))}
        </div>
        <div className="flex items-center justify-between">
          <ConnDot connected={live.connected} rtt={live.rtt} />
          <button
            className="text-xs text-slate-500 underline"
            onClick={async () => {
              if (!confirm('確定要離開？（之後需重新輸入名字加入）')) return
              try {
                await api('/api/players/me', { method: 'DELETE', playerToken: token })
              } catch {
                /* already gone */
              }
              logout()
            }}
          >
            離開 / 換隊
          </button>
        </div>
      </footer>
    </div>
  )
}

function JoinForm({ onJoined }: { onJoined: (token: string, me: Me) => void }) {
  const [teams, setTeams] = useState<Pick<Team, 'id' | 'name' | 'color'>[] | null>(null)
  const [name, setName] = useState('')
  // Each team has its own QR code (/play?team=ID): the team is chosen already.
  const qrTeam = Number(new URLSearchParams(location.search).get('team')) || null
  const [teamId, setTeamId] = useState<number | null>(qrTeam)
  const [choosing, setChoosing] = useState(!qrTeam)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const loadTeams = () => api<Team[]>('/api/teams').then(setTeams).catch(() => setTeams([]))
  useEffect(() => {
    void loadTeams()
    const id = window.setInterval(loadTeams, 5000)
    return () => window.clearInterval(id)
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !teamId) return
    setBusy(true)
    setError('')
    try {
      const r = await api<{ token: string }>('/api/players', { body: { name: name.trim(), team_id: teamId } })
      const me = await api<Me>('/api/players/me', { playerToken: r.token })
      onJoined(r.token, me)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-5 p-6">
      <h1 className="text-center text-3xl font-black">加入遊戲</h1>
      <label className="label text-base">
        你的名字（讓大家認得出來的名字）
        <input
          className="input py-3 text-lg"
          maxLength={20}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：王小明"
          autoComplete="nickname"
        />
      </label>
      {!choosing && teams && (() => {
        const t = teams.find((x) => x.id === teamId)
        if (!t) return null
        return (
          <div className="space-y-2 text-center">
            <div className="rounded-2xl px-3 py-6 text-3xl font-black text-white" style={{ backgroundColor: t.color }}>
              {t.name}
            </div>
            <button type="button" className="text-sm text-slate-400 underline" onClick={() => setChoosing(true)}>
              不是這一隊？
            </button>
          </div>
        )
      })()}
      <div className={`space-y-2 ${!choosing && teams?.some((x) => x.id === teamId) ? 'hidden' : ''}`}>
        <div className="text-slate-300">選擇隊伍</div>
        {teams === null ? (
          <div className="text-slate-500">載入中…</div>
        ) : teams.length === 0 ? (
          <div className="text-slate-500">主持人還沒建立隊伍，請稍候…</div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {teams.map((t) => (
              <button
                type="button"
                key={t.id}
                onClick={() => setTeamId(t.id)}
                className={`rounded-2xl px-3 py-5 text-xl font-black text-white transition ${teamId === t.id ? 'scale-105 ring-4 ring-white' : 'opacity-70'}`}
                style={{ backgroundColor: t.color }}
              >
                {t.name}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <div className="rounded-lg bg-rose-900/50 p-3 text-rose-200">{error}</div>}
      <button className="btn btn-primary py-3 text-xl" disabled={busy || !name.trim() || !teamId}>
        {busy ? '加入中…' : '加入'}
      </button>
    </form>
  )
}

/** Keep the phone screen on while playing (where supported). */
function useWakeLock(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !('wakeLock' in navigator)) return
    let lock: any = null
    const acquire = async () => {
      try {
        lock = await (navigator as any).wakeLock.request('screen')
      } catch {
        /* denied / unsupported */
      }
    }
    const onVis = () => document.visibilityState === 'visible' && void acquire()
    void acquire()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      lock?.release?.().catch?.(() => {})
    }
  }, [enabled])
}
