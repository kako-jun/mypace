import type { NostrEvent } from './lib.ts'

export type Filter = Record<string, unknown>

const ORIGIN = 'https://mypace.llll-ll.com'

export class RelayConn {
  private ws!: WebSocket
  private subs = new Map<string, { events: NostrEvent[]; done: (err?: string) => void }>()
  private n = 0
  constructor(
    readonly url: string,
    private timeoutMs = 15000
  ) {}

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          this.ws?.close()
        } catch {
          /* ignore */
        }
        reject(new Error(`connect timeout ${this.timeoutMs}ms`))
      }, this.timeoutMs)
      try {
        // Node's global WebSocket (undici) accepts a headers option; browsers/others ignore it.
        const Ctor = WebSocket as unknown as new (u: string, o?: unknown) => WebSocket
        this.ws = new Ctor(this.url, { headers: { Origin: ORIGIN } })
      } catch (e) {
        clearTimeout(timer)
        return reject(e)
      }
      this.ws.onopen = () => {
        clearTimeout(timer)
        resolve()
      }
      this.ws.onerror = (e: unknown) => {
        clearTimeout(timer)
        reject(new Error(`connect failed: ${(e as { message?: string })?.message ?? 'websocket error'}`))
      }
      this.ws.onclose = () => {
        for (const s of this.subs.values()) s.done('connection closed')
      }
      this.ws.onmessage = (m: MessageEvent) => {
        let msg: unknown[]
        try {
          msg = JSON.parse(String(m.data))
        } catch {
          return
        }
        const sub = this.subs.get(String(msg[1]))
        if (!sub) return
        if (msg[0] === 'EVENT') sub.events.push(msg[2] as NostrEvent)
        else if (msg[0] === 'EOSE') sub.done()
        else if (msg[0] === 'CLOSED') sub.done(`CLOSED: ${msg[2] ?? ''}`)
      }
    })
  }

  /** One REQ; resolves with events up to EOSE. `error` is set on timeout/CLOSED/disconnect (events so far are kept). */
  req(filter: Filter): Promise<{ events: NostrEvent[]; error?: string }> {
    return new Promise((resolve) => {
      const id = `bk${++this.n}`
      const events: NostrEvent[] = []
      let finished = false
      const finish = (err?: string) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        this.subs.delete(id)
        try {
          this.ws.send(JSON.stringify(['CLOSE', id]))
        } catch {
          /* ignore */
        }
        resolve({ events, error: err })
      }
      const timer = setTimeout(() => finish(`timeout ${this.timeoutMs}ms`), this.timeoutMs)
      this.subs.set(id, { events, done: finish })
      try {
        this.ws.send(JSON.stringify(['REQ', id, filter]))
      } catch (e) {
        finish(`send failed: ${(e as Error).message}`)
      }
    })
  }

  close() {
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
  }
}
