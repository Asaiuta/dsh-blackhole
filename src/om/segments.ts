/** Keep incomplete extraction local to the runtime. Only complete sources enter the ledger. */
import { estimateEntryTokens } from '../instant.ts'
import { addMemoryTokens } from './usage.ts'
import type { MemoryCallTotals, MemoryObservation, MemorySource, MemoryWorkerUsage, ObservationBatch } from './types.ts'

export class ObservationSegments {
  private offset = 0
  private readonly observations = new Map<string, MemoryObservation>()
  private readonly usage: MemoryCallTotals = { calls: 0, inputTokens: 0, outputTokens: 0 }
  private maxChars = Number.MAX_SAFE_INTEGER

  constructor(readonly seq: number, readonly provider: symbol, readonly observedThroughSeq: number) {}

  next(source: MemorySource, budget: number, maxChars = this.maxChars): MemorySource {
    // At most four UTF-16 units per token. Search within that window only.
    const offset = this.offset
    const firstWidth = source.text.codePointAt(offset)! > 0xffff ? 2 : 1
    let low = offset, high = Math.min(source.text.length, offset + budget * 4, offset + Math.max(maxChars, firstWidth))
    while (low < high) {
      const end = Math.ceil((low + high) / 2)
      if (estimateEntryTokens(source.text.slice(offset, end)) <= budget) low = end
      else high = end - 1
    }
    if (low < source.text.length && /[\uD800-\uDBFF]/u.test(source.text[low - 1]!)) low--
    if (low <= offset) throw new Error('memory fragment cannot fit the source budget')
    return { ...source, text: source.text.slice(offset, low), fragment: { offset, total: source.text.length } }
  }

  accept(part: MemorySource, facts: readonly MemoryObservation[], usage: MemoryWorkerUsage, maxChars?: number): ObservationBatch | undefined {
    const fragment = part.fragment!
    // Repeated pins and overlapping facts share their stable IDs. Preserve host order.
    const combined = new Map(this.observations)
    for (const fact of facts) {
      const previous = combined.get(fact.id)
      if (previous && previous.content !== fact.content) throw new Error('memory fragment ID collision')
      if (!previous) combined.set(fact.id, fact)
    }
    if (combined.size > 128) throw new Error('memory source exceeds the 128-item complete observation limit')
    const end = fragment.offset + part.text.length
    if (end === fragment.total) {
      return { version: 2, throughSeq: this.seq, sourceSeqs: [this.seq], observations: [...combined.values()],
        ...(this.usage.calls > 0 ? { earlierParts: { ...this.usage } } : {}), usage }
    }
    this.offset = end
    if (maxChars !== undefined) this.maxChars = maxChars
    for (const fact of combined.values()) this.observations.set(fact.id, fact)
    this.usage.calls++
    addMemoryTokens(this.usage, usage)
    return undefined
  }
}
