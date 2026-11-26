/** Tiny synthesized sound effects (no asset files) for the projector. */
let ctx: AudioContext | null = null

function ac(): AudioContext | null {
  try {
    ctx ??= new (window.AudioContext || (window as any).webkitAudioContext)()
    if (ctx.state === 'suspended') void ctx.resume()
    return ctx
  } catch {
    return null
  }
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = 'sine', gain = 0.25) {
  const c = ac()
  if (!c) return
  const o = c.createOscillator()
  const g = c.createGain()
  o.type = type
  o.frequency.value = freq
  const t = c.currentTime + start
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g).connect(c.destination)
  o.start(t)
  o.stop(t + dur + 0.05)
}

export const sfx = {
  unlock: () => ac(),
  buzz: () => {
    tone(880, 0, 0.12, 'square', 0.18)
    tone(1320, 0.1, 0.25, 'square', 0.18)
  },
  correct: () => {
    tone(784, 0, 0.18, 'triangle', 0.3)
    tone(988, 0.15, 0.18, 'triangle', 0.3)
    tone(1319, 0.3, 0.45, 'triangle', 0.3)
  },
  wrong: () => {
    tone(196, 0, 0.5, 'sawtooth', 0.18)
    tone(185, 0.05, 0.5, 'sawtooth', 0.18)
  },
  open: () => tone(660, 0, 0.15, 'sine', 0.2),
}
