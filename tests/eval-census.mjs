/**
 * Shared yardsticks for the zero-LLM evals.
 *
 * These definitions were inline in `eval-formats.mjs`; the index+diagnostics
 * experiment needs exactly the same ones, and two copies of a measurement
 * definition drift silently (the "numbers right, attribution wrong" failure).
 * Anything that grades a checkpoint must import from here.
 */

/** File-like entities: bare names and paths, Windows or POSIX, CJK allowed. */
const FILE_RE = /(?:[A-Za-z0-9_@.-]+\/)*[A-Za-z0-9_@.-]+\.[A-Za-z0-9_@.-]+/g
const WIN_RE = /[A-Za-z]:\\[^\s"',;)\]}]+/g
export const collectFiles = (text) => {
  const found = new Set()
  for (const m of text.matchAll(FILE_RE)) if (m[0].length > 5) found.add(m[0])
  for (const m of text.matchAll(WIN_RE)) if (m[0].length > 6) found.add(m[0])
  return found
}

/**
 * Hard-failure line judge, adapted from src/ledger.ts so that no format is
 * graded by its own extractor.
 *
 * Two deliberate differences from the shipped regex, both measured on the real
 * transcript: the shipped one is case-insensitive and starts with
 * `[A-Za-z]*Error:`, so it matches `isError: msg.isError,` — source code read by
 * a Read call becomes a "failure line" (2 of 16 hits there). Capitalising the
 * error class and anchoring each alternative leaves the real diagnostics:
 * TypeError / SyntaxError / `error TS2339` / `Command exited with code N` /
 * ENOENT / `No such file or directory`.
 */
export const HARD_FAIL =
  /^(?:[A-Z][A-Za-z]*)?Error:|^error:|^error\[E?\d*\]|^panic:|^Traceback|^fatal:|^FAIL|^FAILED|^×|^✗|ENOENT|EACCES|EPERM|command not found|Permission denied|No such file|exited with code [1-9]|Segmentation fault|is not recognized|error TS\d+/

/** Text of a message, descending into legacy `tool-result` wrappers. */
export const blockText = (blocks) => {
  const parts = []
  for (const block of blocks ?? []) {
    if (block.type === 'text') parts.push(block.text ?? '')
    else if (block.type === 'tool-result') parts.push(blockText(block.content))
  }
  return parts.join('\n')
}

export const isResultMessage = (message) =>
  message.role === 'tool' || (message.content ?? []).some((block) => block.type === 'tool-result')

/** The call id a result message answers, whichever shape carries it. */
export const resultCallId = (message) =>
  message.role === 'tool' ? message.toolCallId : message.content?.[0]?.toolCallId

/** Whether a result is flagged as failed, whichever shape carries the flag. */
export const isErrorResult = (message) =>
  message.isError === true || message.content?.[0]?.isError === true

/**
 * Legacy `{role:'user', content:[{type:'tool-result'}]}` → first-class
 * `{role:'tool', toolCallId, isError}`. Same payload, the label dsh 0.1.7+
 * emits.  Every measurement converts first, so the shadow token count and the
 * census denominators do not depend on which shape a transcript happens to use.
 */
export const toFirstClass = (messages) => messages.map((message) => {
  if (message.role !== 'user') return message
  const result = (message.content ?? []).find((block) => block.type === 'tool-result')
  if (result === undefined) return message
  const callId = result.toolCallId ?? message.source?.callId
  return {
    id: message.id,
    role: 'tool',
    toolCallId: callId,
    isError: result.isError === true,
    content: result.content ?? [],
    source: { kind: 'tool', callId },
  }
})

/**
 * Address families. A ledger `W -3` row numbers a carried line backwards, so
 * negative seqs are addresses too; elision spans (`seqs 3-40`) are not.
 */
export const SEQ_REFS = [/seq (-?\d+)/g, /-> result (\d+)/g, /^W (-?\d+) /gm, /^C (\d+) /gm]
export const refsOf = (text, patterns = SEQ_REFS) => {
  const refs = new Set()
  for (const pattern of patterns) for (const m of text.matchAll(pattern)) refs.add(Number(m[1]))
  return refs
}

/** `#a,b,c` address lists, the compact form an index-only checkpoint uses. */
export const hashedRefsOf = (text) => {
  const refs = new Set()
  for (const m of text.matchAll(/#(\d+)/g)) refs.add(Number(m[1]))
  return refs
}

/**
 * What the source region contains, counted once and then graded for every row.
 * `errorFirsts` and `hardFails` are separate denominators on purpose: a
 * one-liner format keeps the first line of a failed call and drops whatever it
 * printed underneath, so averaging them hides the difference that matters.
 */
export const sourceCensus = (messages) => {
  const files = { user: new Set(), assistant: new Set(), toolArgs: new Set(), toolResult: new Set() }
  const hardFails = []
  const errorFirsts = []
  const diagnosticTargets = []
  const userTurns = []
  let errorResults = 0
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content ?? []) {
        if (block.type === 'text') for (const e of collectFiles(block.text ?? '')) files.assistant.add(e)
        else if (block.type === 'tool-call') {
          for (const e of collectFiles(String(block.arguments ?? ''))) files.toolArgs.add(e)
        }
      }
      continue
    }
    if (isResultMessage(message)) {
      const text = blockText(message.content)
      for (const e of collectFiles(text)) files.toolResult.add(e)
      for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (line.length === 0 || !HARD_FAIL.test(line)) continue
        const clipped = line.slice(0, 40)
        if (!hardFails.includes(clipped)) hardFails.push(clipped)
      }
      if (message.isError === true || message.content?.[0]?.isError === true) {
        errorResults += 1
        const first = text.split('\n').map((line) => line.trim()).find((line) => line.length > 0)
        const clipped = first?.slice(0, 40)
        if (clipped !== undefined && !errorFirsts.includes(clipped)) errorFirsts.push(clipped)
        // Per failed call: the lines that constitute its diagnosis. If no line
        // matches the neutral regex the failure is app-level ("Command aborted",
        // "Could not find the exact text"), so the top line *is* the diagnosis.
        const own = text.split('\n').map((line) => line.trim())
          .filter((line) => line.length > 0 && HARD_FAIL.test(line)).map((line) => line.slice(0, 40))
        diagnosticTargets.push(own.length > 0 ? own : (clipped === undefined ? [] : [clipped]))
      }
      continue
    }
    if (message.role === 'user') {
      const text = blockText(message.content)
      for (const e of collectFiles(text)) files.user.add(e)
      const marker = text.replace(/\s+/g, ' ').trim().slice(0, 40)
      if (marker.length >= 12) userTurns.push(marker)
    }
  }
  return { files, hardFails, errorFirsts, diagnosticTargets, userTurns, errorResults }
}
