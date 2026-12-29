/** Read-only, completed-turn policy over the durable log and current surface. */
import {
  isCompactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import { estimateEntryTokens } from './instant.ts'
import { collectRequirementStates } from './requirements.ts'
import { MEMORY_START } from './om/projection.ts'

export interface RoundCompactionOptions {
  /** Newly completed turns between checkpoint replacements; zero disables the policy. */
  roundInterval: number
  /** Recent completed turns kept verbatim, in addition to the current turn. Default 1. */
  retainRounds?: number
  /** Leave consecutive landed checkpoints untouched up to this token budget. */
  frozenPrefixTokens?: number
}

export interface RoundCompactionRange {
  /** Inclusive surface positions expressed as their event seqs, not a numeric seq interval. */
  start: SessionSeq
  end: SessionSeq
}

interface CompletedTurn {
  start: SessionSeq
  end: SessionSeq
}

interface OpenTurn {
  turn: number
  start: SessionSeq
  hasStep: boolean
}

function isCheckpointReplacement(event: SessionEvent): boolean {
  return event.type === 'user/message'
    && isCompactCheckpointSource(event.data.source)
    && typeof event.surfaceOp === 'object'
    && event.surfaceOp.op === 'replace'
}

/** A replacement occupies its sources' position, even though it was appended later. */
function originalSurfaceEnds(events: readonly SessionEvent[]): Map<SessionSeq, SessionSeq> {
  const ends = new Map<SessionSeq, SessionSeq>()
  for (const event of events) {
    if (event.surfaceOp === undefined) continue
    let originalEnd = event.seq
    if (typeof event.surfaceOp === 'object') {
      let sourceEnd: SessionSeq | undefined
      for (const seq of event.sourceEventSeqs ?? []) {
        // Compaction/start and summary are cited too, but are not source messages.
        const end = ends.get(seq)
        if (end !== undefined && (sourceEnd === undefined || end > sourceEnd)) sourceEnd = end
      }
      if (sourceEnd !== undefined) originalEnd = sourceEnd
    }
    ends.set(event.seq, originalEnd)
  }
  return ends
}

/**
 * Select one safe old prefix when enough real turns have completed.
 *
 * Call only after first-step admission has accepted non-empty input. The current
 * turn must be open without an entered step. No model calls, log writes, cached
 * counters, or transaction handling occur here; compactRegion owns the mutation.
 * A landed checkpoint replacement resets the interval even if its later close
 * failed. A summary without its replacement never resets it.
 */
export async function selectRoundCompactionRange(
  session: Session,
  options: RoundCompactionOptions,
  signal?: AbortSignal,
): Promise<RoundCompactionRange | null> {
  const { roundInterval, retainRounds = 1, frozenPrefixTokens = 0 } = options
  if (!Number.isSafeInteger(frozenPrefixTokens) || frozenPrefixTokens < 0) {
    throw new RangeError('frozenPrefixTokens must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(roundInterval) || roundInterval < 0) {
    throw new RangeError('roundInterval must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(retainRounds) || retainRounds < 0) {
    throw new RangeError('retainRounds must be a non-negative safe integer')
  }
  signal?.throwIfAborted()
  if (roundInterval === 0) return null

  const eventCount = session.seq
  const generation = session.surface.replaceGeneration
  const events = await session.readEvents()
  signal?.throwIfAborted()
  // An asynchronous read must not select against a different surface/log cut.
  if (events.length !== eventCount || session.seq !== eventCount
    || session.surface.replaceGeneration !== generation) return null

  const inheritedCut = session.inheritedEventCount
  let watermark = inheritedCut - 1
  let open: OpenTurn | undefined
  const completed: CompletedTurn[] = []
  for (const event of events) {
    if (isCheckpointReplacement(event)) watermark = Math.max(watermark, event.seq)
    switch (event.type) {
      case 'turn/start':
        open = { turn: event.data.turn, start: event.seq, hasStep: false }
        break
      case 'step/start':
        if (open?.turn === event.data.turn) open.hasStep = true
        break
      case 'turn/end':
        if (open?.turn === event.data.turn) {
          if (open.hasStep && (event.data.reason.kind === 'completed'
            || event.data.reason.kind === 'max-tokens')) {
            completed.push({ start: open.start, end: event.seq })
          }
          open = undefined
        }
        break
      default:
        break
    }
  }
  if (open === undefined || open.hasStep) return null
  const newRounds = completed.filter(turn => turn.start >= inheritedCut && turn.end > watermark).length
  if (newRounds < roundInterval) return null
  if (completed.length < retainRounds) return null

  const retainedStart = retainRounds === 0
    ? open.start
    : completed[completed.length - retainRounds]!.start
  const surface = [...session.surface.nodes]
  if (surface.length === 0) return null
  const firstIndex = events[surface[0]!]!.type === 'system/message' ? 1 : 0
  const originalEnds = originalSurfaceEnds(events)
  let keepFrom = surface.length
  for (let index = firstIndex; index < surface.length; index += 1) {
    const originalEnd = originalEnds.get(surface[index]!)
    if (originalEnd === undefined) return null
    if (originalEnd >= retainedStart) {
      keepFrom = index
      break
    }
  }
  if (keepFrom <= firstIndex) return null
  const start = surface[firstIndex]!
  if (!toolPairingBalancedBefore(session, start)) return null
  // Move the cut left, retaining extra context instead of splitting a tool pair.
  while (keepFrom > firstIndex && !toolPairingBalancedAfter(session, surface[keepFrom - 1]!)) {
    keepFrom -= 1
  }
  if (keepFrom <= firstIndex) return null
  const selected = surface.slice(firstIndex, keepFrom)
  if (selected.every(seq => isCheckpointReplacement(events[seq]!))) return null
  const end = surface[keepFrom - 1]!
  if (frozenPrefixTokens > 0) {
    const next = deltaStart(events, selected, frozenPrefixTokens)
    if (next !== undefined && toolPairingBalancedBefore(session, next)) return { start: next, end }
  }
  return { start, end }
}

/** A base and at most three deltas. Never freeze across a correction or stale projection. */
function deltaStart(events: readonly SessionEvent[], selected: readonly SessionSeq[], budget: number): SessionSeq | undefined {
  let count = 0
  for (const seq of selected) {
    const event = events[seq]!
    if (event.type !== 'user/message' || !isCheckpointReplacement(event)) break
    if (++count >= 4) return
    for (const block of event.data.content) {
      if (block.type !== 'text' || block.text.includes(MEMORY_START)) return
      budget -= estimateEntryTokens(block.text)
      if (budget < 0) return
    }
  }
  if (count === 0 || count === selected.length) return
  const lastCheckpoint = selected[count - 1]!
  // Goal records are emitted by an optional plugin outside the core event union.
  if (events.some(({ seq, type }: { seq: number; type: string }) => seq > lastCheckpoint && type === 'goal/change')) return
  for (let i = count; i < selected.length; i++) {
    const event = events[selected[i]!]!
    if (isCheckpointReplacement(event)) return
    if (event.type === 'user/message' && collectRequirementStates([{ seq: event.seq, message: event.data }])
      .some(rule => rule.kind === 'revocation')) return
  }
  return selected[count]
}
