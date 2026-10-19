/** Query-local excerpts of the redacted transcript, never of raw file bodies. */
import { recallQueryTerms, recallRegexFromQuery } from './recall-regex.ts'

const MAX_SNIPPETS = 3
const CONTEXT_CHARS = 100
const MAX_SNIPPET_CHARS = 320

interface MatchRange { start: number; end: number }

const snippet = (text: string, match: MatchRange): string => {
  let start = Math.max(0, match.start - CONTEXT_CHARS)
  let end = Math.min(text.length, match.end + CONTEXT_CHARS, start + MAX_SNIPPET_CHARS)
  // Slice offsets are UTF-16 units; keep paired surrogates together.
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start])) start -= 1
  if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end -= 1
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

/**
 * Fill gaps in the ordinary head preview with bounded, verbatim hit contexts.
 * No raw message reads or expandedText access: cached searches stay cached.
 */
export function recallTranscriptSnippets(transcript: string, preview: string, query: string): string[] {
  const regex = recallRegexFromQuery(query)
  if (regex !== undefined) {
    regex.lastIndex = 0
    if (regex.test(preview)) return []
    regex.lastIndex = 0
    const match = regex.exec(transcript)
    return match === null || match[0].length === 0
      ? []
      : [snippet(transcript, { start: match.index, end: match.index + match[0].length })]
  }
  // Ranking uses exact terms plus a literal full-query substring bonus. The
  // latter also covers Chinese phrases embedded in a longer unbroken token.
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const phrase = literal.test(preview) ? null : literal.exec(transcript)
  const visible = new Set(recallQueryTerms(preview).map(term => term.toLocaleLowerCase()))
  const missing = new Set(recallQueryTerms(query).map(term => term.toLocaleLowerCase()).filter(term => !visible.has(term)))
  const ranges: MatchRange[] = []
  for (const match of missing.size === 0 ? [] : transcript.matchAll(/[\p{L}\p{N}_-]+/gu)) {
    if (!missing.delete(match[0].toLocaleLowerCase())) continue
    const start = match.index, end = start + match[0].length
    const previous = ranges.at(-1)
    if (previous !== undefined && end - previous.start + CONTEXT_CHARS * 2 <= MAX_SNIPPET_CHARS) {
      previous.end = end
    } else {
      ranges.push({ start, end })
    }
    if (missing.size === 0 || ranges.length === MAX_SNIPPETS) break
  }
  if (phrase !== null && phrase[0].length > 0 && !ranges.some(range => range.start <= phrase.index && range.end >= phrase.index + phrase[0].length)) {
    ranges.unshift({ start: phrase.index, end: phrase.index + phrase[0].length })
  }
  return ranges.slice(0, MAX_SNIPPETS).map(range => snippet(transcript, range))
}
