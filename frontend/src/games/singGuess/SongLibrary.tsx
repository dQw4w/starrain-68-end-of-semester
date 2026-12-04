import { useEffect, useMemo, useRef, useState } from 'react'
import { api, adminCall } from '../../api'
import { Stars } from '../../components/Stars'
import { YouTubePlayer, type YouTubeHandle } from '../../components/YouTubePlayer'
import { formatTime, parseTime } from '../../lib/time'
import { LANGUAGE_SUGGESTIONS, SG, type RevealSong, type SongRow } from './types'

export function useSongs(refreshKey: unknown) {
  const [songs, setSongs] = useState<SongRow[]>([])
  const [loading, setLoading] = useState(true)
  const reload = async () => {
    try {
      setSongs(await api<SongRow[]>(`${SG}/songs`, { admin: true }))
    } catch {
      /* 401 handled globally */
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void reload()
  }, [refreshKey])
  return { songs, loading, reload }
}

export interface SongFilter {
  q: string
  languages: string[]
  difficulties: number[]
  unplayed: boolean
}

export const emptyFilter: SongFilter = { q: '', languages: [], difficulties: [], unplayed: false }

export function applyFilter(songs: SongRow[], f: SongFilter) {
  const q = f.q.trim().toLowerCase()
  return songs.filter(
    (s) =>
      (!q || s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)) &&
      (!f.languages.length || f.languages.includes(s.language)) &&
      (!f.difficulties.length || f.difficulties.includes(s.difficulty)) &&
      (!f.unplayed || s.times_played === 0),
  )
}

function toggle<T>(arr: T[], v: T) {
  return arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]
}

export function FilterBar({ songs, filter, onChange }: { songs: SongRow[]; filter: SongFilter; onChange: (f: SongFilter) => void }) {
  const languages = useMemo(() => [...new Set(songs.map((s) => s.language).filter(Boolean))].sort(), [songs])
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <input className="input w-44" placeholder="搜尋歌名 / 歌手" value={filter.q} onChange={(e) => onChange({ ...filter, q: e.target.value })} />
      {languages.map((l) => (
        <button key={l} className={`chip ${filter.languages.includes(l) ? 'chip-on' : ''}`} onClick={() => onChange({ ...filter, languages: toggle(filter.languages, l) })}>
          {l}
        </button>
      ))}
      <span className="mx-1 text-slate-600">|</span>
      {[1, 2, 3, 4, 5].map((d) => (
        <button key={d} className={`chip ${filter.difficulties.includes(d) ? 'chip-on' : ''}`} onClick={() => onChange({ ...filter, difficulties: toggle(filter.difficulties, d) })}>
          {d}★
        </button>
      ))}
      <label className="ml-1 flex items-center gap-1 text-slate-300">
        <input type="checkbox" checked={filter.unplayed} onChange={(e) => onChange({ ...filter, unplayed: e.target.checked })} />
        只顯示未出過
      </label>
    </div>
  )
}

export function SongLibrary({ refreshKey }: { refreshKey: unknown }) {
  const { songs, loading, reload } = useSongs(refreshKey)
  const [filter, setFilter] = useState<SongFilter>(emptyFilter)
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [showImport, setShowImport] = useState(false)
  const list = applyFilter(songs, filter)
  const ytOnly = songs.filter((s) => s.youtube_id && !s.has_audio)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" onClick={() => setEditing('new')}>
          ＋ 新增歌曲
        </button>
        <button className="btn" onClick={() => setShowImport((v) => !v)}>
          匯入 / 匯出
        </button>
        {ytOnly.length > 0 && <BulkYoutubeAudio songs={ytOnly} onProgress={reload} />}
        <span className="text-sm text-slate-400">
          共 {songs.length} 首，有音檔 {songs.filter((s) => s.has_audio).length} 首
        </span>
      </div>
      {showImport && <ImportExport onDone={reload} />}
      <FilterBar songs={songs} filter={filter} onChange={setFilter} />
      {loading ? (
        <div className="text-slate-400">載入中…</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-slate-400">
              <tr>
                <th className="p-2">歌名</th>
                <th className="p-2">歌手</th>
                <th className="p-2">語言</th>
                <th className="p-2">難度</th>
                <th className="p-2">音源</th>
                <th className="p-2">出過</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} className="cursor-pointer border-t border-slate-700/60 hover:bg-slate-800" onClick={() => setEditing(s.id)}>
                  <td className="p-2 font-bold">{s.title}</td>
                  <td className="p-2 text-slate-300">{s.artist}</td>
                  <td className="p-2">{s.language}</td>
                  <td className="p-2">
                    <Stars value={s.difficulty} />
                  </td>
                  <td className="p-2 text-xs">
                    {s.has_audio ? <span className="text-emerald-300">音檔 ✓</span> : <span className="text-amber-300">無音檔</span>}
                    {s.youtube_id && <span className="ml-2 text-rose-300">YT ✓</span>}
                  </td>
                  <td className="p-2 text-slate-400">{s.times_played || ''}</td>
                </tr>
              ))}
              {!list.length && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500">
                    {songs.length ? '沒有符合條件的歌曲' : '題庫是空的，先新增幾首歌吧！'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {editing !== null && (
        <SongEditor
          songId={editing === 'new' ? null : editing}
          languages={[...new Set([...LANGUAGE_SUGGESTIONS, ...songs.map((s) => s.language)])].filter(Boolean)}
          onClose={() => {
            setEditing(null)
            void reload()
          }}
        />
      )}
    </div>
  )
}

