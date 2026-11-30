import { useEffect, useState } from 'react'
import { api } from '../api'
import { joinUrl, joinUrlIsLocal, TeamQR, teamJoinUrl } from '../components/JoinQR'
import type { PublicState } from '../types'

/** Printable sheet: one QR code per team (scan = join that team). */
export default function QrPage() {
  const [state, setState] = useState<PublicState | null>(null)
  useEffect(() => {
    void api<PublicState>('/api/state').then(setState)
  }, [])
  if (!state) return <div className="p-8 text-center text-slate-400">載入中…</div>
  const local = joinUrlIsLocal(joinUrl(state.join_url))
  return (
    <div className="min-h-full bg-white p-6 text-slate-900 print:p-0">
      <div className="mb-4 flex items-center gap-3 print:hidden">
        <h1 className="text-2xl font-black">各隊加入 QR code</h1>
        <button className="rounded-lg bg-slate-900 px-4 py-2 font-bold text-white" onClick={() => window.print()}>
          🖨 列印
        </button>
        <span className="text-sm text-slate-500">掃描後直接加入該隊，只需輸入名字。</span>
      </div>
      {local && <div className="mb-4 rounded bg-amber-100 p-3 text-amber-900 print:hidden">⚠️ 目前的加入網址是 localhost，手機無法開啟。請先在主持人「總覽」設定加入網址。</div>}
      {!state.teams.length && <div className="text-slate-500">還沒有隊伍。</div>}
      <div className="grid grid-cols-2 gap-6">
        {state.teams.map((t) => (
          <div key={t.id} className="flex flex-col items-center gap-2 break-inside-avoid">
            <TeamQR url={teamJoinUrl(state.join_url, t.id)} name={t.name} color={t.color} size={260} sub="掃描加入" />
            <div className="font-mono text-xs text-slate-500">{teamJoinUrl(state.join_url, t.id).replace(/^https?:\/\//, '')}</div>
          </div>
        ))}
      </div>
    </div>
  )
}
