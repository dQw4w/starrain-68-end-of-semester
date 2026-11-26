// localStorage can throw (private mode, blocked storage) — never let that break the app.
function get(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function set(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}

const ADMIN = 'eos.adminToken'
const PLAYER = 'eos.playerToken'

export const adminToken = () => get(ADMIN)
export const setAdminToken = (t: string) => {
  set(ADMIN, t)
  window.dispatchEvent(new Event('eos-admin-token'))
}
export const clearAdminToken = () => {
  set(ADMIN, null)
  window.dispatchEvent(new Event('eos-admin-token'))
}

export const playerToken = () => get(PLAYER)
export const setPlayerToken = (t: string | null) => set(PLAYER, t)

export const getPref = get
export const setPref = set
