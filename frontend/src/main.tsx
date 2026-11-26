import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './index.css'

// YouTube refuses to embed on IP-address origins (0.0.0.0, 127.0.0.1, LAN IPs)
// but allows "localhost", so send loopback addresses there.
if (['0.0.0.0', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  location.replace(location.href.replace(location.hostname, 'localhost'))
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
)
