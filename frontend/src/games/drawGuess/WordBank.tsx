import { useEffect, useMemo, useState } from 'react'
import { adminCall, api } from '../../api'
import { DG, type WordRow } from './types'

export function useWords(refreshKey: unknown) {
  const [words, setWords] = useState<WordRow[]>([])
  const [loading, setLoading] = useState(true)
  const reload = async () => {
    try {
      setWords(await api<WordRow[]>(`${DG}/words`, { admin: true }))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void reload()
  }, [refreshKey])
  return { words, loading, reload }
}

const splitAliases = (s: string) =>
  s
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean)

export function WordBank({ refreshKey }: { refreshKey: unknown }) {
  const { words, loading, reload } = useWords(refreshKey)
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const categories = useMemo(() => [...new Set(words.map((w) => w.category).filter(Boolean))], [words])
  const list = words.filter((w) => (!category || w.category === category) && (!search || w.word.includes(search) || w.aliases.some((a) => a.includes(search))))

  return (
    <div className="space-y-4">
      <AddWord categories={categories} onDone={reload} />
      <ImportWords onDone={reload} />
      <div className="card space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-bold">共 {words.length} 個詞</span>
          <select className="input w-auto py-1" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">全部分類</option>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <input className="input w-40 py-1" placeholder="搜尋" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {loading ? (
          <div className="text-slate-400">載入中…</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-slate-400">
              <tr>
                <th className="p-2">題目</th>
                <th className="p-2">也接受的答案</th>
                <th className="p-2">分類</th>
                <th className="p-2">出過</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {list.map((w) => (
                <WordRowView key={w.id} w={w} categories={categories} onDone={reload} />
              ))}
              {!list.length && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-slate-500">
                    {words.length ? '沒有符合條件的詞' : '題庫是空的，先新增或匯入幾個詞吧！'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function AddWord({ categories, onDone }: { categories: string[]; onDone: () => void }) {
  const [word, setWord] = useState('')
  const [aliases, setAliases] = useState('')
  const [category, setCategory] = useState('')
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!word.trim()) return
    if ((await adminCall(`${DG}/words`, { word, aliases: splitAliases(aliases), category })) !== undefined) {
      setWord('')
      setAliases('')
      onDone()
    }
  }
  return (
    <form onSubmit={add} className="card flex flex-wrap items-end gap-2">
      <label className="label">
        題目
        <input className="input" value={word} onChange={(e) => setWord(e.target.value)} placeholder="長頸鹿" />
      </label>
      <label className="label flex-1">
        也接受的答案（逗號分隔）
        <input className="input" value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="麒麟鹿" />
      </label>
      <label className="label">
        分類
        <input className="input w-32" list="dg-categories" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="動物" />
        <datalist id="dg-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </label>
      <button className="btn btn-primary" disabled={!word.trim()}>
        ＋ 新增
      </button>
    </form>
  )
}

function ImportWords({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [category, setCategory] = useState('')
  if (!open)
    return (
      <button className="btn" onClick={() => setOpen(true)}>
        批次匯入…
      </button>
    )
  return (
    <div className="card space-y-2">
      <div className="font-bold">批次匯入</div>
      <div className="text-sm text-slate-400">一行一個題目；同一行逗號後面是「也接受的答案」。已存在的題目會略過。</div>
      <textarea className="input h-40 font-mono" value={text} onChange={(e) => setText(e.target.value)} placeholder={'長頸鹿, 麒麟鹿\n珍珠奶茶, 珍奶\n台北101'} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="label">
          分類（套用到全部，選填）
          <input className="input w-40" value={category} onChange={(e) => setCategory(e.target.value)} />
        </label>
        <button
          className="btn btn-primary"
          disabled={!text.trim()}
          onClick={async () => {
            const r = await adminCall<{ added: number; skipped: number }>(`${DG}/words-import`, { text, category })
            if (r) {
              alert(`新增 ${r.added} 個，略過 ${r.skipped} 個（已存在）`)
              setText('')
              setOpen(false)
              onDone()
            }
          }}
        >
          匯入
        </button>
        <button className="btn" onClick={() => setOpen(false)}>
          取消
        </button>
      </div>
    </div>
  )
}

function WordRowView({ w, categories, onDone }: { w: WordRow; categories: string[]; onDone: () => void }) {
  const [edit, setEdit] = useState(false)
  const [word, setWord] = useState(w.word)
  const [aliases, setAliases] = useState(w.aliases.join(', '))
  const [category, setCategory] = useState(w.category)
  useEffect(() => {
    setWord(w.word)
    setAliases(w.aliases.join(', '))
    setCategory(w.category)
  }, [w])
  if (edit)
    return (
      <tr className="border-t border-slate-700/60">
        <td className="p-2">
          <input className="input py-1" value={word} onChange={(e) => setWord(e.target.value)} />
        </td>
        <td className="p-2">
          <input className="input py-1" value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </td>
        <td className="p-2">
          <input className="input w-28 py-1" list="dg-categories" value={category} onChange={(e) => setCategory(e.target.value)} />
          <datalist id="dg-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </td>
        <td className="p-2 text-slate-400">{w.times_used || ''}</td>
        <td className="space-x-1 whitespace-nowrap p-2 text-right">
          <button
            className="btn btn-primary"
            onClick={async () => {
              if ((await adminCall(`${DG}/words/${w.id}`, { word, aliases: splitAliases(aliases), category }, 'PUT')) !== undefined) {
                setEdit(false)
                onDone()
              }
            }}
          >
            儲存
          </button>
          <button className="btn" onClick={() => setEdit(false)}>
            取消
          </button>
        </td>
      </tr>
    )
  return (
    <tr className="border-t border-slate-700/60">
      <td className="p-2 font-bold">{w.word}</td>
      <td className="p-2 text-slate-300">{w.aliases.join('、')}</td>
      <td className="p-2">{w.category}</td>
      <td className="p-2 text-slate-400">{w.times_used || ''}</td>
      <td className="space-x-1 whitespace-nowrap p-2 text-right">
        <button className="btn" onClick={() => setEdit(true)}>
          ✎
        </button>
        <button
          className="btn btn-danger"
          onClick={async () => {
            if (confirm(`刪除「${w.word}」？`) && (await adminCall(`${DG}/words/${w.id}`, undefined, 'DELETE')) !== undefined) onDone()
          }}
        >
          🗑
        </button>
      </td>
    </tr>
  )
}
