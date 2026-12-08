import { useEffect, useState } from 'react'
import { api } from '../api'
import { Overview } from '../admin/Overview'
import { TeamsPlayers } from '../admin/TeamsPlayers'
import { ConnDot } from '../components/ConnDot'
import { GAME_FRONTENDS } from '../games/registry'
import { useLive } from '../lib/live'
import { adminToken, clearAdminToken, getPref, setAdminToken, setPref } from '../lib/sessions'

export default function AdminPage() {
  const [token, setToken] = useState<string | null>(() => adminToken())
  useEffect(() => {
    const onChange = () => setToken(adminToken())
    window.addEventListener('eos-admin-token', onChange)
    return () => window.removeEventListener('eos-admin-token', onChange)
  }, [])
  if (!token) return <Login />
  return <AdminShell token={token} />
}

function Login() {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      const r = await api<{ token: string }>('/api/admin/login', { body: { pin } })
      setAdminToken(r.token)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <form onSubmit={submit} className="mx-auto flex min-h-full max-w-xs flex-col justify-center gap-3 p-6">
      <h1 className="text-center text-2xl font-black">主持人登入</h1>
      <input className="input py-3 text-center text-2xl tracking-widest" type="password" inputMode="numeric" autoFocus value={pin} onChange={(e) => setPin(e.target.value)} placeholder="PIN" />
      {error && <div className="text-center text-rose-300">{error}</div>}
      <button className="btn btn-primary py-2">登入</button>
    </form>
  )
}

function AdminShell({ token }: { token: string }) {
  const live = useLive('admin', token, clearAdminToken)
  const admin = live.adminState
  const [tab, setTabState] = useState(() => getPref('eos.admin.tab') ?? 'overview')
  // Game tabs opened so far (see keepAdminMounted).
  const [opened, setOpened] = useState(() => new Set([tab]))
  const setTab = (t: string) => {
    setTabState(t)
    setPref('eos.admin.tab', t)
    setOpened((o) => (o.has(t) ? o : new Set(o).add(t)))
  }

  const gameTabs = (admin?.games ?? []).filter((g) => GAME_FRONTENDS[g.key])
  const activeGame = GAME_FRONTENDS[tab]
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-black">🎛 {admin?.event_title ?? '主持人'}</h1>
        <ConnDot live={live} />
        <nav className="flex flex-wrap gap-1">
          <button className={`tab ${tab === 'overview' ? 'tab-on' : ''}`} onClick={() => setTab('overview')}>
            總覽 / 比分
          </button>
          <button className={`tab ${tab === 'teams' ? 'tab-on' : ''}`} onClick={() => setTab('teams')}>
            隊伍與玩家 {admin && <span className="text-xs text-slate-400">({admin.players.length})</span>}
          </button>
          {gameTabs.map((g) => (
            <button key={g.key} className={`tab ${tab === g.key ? 'tab-on' : ''}`} onClick={() => setTab(g.key)}>
              {GAME_FRONTENDS[g.key].emoji} {g.title}
              {admin?.active_game === g.key && <span className="ml-1 inline-block h-2 w-2 rounded-full bg-emerald-400" title="投影中" />}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex gap-2 text-sm">
          <a className="btn" href="/display" target="_blank" rel="noreferrer">
            📽 投影幕
          </a>
          <a className="btn" href="/play" target="_blank" rel="noreferrer">
            📱 玩家頁
          </a>
          <a className="btn" href="/qr" target="_blank" rel="noreferrer" title="每隊一個 QR code，可列印">
            🔳 各隊 QR
          </a>
          <button
            className="btn"
            onClick={async () => {
              try {
                await api('/api/admin/logout', { admin: true, method: 'POST' })
              } catch {
                /* ignore */
              }
              clearAdminToken()
            }}
          >
            登出
          </button>
        </div>
      </header>
      {!admin ? (
        <div className="text-slate-400">連線中…</div>
      ) : tab === 'teams' ? (
        <TeamsPlayers admin={admin} />
      ) : activeGame?.keepAdminMounted ? null /* rendered below */ : activeGame ? (
        <activeGame.AdminPanel admin={admin} gameAdmin={(admin.games_admin[tab] as any) ?? null} live={live} />
      ) : (
        <Overview admin={admin} />
      )}
      {/* Panels that must survive tab switches (sing_guess's headphone audio):
          mounted once opened, then only hidden. */}
      {admin &&
        gameTabs
          .map((g) => GAME_FRONTENDS[g.key])
          .filter((g) => g.keepAdminMounted && (g.key === tab || opened.has(g.key)))
          .map((g) => (
            <div key={g.key} className={g.key === tab ? '' : 'hidden'}>
              <g.AdminPanel admin={admin} gameAdmin={(admin.games_admin[g.key] as any) ?? null} live={live} />
            </div>
          ))}
    </div>
  )
}