/** Downloads the YouTube audio for every song that has a link but no file, one at a time. */
function BulkYoutubeAudio({ songs, onProgress }: { songs: SongRow[]; onProgress: () => void | Promise<void> }) {
  const [running, setRunning] = useState<{ done: number; total: number; current: string; failed: string[] } | null>(null)

  const run = async () => {
    if (!confirm(`用 yt-dlp 為 ${songs.length} 首只有 YouTube 連結的歌曲下載音檔？\n每首約 10–30 秒。`)) return
    const queue = [...songs]
    const failed: string[] = []
    for (let i = 0; i < queue.length; i++) {
      const s = queue[i]
      setRunning({ done: i, total: queue.length, current: s.title, failed: [...failed] })
      try {
        await api(`${SG}/songs/${s.id}/audio-from-youtube`, { admin: true, method: 'POST' })
      } catch (e) {
        failed.push(`${s.title}：${e instanceof Error ? e.message : String(e)}`)
      }
      await onProgress()
    }
    setRunning(null)
    alert(failed.length ? `完成，${failed.length} 首失敗：\n\n${failed.join('\n')}` : `完成！已下載 ${queue.length} 首。`)
  }

  if (running)
    return (
      <span className="chip chip-on">
        ⬇ 下載中 {running.done + 1}/{running.total}：{running.current}
        {running.failed.length > 0 && <span className="ml-2 text-rose-300">（{running.failed.length} 失敗）</span>}
      </span>
    )
  return (
    <button className="btn" onClick={() => void run()} title="用 yt-dlp 從 YouTube 下載音檔並存入資料庫">
      ⬇ 從 YouTube 補齊音檔（{songs.length} 首）
    </button>
  )
}

