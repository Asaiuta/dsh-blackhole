/** Exact same-provider readback proves a committed record reached persistent storage. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'

interface PersistenceReader {
  readonly id: SessionId
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly access: 'read' | 'write'
  read(offset?: number, length?: number, options?: { signal?: AbortSignal }): Promise<{ events: readonly SessionEvent[] }>
  close(): Promise<void>
}
interface MemoryPersistence {
  readonly identity: symbol
  open(id: SessionId, access: 'read', options?: { signal?: AbortSignal }): Promise<PersistenceReader>
}

export function waitForMemory<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    if (signal.aborted) { work.catch(() => {}); reject(signal.reason); return }
    signal.addEventListener('abort', abort, { once: true })
    work.then(value => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else resolve(value)
    }, error => { signal.removeEventListener('abort', abort); reject(signal.aborted ? signal.reason : error) })
  })
}

export class MemoryCheckpoint {
  private availableSlots = 4
  private readonly waiting = new Set<() => void>()
  constructor(private readonly context: Context, private readonly timeoutMs: number) {}

  private provider(): MemoryPersistence | undefined {
    const value = (this.context as unknown as { get(key: string): unknown }).get('sessionPersistence')
    if (typeof value !== 'object' || value === null) return undefined
    const provider = value as Partial<MemoryPersistence>
    return typeof provider.identity === 'symbol' && typeof provider.open === 'function' ? provider as MemoryPersistence : undefined
  }

  available(session: Session): boolean {
    return this.context.sessions.get(session.id) === session && this.provider() !== undefined
  }

  identity(session: Session): symbol | undefined {
    return this.available(session) ? this.provider()?.identity : undefined
  }

  private acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.availableSlots > 0) {
      this.availableSlots--
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', cancel)
        resolve()
      }
      const cancel = () => {
        this.waiting.delete(grant)
        reject(signal.reason)
      }
      this.waiting.add(grant)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  private release(): void {
    const next = this.waiting.values().next().value
    if (!next) { this.availableSlots++; return }
    this.waiting.delete(next)
    next()
  }

  /** A dashboard read and a flush + verify each occupy one slot until close. */
  readback(session: Session, expected: readonly SessionEvent[], signal: AbortSignal, current: () => boolean): Promise<boolean> {
    return this.check(session, expected, signal, current)
  }

  verify(session: Session, seq: number, signal: AbortSignal, current: () => boolean): Promise<boolean> {
    return this.check(session, seq, signal, current)
  }

  private async check(
    session: Session, target: number | readonly SessionEvent[], callerSignal: AbortSignal, isCurrent: () => boolean,
  ): Promise<boolean> {
    callerSignal.throwIfAborted()
    if (typeof target === 'number' && (!Number.isSafeInteger(target) || target < 0)) return false
    const persistence = this.provider()
    if (persistence === undefined) return false
    const identity = persistence.identity
    const expiresAt = performance.now() + this.timeoutMs
    const deadline = new AbortController()
    const operation = typeof target === 'number' ? 'memory checkpoint' : 'memory prefix readback'
    const reason = new DOMException(`${operation} timed out after ${this.timeoutMs} ms`, 'TimeoutError')
    const timer = setTimeout(() => deadline.abort(reason), this.timeoutMs)
    const signal = AbortSignal.any([callerSignal, deadline.signal])
    const current = (): boolean => {
      if (performance.now() >= expiresAt) deadline.abort(reason)
      return !signal.aborted && isCurrent() && this.context.sessions.get(session.id) === session
        && this.provider()?.identity === identity
    }
    try {
      await this.acquire(signal)
      // A slow provider keeps its slot until cleanup, even if the caller has stopped waiting.
      const work = (async (): Promise<boolean> => {
        if (!current()) return false
        const expected = typeof target === 'number'
          ? await session.readEvents(0 as SessionLogOffset, (target + 1) as SessionLogOffset) : target
        if (!current() || expected.some((event, index) => event.seq !== index)) return false
        if (typeof target === 'number' && (expected.length !== target + 1
          || !await this.context.sessions.flush(session) || !current())) return false
        const handle = await persistence.open(session.id, 'read', { signal })
        try {
          if (!current() || handle.id !== session.id || handle.access !== 'read'
            || !isDeepStrictEqual(handle.header, session.header)
            || handle.inheritedEventCount !== session.inheritedEventCount) return false
          for (let offset = 0; offset < expected.length; offset += 128) {
            const count = Math.min(128, expected.length - offset)
            const { events } = await handle.read(offset, count, { signal })
            if (!current() || !isDeepStrictEqual(events, expected.slice(offset, offset + count))) return false
          }
          return current()
        } finally { await handle.close() }
      })().finally(() => this.release())
      const confirmed = await waitForMemory(work, signal)
      signal.throwIfAborted()
      return confirmed && current()
    } finally { clearTimeout(timer) }
  }
}
