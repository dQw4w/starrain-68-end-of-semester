import { useEffect, useMemo, useState } from 'react'
import { adminCall, api } from '../../api'
import { TeamChip, teamById } from '../../components/TeamChip'
import { useTicker, type Live } from '../../lib/live'
import type { AdminState } from '../../types'
import type { AdminPanelProps } from '../types'
import { DG, fmtElapsed, fmtSeconds, STATUS_TEXT, type DGAdmin, type DGConfig, type DGQuestion, type DGTeam, type WordRow } from './types'
import { WordBank, useWords } from './WordBank'

const STATUS_LABEL = { ready: '準備中', active: '作畫 / 猜題中', revealed: '已公布' } as const
const STATUS_COLOR = { ready: 'bg-slate-600', active: 'bg-amber-600', revealed: 'bg-emerald-700' } as const

export function DrawGuessAdmin({ admin, gameAdmin, live }: AdminPanelProps<DGAdmin>) {
  const [tab, setTab] = useState<'control' | 'words' | 'settings'>('control')
  if (!gameAdmin) return <div className="text-slate-400">載入中…</div>
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {(
          [
            ['control', '🎛 控制台'],
            ['words', `📝 題庫 (${gameAdmin.word_count})`],
            ['settings', '⚙️ 規則設定'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={`tab ${tab === k ? 'tab-on' : ''}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'control' && <Control admin={admin} ga={gameAdmin} live={live} />}
      {tab === 'words' && <WordBank refreshKey={gameAdmin.word_count} />}
      {tab === 'settings' && <Settings cfg={gameAdmin.config} />}
    </div>
  )
}

// ------------------------------------------------------------------ control
function Control({ admin, ga, live }: { admin: AdminState; ga: DGAdmin; live: Live }) {
  const q = ga.question
  const inactive = admin.active_game !== 'draw_guess'
  const needsPicker = !q || q.status === 'revealed'
  return (
    <div className="space-y-4">
      {inactive && (
        <div className="flex items-center justify-between rounded-lg bg-amber-900/40 p-3 text-amber-200">
          <span>投影幕與玩家目前沒有顯示「你畫我猜」{needsPicker ? '，出題時會自動切換' : ''}。</span>
          <button className="btn" onClick={() => void adminCall('/api/admin/event', { set_active_game: true, active_game: 'draw_guess' }, 'PUT')}>
            現在切換
          </button>
        </div>
      )}
      {!admin.teams.length && <div className="rounded-lg bg-rose-900/40 p-3 text-rose-200">還沒有隊伍！先到「隊伍與玩家」建立隊伍。</div>}
      {q && <QuestionCard q={q} admin={admin} live={live} />}
      {needsPicker && <Picker ga={ga} />}
      <History ga={ga} admin={admin} />
    </div>
  )
}

function QuestionCard({ q, admin, live }: { q: DGQuestion; admin: AdminState; live: Live }) {
  const [busy, setBusy] = useState(false)
  const act = async (path: string, body?: unknown, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return
    setBusy(true)
    try {
      await adminCall(`${DG}/${path}`, body ?? {})
    } finally {
      setBusy(false)
    }
  }
  const pending = q.teams.filter((t) => t.status === 'pending').length
  // Auto-reveal waits for every team: correct, out of attempts, or DQ.
  const stillPlaying = q.teams.filter((t) => !['correct', 'out', 'dq', 'absent'].includes(t.status)).length
  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-lg font-black">第 {q.number} 題</span>
        <span className={`chip ${STATUS_COLOR[q.status]} text-white`}>{STATUS_LABEL[q.status]}</span>
        {q.status === 'active' && <Elapsed q={q} live={live} />}
        {pending > 0 && <span className="chip bg-amber-500 font-bold text-slate-900">{pending} 隊等待判定</span>}
        {q.status === 'active' && stillPlaying > 0 && <span className="text-sm text-slate-400">全部隊伍結束後自動公布答案（還有 {stillPlaying} 隊）</span>}
      </div>
      <div>
        <span className="text-4xl font-black">{q.word}</span>
        {!!q.aliases?.length && <span className="ml-3 text-sm text-slate-400">也接受：{q.aliases.join('、')}</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        {q.status === 'ready' && (
          <button className="btn btn-success px-5 py-3 text-lg" disabled={busy} onClick={() => void act('start')}>
            ▶ 開始（畫家手機顯示題目、開始計時）
          </button>
        )}
        {q.status !== 'revealed' && (
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(
                'reveal',
                undefined,
                q.status === 'ready'
                  ? '還沒開始，確定直接公布答案？'
                  : stillPlaying
                    ? `還有 ${stillPlaying} 隊沒結束（沒答對、機會沒用完、也沒 DQ），確定現在公布答案？`
                    : undefined,
              )
            }
          >
            公布答案
          </button>
        )}
        <button className="btn btn-danger" disabled={busy} onClick={() => void act('delete-question', undefined, '刪除這一題？（這題的分數會一起刪除）')}>
          刪除本題
        </button>
      </div>
      <div className="space-y-2">
        {q.teams.map((t) => (
          <TeamRow key={t.team_id} t={t} q={q} admin={admin} />
        ))}
      </div>
    </div>
  )
}

function Elapsed({ q, live }: { q: DGQuestion; live: Live }) {
  useTicker(500)
  const now = live.clock.serverNow()
  if (q.ends_at_ms) {
    const left = q.ends_at_ms - now
    return <span className="font-mono text-lg tabular-nums">{left > 0 ? `剩 ${fmtElapsed(left + 999)}` : '時間到'}</span>
  }
  return <span className="font-mono text-lg tabular-nums">{fmtElapsed(now - (q.started_at_ms ?? now))}</span>
}

function TeamRow({ t, q, admin }: { t: DGTeam; q: DGQuestion; admin: AdminState }) {
  const team = teamById(admin.teams, t.team_id)
  const members = admin.players.filter((p) => p.team_id === t.team_id)
  const call = (path: string, body: unknown, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return
    void adminCall(`${DG}/${path}`, body)
  }
  const open = q.status !== 'revealed'
  return (
    <div className={`rounded-lg p-3 ${t.status === 'pending' ? 'bg-amber-900/40 ring-2 ring-amber-400' : t.dq ? 'bg-rose-950/60' : 'bg-slate-900/60'}`}>
      <div className="flex flex-wrap items-center gap-3">
        <TeamChip team={team} />
        <label className="flex items-center gap-1 text-sm text-slate-300">
          猜題者
          <select
            className="input w-auto py-1"
            value={t.guesser_player_id ?? ''}
            disabled={!open}
            onChange={(e) => call('guesser', { team_id: t.team_id, player_id: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">—</option>
            {members.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.online ? '' : '（離線）'}
              </option>
            ))}
            {t.guesser_player_id && !members.some((p) => p.id === t.guesser_player_id) && <option value={t.guesser_player_id}>{t.guesser_name}</option>}
          </select>
        </label>
        {!t.guesser_player_id && t.status !== 'absent' && q.status !== 'revealed' && <span className="text-sm font-bold text-rose-300">⚠️ 請指定猜題者</span>}
        <span className={`font-bold ${t.status === 'correct' ? 'text-emerald-300' : t.status === 'pending' ? 'text-amber-300' : t.status === 'dq' || t.status === 'out' ? 'text-rose-300' : 'text-slate-300'}`}>
          {t.status === 'correct' ? `✔ 第 ${t.rank} 名（第 ${t.attempt_no} 次・${fmtSeconds(t.correct_after_ms)}）` : STATUS_TEXT[t.status]}
        </span>
        {(t.points > 0 || t.bonus > 0) && (
          <span className={`font-black ${t.held ? 'text-slate-400' : 'text-emerald-300'}`}>
            +{t.points}
            {t.bonus > 0 && <span className={t.held ? '' : 'text-amber-300'}> +{t.bonus}</span>}
            {t.held && (
              <span className="ml-1 text-xs font-bold text-amber-300" title="有更早送出的答案還沒判定，名次可能會變；判定完才公布、才計分">
                ⏳ 暫不公布
              </span>
            )}
          </span>
        )}
        <span className="ml-auto flex flex-wrap gap-2 text-sm">
          {t.attempts.length > 0 && (
            <button className="btn" title="撤銷這隊最後一個判定（或收回還沒判定的答案）" onClick={() => call('undo', { team_id: t.team_id })}>
              ↶ 撤銷
            </button>
          )}
          {q.status !== 'ready' && t.status !== 'correct' && t.status !== 'pending' && (
            <button className="btn" title="例如猜題者用說的答對" onClick={() => call('host-correct', { team_id: t.team_id }, `判定「${team?.name}」答對？（算一次機會，以現在的時間計算名次）`)}>
              ✔ 主持人判對
            </button>
          )}
          <button
            className={`btn ${t.dq ? 'btn-danger' : ''}`}
            onClick={() => call('dq', { team_id: t.team_id, dq: !t.dq }, t.dq ? `取消「${team?.name}」的 DQ？` : `「${team?.name}」本題違規 DQ（0 分）？`)}
          >
            {t.dq ? '取消 DQ' : '🚫 DQ'}
          </button>
        </span>
      </div>
      {t.attempts.length > 0 && (
        <ol className="mt-2 space-y-1">
          {t.attempts.map((a, i) => (
            <li key={a.id ?? i} className="flex flex-wrap items-center gap-2">
              <span className="w-5 text-slate-500">{i + 1}.</span>
              <span className={`text-lg font-bold ${a.verdict === 'wrong' ? 'text-rose-300 line-through' : a.verdict === 'correct' ? 'text-emerald-300' : ''}`}>{a.text}</span>
              <span className="text-xs text-slate-400">
                {a.player_name} · {fmtSeconds(a.after_ms)}
                {a.auto && ' · 自動判定'}
              </span>
              {a.verdict === 'pending' && a.id != null && (
                <span className="flex gap-2">
                  <button className="btn btn-success px-4" onClick={() => call('judge', { guess_id: a.id, correct: true })}>
                    ✔ 答對
                  </button>
                  <button className="btn btn-danger px-4" onClick={() => call('judge', { guess_id: a.id, correct: false })}>
                    ✘ 答錯
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function Picker({ ga }: { ga: DGAdmin }) {
  const { words } = useWords(ga.word_count)
  const [category, setCategory] = useState('')
  const [unused, setUnused] = useState(true)
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<WordRow | null>(null)
  const [custom, setCustom] = useState('')
  const [customAliases, setCustomAliases] = useState('')
  const categories = useMemo(() => [...new Set(words.map((w) => w.category).filter(Boolean))], [words])
  const list = words.filter(
    (w) => (!category || w.category === category) && (!unused || w.times_used === 0) && (!search || w.word.includes(search) || w.aliases.some((a) => a.includes(search))),
  )

  const random = async () => {
    try {
      const params = new URLSearchParams({ unused: String(unused) })
      if (category) params.set('category', category)
      if (picked) params.set('exclude', String(picked.id))
      setPicked(await api<WordRow>(`${DG}/random?${params}`, { admin: true }))
      setCustom('')
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
    }
  }
  const create = async () => {
    const body = custom.trim()
      ? { word: custom.trim(), aliases: customAliases.split(/[,，、]/).map((s) => s.trim()).filter(Boolean) }
      : picked
        ? { word_id: picked.id }
        : null
    if (!body) return
    if ((await adminCall(`${DG}/question`, body)) !== undefined) {
      setPicked(null)
      setCustom('')
      setCustomAliases('')
    }
  }

  return (
    <div className="card space-y-3">
      <div className="font-bold">出下一題（所有隊伍同一個題目）</div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select className="input w-auto py-1" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">全部分類</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={unused} onChange={(e) => setUnused(e.target.checked)} />
          只顯示沒出過的
        </label>
        <input className="input w-40 py-1" placeholder="搜尋" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn" onClick={() => void random()}>
          🎲 隨機
        </button>
      </div>
      <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
        {list.map((w) => (
          <button
            key={w.id}
            className={`chip ${picked?.id === w.id && !custom ? 'chip-on' : ''}`}
            onClick={() => {
              setPicked(w)
              setCustom('')
            }}
          >
            {w.word}
            {w.times_used > 0 && <span className="ml-1 text-xs text-slate-400">×{w.times_used}</span>}
          </button>
        ))}
        {!list.length && <span className="text-sm text-slate-500">{words.length ? '沒有符合條件的詞' : '題庫是空的：到「題庫」新增，或直接在下面輸入題目'}</span>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="label">
          或直接輸入題目
          <input className="input" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="例如：長頸鹿" />
        </label>
        <label className="label flex-1">
          也接受的答案（逗號分隔，選填）
          <input className="input" value={customAliases} onChange={(e) => setCustomAliases(e.target.value)} placeholder="例如：麒麟鹿" />
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button className="btn btn-primary px-5 py-3 text-lg" disabled={!custom.trim() && !picked} onClick={() => void create()}>
          出題：{custom.trim() || picked?.word || '（請選擇）'}
        </button>
        <span className="text-sm text-slate-400">出題後先準備，按「開始」才會把題目傳給畫家。猜題者會在各隊自動輪替。</span>
      </div>
    </div>
  )
}

function History({ ga, admin }: { ga: DGAdmin; admin: AdminState }) {
  const past = ga.history.filter((h) => h.id !== ga.question?.id || ga.question?.status === 'revealed')
  if (!past.length) return null
  return (
    <div className="card">
      <div className="mb-2 font-bold">已出過的題目</div>
      <table className="w-full text-sm">
        <thead className="text-left text-slate-400">
          <tr>
            <th className="p-1">#</th>
            <th className="p-1">題目</th>
            {admin.teams.map((t) => (
              <th key={t.id} className="p-1">
                <TeamChip team={t} className="text-xs" />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {past.map((h) => (
            <tr key={h.id} className="border-t border-slate-700/60">
              <td className="p-1 text-slate-400">{h.number}</td>
              <td className="p-1 font-bold">{h.word}</td>
              {admin.teams.map((t) => (
                <td key={t.id} className="p-1 tabular-nums">
                  {h.points[String(t.id)] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ----------------------------------------------------------------- settings
function Settings({ cfg }: { cfg: DGConfig }) {
  const toText = (a: number[]) => a.join(', ')
  const [d, setD] = useState({ ...cfg, attempt_points_text: toText(cfg.attempt_points), rank_bonus_text: toText(cfg.rank_bonus) })
  useEffect(() => setD({ ...cfg, attempt_points_text: toText(cfg.attempt_points), rank_bonus_text: toText(cfg.rank_bonus) }), [cfg])
  const nums = (s: string) =>
    s
      .split(/[,，\s]+/)
      .filter(Boolean)
      .map(Number)
  const save = () => {
    const attempt_points = nums(d.attempt_points_text)
    const rank_bonus = nums(d.rank_bonus_text)
    if (!attempt_points.length || [...attempt_points, ...rank_bonus].some((n) => !Number.isInteger(n))) return alert('分數請輸入整數，用逗號分隔')
    void adminCall(
      `${DG}/config`,
      { max_attempts: d.max_attempts, attempt_points, rank_bonus, time_limit_sec: d.time_limit_sec, auto_exact: d.auto_exact, auto_reveal: d.auto_reveal, category_hint: d.category_hint },
      'PUT',
    )
  }
  return (
    <div className="card max-w-2xl space-y-4">
      <label className="label">
        每題猜題機會（次）
        <input className="input w-32" type="number" min={1} max={10} value={d.max_attempts} onChange={(e) => setD({ ...d, max_attempts: Number(e.target.value) })} />
      </label>
      <label className="label">
        第 1、2、3… 次猜中的得分
        <input className="input" value={d.attempt_points_text} onChange={(e) => setD({ ...d, attempt_points_text: e.target.value })} placeholder="30, 20, 10" />
      </label>
      <label className="label">
        速度加分：第 1、2、3… 個猜中的隊伍
        <input className="input" value={d.rank_bonus_text} onChange={(e) => setD({ ...d, rank_bonus_text: e.target.value })} placeholder="15, 10, 5" />
        <span className="text-xs text-slate-400">以答案送出的時間排名（不是主持人判定的時間）。DQ 的隊伍不列入排名。</span>
      </label>
      <label className="label">
        每題時間限制（秒，0 = 不限時）
        <input className="input w-32" type="number" min={0} max={3600} value={d.time_limit_sec} onChange={(e) => setD({ ...d, time_limit_sec: Number(e.target.value) })} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={d.auto_exact} onChange={(e) => setD({ ...d, auto_exact: e.target.checked })} />
        答案和題目（或「也接受的答案」）完全一樣時自動判對（忽略大小寫、空格、標點）
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={d.auto_reveal} onChange={(e) => setD({ ...d, auto_reveal: e.target.checked })} />
        所有隊伍都結束（答對、機會用完或 DQ）時自動公布答案；時間到只會停止作答，答案由主持人公布
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={d.category_hint} onChange={(e) => setD({ ...d, category_hint: e.target.checked })} />
        分類提示：題目開始後，在投影幕和猜題者手機顯示題目的分類（題庫裡的分類；自己輸入的題目沒有分類）
      </label>
      <div className="flex gap-2">
        <button className="btn btn-primary" onClick={save}>
          儲存
        </button>
        <button
          className="btn btn-danger ml-auto"
          onClick={() => {
            if (confirm('清除「你畫我猜」所有題目紀錄與分數？（題庫保留）')) void adminCall('/api/admin/reset', { game_key: 'draw_guess' })
          }}
        >
          重置這個遊戲
        </button>
      </div>
    </div>
  )
}
