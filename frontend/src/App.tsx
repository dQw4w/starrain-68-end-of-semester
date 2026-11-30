import { Link, Navigate, Route, Routes } from 'react-router-dom'
import AdminPage from './pages/AdminPage'
import DisplayPage from './pages/DisplayPage'
import PlayerPage from './pages/PlayerPage'
import QrPage from './pages/QrPage'

function Home() {
  const links = [
    { to: '/play', emoji: '📱', title: '玩家', sub: '用手機加入隊伍、搶答' },
    { to: '/display', emoji: '📽️', title: '投影幕', sub: '比分、題目、公布答案' },
    { to: '/admin', emoji: '🎛️', title: '主持人', sub: '出題、播放、判定' },
  ]
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="mb-4 text-center text-4xl font-black">期末遊戲大會</h1>
      {links.map((l) => (
        <Link key={l.to} to={l.to} className="card flex items-center gap-4 transition hover:border-indigo-400">
          <span className="text-4xl">{l.emoji}</span>
          <span>
            <span className="block text-xl font-bold">{l.title}</span>
            <span className="text-sm text-slate-400">{l.sub}</span>
          </span>
        </Link>
      ))}
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/play" element={<PlayerPage />} />
      <Route path="/display" element={<DisplayPage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="/qr" element={<QrPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
