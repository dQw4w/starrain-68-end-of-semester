/**
 * NTP-style estimate of (server clock − local clock).
 *
 * Each ping records local send time t0; the pong carries the server's time
 * S; it arrives at local t1. Assuming a symmetric path, the server read S at
 * local time t0 + rtt/2, so offset = S − (t0 + t1)/2. Samples with a small
 * RTT have the least room for asymmetry error, so we use the lowest-RTT
 * sample among the recent ones.
 *
 * Local time = performance.timeOrigin + performance.now(): monotonic, and on
 * the same base as DOM event.timeStamp, so a tap's exact moment can be
 * converted to server time.
 */
export class ClockSync {
  private samples: { offset: number; rtt: number }[] = []
  offset = 0
  rtt = NaN

  static localNow(): number {
    return performance.timeOrigin + performance.now()
  }

  addSample(t0: number, serverMs: number, t1: number) {
    const rtt = t1 - t0
    if (rtt < 0 || rtt > 10000) return
    this.samples.push({ offset: serverMs - (t0 + t1) / 2, rtt })
    if (this.samples.length > 16) this.samples.shift()
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a))
    this.offset = best.offset
    this.rtt = best.rtt
  }

  get synced() {
    return this.samples.length >= 3
  }

  serverNow(): number {
    return ClockSync.localNow() + this.offset
  }

  /** Convert a DOM event timeStamp (ms since timeOrigin) to server time. */
  eventToServer(eventTimeStamp: number): number {
    // Very old browsers used epoch ms for event.timeStamp.
    const local = eventTimeStamp > 1e12 ? eventTimeStamp : performance.timeOrigin + eventTimeStamp
    return local + this.offset
  }
}
