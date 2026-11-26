import { useEffect, useState } from 'react'
import { adminCall } from '../api'
import type { AdminPlayer, AdminState, Team } from '../types'

const PALETTE = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#9333ea', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5']
const DEFAULT_NAMES = ['紅隊', '藍隊', '綠隊', '黃隊', '紫隊', '青隊', '粉隊', '草綠隊', '橘隊', '靛隊']

export function TeamsPlayers({ admin }: { admin: AdminState }) {
  const [quickN, setQuickN] = useState('4')
  const addTeam = async (i: number) =>
    adminCall('/api/admin/teams', {
      name: nextName(admin.teams, i),
      color: PALETTE[i % PALETTE.length],
    })
  const quickCreate = async () => {
    const n = Math.min(10, Math.max(1, Number(quickN) || 0))
    for (let i = 0; i < n; i++) await addTeam(admin.teams.length + i)
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-lg font-bold">隊伍（{admin.teams.length}）</div>
          <button className="btn btn-primary" onClick={() => void addTeam(admin.teams.length)}>
            ＋ 新增隊伍
          </button>
          {!admin.teams.length && (
            <span className="flex items-center gap-2 text-sm">
              或一次建立
              <input className="input w-16" type="number" min={1} max={10} value={quickN} onChange={(e) => setQuickN(e.target.value)} />隊
              <button className="btn" onClick={() => void quickCreate()}>
                建立
              </button>
            </span>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {admin.teams.map((t) => (
            <TeamRow key={t.id} team={t} />
          ))}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {admin.teams.map((t) => (
          <div key={t.id} className="card space-y-2">
            <div className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full" style={{ backgroundColor: t.color }} />
              <span className="font-bold">{t.name}</span>
              <span className="text-sm text-slate-400">
                {admin.players.filter((p) => p.team_id === t.id).length} 人，
                {admin.players.filter((p) => p.team_id === t.id && p.online).length} 在線
              </span>
            </div>
            {admin.players
              .filter((p) => p.team_id === t.id)
              .map((p) => (
                <PlayerRow key={p.id} player={p} teams={admin.teams} />
              ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function nextName(teams: Team[], i: number) {
  const taken = new Set(teams.map((t) => t.name))
  for (let k = i; k < i + DEFAULT_NAMES.length; k++) {
    const n = DEFAULT_NAMES[k % DEFAULT_NAMES.length]
    if (!taken.has(n)) return n
  }
  return `第${teams.length + 1}隊`
}

function TeamRow({ team }: { team: Team }) {
  const [name, setName] = useState(team.name)
  const [color, setColor] = useState(team.color)
  useEffect(() => {
    setName(team.name)
    setColor(team.color)
  }, [team.name, team.color])
  const dirty = name !== team.name || color !== team.color
  return (
    <div className="flex items-center gap-2 rounded-lg bg-slate-900/60 p-2">
      <input type="color" className="h-9 w-10 cursor-pointer rounded border-0 bg-transparent" value={color} onChange={(e) => setColor(e.target.value)} />
      <input className="input min-w-0 flex-1" value={name} onChange={(e) => setName(e.target.value)} />
      {dirty && (
        <button className="btn btn-primary" onClick={() => void adminCall(`/api/admin/teams/${team.id}`, { name, color }, 'PUT')}>
          存
        </button>
      )}
      <button
        className="btn btn-danger"
        title="刪除隊伍"
        onClick={() =>
          confirm(`刪除「${team.name}」？隊上的玩家與這隊的所有得分都會一起刪除。`) && void adminCall(`/api/admin/teams/${team.id}`, undefined, 'DELETE')
        }
      >
        ✕
      </button>
    </div>
  )
}

function PlayerRow({ player, teams }: { player: AdminPlayer; teams: Team[] }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className={`h-2 w-2 shrink-0 rounded-full ${player.online ? 'bg-emerald-400' : 'bg-slate-600'}`} title={player.online ? '在線' : '離線'} />
      <span className="min-w-0 flex-1 truncate">{player.name}</span>
      <button
        className="text-xs text-slate-400 underline"
        onClick={() => {
          const n = prompt('新名字', player.name)
          if (n && n.trim() && n !== player.name) void adminCall(`/api/admin/players/${player.id}`, { name: n.trim() }, 'PUT')
        }}
      >
        改名
      </button>
      <select
        className="input py-0.5 text-xs"
        value={player.team_id}
        onChange={(e) => void adminCall(`/api/admin/players/${player.id}`, { team_id: Number(e.target.value) }, 'PUT')}
      >
        {teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      <button
        className="text-xs text-rose-300 underline"
        onClick={() => confirm(`把 ${player.name} 移出遊戲？`) && void adminCall(`/api/admin/players/${player.id}`, undefined, 'DELETE')}
      >
        移除
      </button>
    </div>
  )
}