function ImportExport({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState('')
  const doExport = async () => {
    const data = await api(`${SG}/songs-export`, { admin: true })
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `songs-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const doImport = async () => {
    let arr: unknown
    try {
      arr = JSON.parse(text)
    } catch {
      alert('JSON 格式錯誤')
      return
    }
    if (!Array.isArray(arr)) return alert('需要是陣列')
    const r = await adminCall<{ imported: number }>(`${SG}/songs-import`, arr)
    if (r) {
      alert(`已匯入 ${r.imported} 首`)
      setText('')
      onDone()
    }
  }
  return (
    <div className="card space-y-2 text-sm">
      <div className="text-slate-300">
        匯出：下載題庫 JSON 備份（不含音檔本身）。匯入：貼上 JSON 陣列，每筆至少要有 <code>title</code>，可選{' '}
        <code>artist, language, difficulty, youtube, video_start_sec, audio_start_sec, reveal_start_sec, cover_url, notes</code>。音檔需在匯入後逐首上傳。
      </div>
      <button className="btn" onClick={() => void doExport()}>
        ⬇ 匯出 JSON
      </button>
      <textarea
        className="input h-32 w-full font-mono text-xs"
        placeholder='[{"title": "小幸運", "artist": "田馥甄", "language": "華語", "difficulty": 2, "youtube": "https://youtu.be/..."}]'
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button className="btn btn-primary" disabled={!text.trim()} onClick={() => void doImport()}>
        ⬆ 匯入
      </button>
    </div>
  )
}

interface Draft {
  title: string
  artist: string
  language: string
  difficulty: number
  youtube: string
  video_start: string
  audio_start: string
  reveal_start: string
  cover_url: string
  notes: string
}

function SongEditor({ songId, languages, onClose }: { songId: number | null; languages: string[]; onClose: () => void }) {
  const [id, setId] = useState<number | null>(songId)
  const [song, setSong] = useState<RevealSong | null>(null)
  const [d, setD] = useState<Draft>({ title: '', artist: '', language: '', difficulty: 3, youtube: '', video_start: '0', audio_start: '0', reveal_start: '', cover_url: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [fetchingYt, setFetchingYt] = useState(false)
  const [dirty, setDirty] = useState(false)
  const audio = useRef<HTMLAudioElement>(null)
  const yt = useRef<YouTubeHandle>(null)

  const load = async (sid: number) => {
    const s = await api<RevealSong>(`${SG}/songs/${sid}`, { admin: true })
    setSong(s)
    setD({
      title: s.title,
      artist: s.artist,
      language: s.language,
      difficulty: s.difficulty,
      youtube: s.youtube_id ? `https://youtu.be/${s.youtube_id}` : '',
      video_start: formatTime(s.video_start_sec),
      audio_start: formatTime(s.audio_start_sec),
      reveal_start: s.reveal_start_sec == null ? '' : formatTime(s.reveal_start_sec),
      cover_url: s.cover_url && !s.cover_url.includes('ytimg.com') ? s.cover_url : '',
      notes: s.notes,
    })
    setDirty(false)
  }
  useEffect(() => {
    if (songId) void load(songId)
  }, [songId])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setD((p) => ({ ...p, [k]: v }))
    setDirty(true)
  }

  const save = async (close: boolean) => {
    const vs = parseTime(d.video_start)
    const as = parseTime(d.audio_start)
    const rs = d.reveal_start.trim() ? parseTime(d.reveal_start) : null
    if (!d.title.trim()) return alert('請輸入歌名')
    if (vs === null || as === null || (d.reveal_start.trim() && rs === null)) return alert('時間格式錯誤（例如 1:23 或 83）')
    const body = {
      title: d.title,
      artist: d.artist,
      language: d.language,
      difficulty: d.difficulty,
      youtube: d.youtube || null,
      video_start_sec: vs,
      audio_start_sec: as,
      reveal_start_sec: rs,
      cover_url: d.cover_url || null,
      notes: d.notes,
    }
    setSaving(true)
    try {
      if (id) {
        await api(`${SG}/songs/${id}`, { admin: true, method: 'PUT', body })
        await load(id)
      } else {
        const r = await api<{ id: number }>(`${SG}/songs`, { admin: true, body })
        setId(r.id)
        await load(r.id)
      }
      if (close) onClose()
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const upload = async (file: File) => {
    if (!id) return
    const form = new FormData()
    form.append('file', file)
    setUploading(true)
    try {
      await api(`${SG}/songs/${id}/audio`, { admin: true, form, method: 'POST' })
      await load(id)
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
    } finally {
      setUploading(false)
    }
  }

  const fetchFromYoutube = async () => {
    if (!id) return
    if (dirty) await save(false) // the server downloads the *saved* YouTube link
    setFetchingYt(true)
    try {
      await api(`${SG}/songs/${id}/audio-from-youtube`, { admin: true, method: 'POST' })
      await load(id)
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
    } finally {
      setFetchingYt(false)
    }
  }

  const remove = async () => {
    if (!id || !confirm(`確定刪除「${d.title}」？`)) return
    if (await adminCall(`${SG}/songs/${id}`, undefined, 'DELETE')) onClose()
  }

  const ytId = song?.youtube_id
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4" onClick={onClose}>
      <div className="card my-8 w-full max-w-2xl space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-xl font-black">{id ? '編輯歌曲' : '新增歌曲'}</h3>
          <button className="btn" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="label col-span-2 sm:col-span-1">
            歌名 *
            <input className="input" value={d.title} onChange={(e) => set('title', e.target.value)} autoFocus />
          </label>
          <label className="label col-span-2 sm:col-span-1">
            歌手
            <input className="input" value={d.artist} onChange={(e) => set('artist', e.target.value)} />
          </label>
          <label className="label">
            語言
            <input className="input" list="sg-langs" value={d.language} onChange={(e) => set('language', e.target.value)} />
            <datalist id="sg-langs">
              {languages.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </label>
          <div className="label">
            難度
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" className={`chip ${d.difficulty === n ? 'chip-on' : ''}`} onClick={() => set('difficulty', n)}>
                  {n}★
                </button>
              ))}
            </div>
          </div>
          <label className="label col-span-2">
            YouTube 連結（公布答案時播放的 MV；沒有音檔時也當耳機音源）
            <input className="input" placeholder="https://www.youtube.com/watch?v=..." value={d.youtube} onChange={(e) => set('youtube', e.target.value)} />
          </label>
          <label className="label">
            YouTube 起始時間（猜歌時，建議主歌前約 5 秒內）
            <input className="input" placeholder="0:15" value={d.video_start} onChange={(e) => set('video_start', e.target.value)} />
          </label>
          <label className="label">
            公布答案時開始播放的秒數（例如副歌；空白 = 同猜歌起點）
            <input className="input" placeholder="1:02" value={d.reveal_start} onChange={(e) => set('reveal_start', e.target.value)} />
          </label>
          <label className="label">
            封面圖片網址（選填，預設用 YouTube 縮圖）
            <input className="input" value={d.cover_url} onChange={(e) => set('cover_url', e.target.value)} />
          </label>
          <label className="label col-span-2">
            備註
            <input className="input" value={d.notes} onChange={(e) => set('notes', e.target.value)} />
          </label>
        </div>

        {ytId && (
          <div className="space-y-2 rounded-lg bg-slate-900/60 p-3">
            <div className="text-sm font-bold">YouTube 預覽</div>
            <div className="aspect-video w-full max-w-sm overflow-hidden rounded bg-black">
              <YouTubePlayer ref={yt} videoId={ytId} start={song?.video_start_sec ?? 0} controls className="h-full w-full" />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn"
                onClick={() => {
                  const t = parseTime(d.video_start) ?? 0
                  yt.current?.seek(t)
                  yt.current?.play()
                }}
              >
                ▶ 從起始時間播放
              </button>
              <button className="btn" onClick={() => set('video_start', formatTime(Math.round((yt.current?.time() ?? 0) * 10) / 10))}>
                ⏱ 設為目前位置
              </button>
              <button
                className="btn"
                onClick={() => {
                  const t = parseTime(d.reveal_start) ?? parseTime(d.video_start) ?? 0
                  yt.current?.seek(t)
                  yt.current?.play()
                }}
              >
                ▶ 從公布答案起點播放
              </button>
              <button className="btn" onClick={() => set('reveal_start', formatTime(Math.round((yt.current?.time() ?? 0) * 10) / 10))}>
                ⏱ 設為公布答案起點
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2 rounded-lg bg-slate-900/60 p-3">
          <div className="text-sm font-bold">耳機音檔（建議上傳，無廣告）</div>
          {!id ? (
            <div className="text-sm text-slate-400">先儲存歌曲，再上傳音檔。</div>
          ) : (
            <>
              {song?.audio_url ? (
                <audio
                  ref={audio}
                  src={song.audio_url}
                  controls
                  preload="metadata"
                  className="w-full"
                  onLoadedMetadata={(e) => {
                    e.currentTarget.currentTime = parseTime(d.audio_start) ?? 0
                  }}
                />
              ) : (
                <div className="text-sm text-amber-300">尚未上傳音檔{ytId ? '（會改用 YouTube 音訊）' : ''}</div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <label className="label w-32">
                  音檔起始時間
                  <input className="input" placeholder="0:12" value={d.audio_start} onChange={(e) => set('audio_start', e.target.value)} />
                </label>
                {song?.audio_url && (
                  <>
                    <button
                      className="btn self-end"
                      onClick={() => {
                        if (!audio.current) return
                        audio.current.currentTime = parseTime(d.audio_start) ?? 0
                        void audio.current.play()
                      }}
                    >
                      ▶ 從起點試聽
                    </button>
                    <button className="btn self-end" onClick={() => audio.current && set('audio_start', formatTime(Math.round(audio.current.currentTime * 10) / 10))}>
                      ⏱ 設為目前位置
                    </button>
                    <button className="btn self-end" onClick={() => audio.current && set('reveal_start', formatTime(Math.round(audio.current.currentTime * 10) / 10))}>
                      ⏱ 設為公布答案起點
                    </button>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {ytId && !song?.has_audio && (
                  <button className="btn btn-primary" disabled={fetchingYt || uploading} onClick={() => void fetchFromYoutube()}>
                    {fetchingYt ? '從 YouTube 下載中…（約 10–30 秒）' : '⬇ 從 YouTube 下載音檔'}
                  </button>
                )}
                <label className="btn cursor-pointer">
                  {uploading ? '上傳中…' : song?.has_audio ? '更換音檔' : '上傳音檔'}
                  <input
                    type="file"
                    accept="audio/*,.mp3,.m4a,.aac,.ogg,.wav,.flac"
                    className="hidden"
                    disabled={uploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) void upload(f)
                      e.target.value = ''
                    }}
                  />
                </label>
                {song?.has_audio && (
                  <button
                    className="btn btn-danger"
                    onClick={async () => {
                      if (confirm('刪除音檔？') && (await adminCall(`${SG}/songs/${id}/audio`, undefined, 'DELETE')) !== undefined) await load(id)
                    }}
                  >
                    刪除音檔
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap justify-between gap-2">
          {id ? (
            <button className="btn btn-danger" onClick={() => void remove()}>
              刪除歌曲
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button className="btn" disabled={saving} onClick={() => void save(false)}>
              {saving ? '儲存中…' : dirty || !id ? '儲存' : '已儲存'}
            </button>
            <button className="btn btn-primary" disabled={saving} onClick={() => void save(true)}>
              儲存並關閉
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
