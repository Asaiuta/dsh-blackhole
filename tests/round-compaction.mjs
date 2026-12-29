/** Completed-turn policy against real Session replay and official tool-pairing checks. */
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { compactCheckpointSource, toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { createAssistantMessage, createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed } from '@deepseek-ai/dsh-session'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { Session } from '@deepseek-ai/dsh-session-store'
import { selectRoundCompactionRange } from '../lib/index.js'

const service = new PersistedSessionDataService(new Context())
const ownedData = []
let nextId = 0

async function newSession({ seed, inheritedEventCount, isSeeded = false, system = false, mode = 'create' } = {}) {
  const data = await service.create(`round-policy-${++nextId}`, { isSeeded }, {
    ...(seed === undefined ? {} : { seed }),
    ...(inheritedEventCount === undefined ? {} : { inheritedEventCount }),
  })
  ownedData.push(data)
  const session = Session.fromData(data, { mode })
  if (system) session.append('system/message', {
    turn: 0, step: 0,
    message: createMessage({ role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'System rules.' }] }),
  }, { surfaceOp: 'append' })
  return session
}

const user = (session, text) => session.append('user/message', createUserMessage({
  source: { kind: 'user' }, content: [{ type: 'text', text }],
}), { surfaceOp: 'append' })

const assistant = (session, turn, step, content) => session.append('assistant/message', {
  turn, step, stream: [],
  message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content }),
}, { surfaceOp: 'append' })

function appendTurn(session, turn, { steps = 1, reason = { kind: 'completed' }, extraUsers = 0 } = {}) {
  const start = session.append('turn/start', { turn })
  const nodes = []
  for (let step = 1; step <= steps; step++) {
    session.append('step/start', { turn, step })
    if (step === 1) {
      nodes.push(user(session, `Turn ${turn} request.`))
      for (let index = 0; index < extraUsers; index++) nodes.push(user(session, `Turn ${turn} injected context ${index}.`))
    }
    nodes.push(assistant(session, turn, step, [{ type: 'text', text: `Turn ${turn}, step ${step} response.` }]))
    session.append('step/end', { turn, step })
  }
  const end = session.append('turn/end', { turn, reason })
  return { start: start.seq, end: end.seq, first: nodes[0]?.seq, last: nodes.at(-1)?.seq }
}

const openTurn = (session, turn) => session.append('turn/start', { turn })

function appendSummary(session, range, turn, compactionId) {
  const nodes = session.surface.nodes
  const shadowedSeqs = nodes.slice(nodes.indexOf(range.start), nodes.indexOf(range.end) + 1)
  const start = session.append('compaction/start', { compactionId, turn })
  const summary = session.append('compaction/summary', {
    compactionId, summary: [{ type: 'text', text: 'Checkpoint.' }],
    shadowedRange: range, shadowedSeqs, shadowedTokenCount: 1000, provider: 'test', model: 'summary',
  })
  return { start, summary, shadowedSeqs }
}

function appendCheckpoint(session, range, turn, { close = true, error } = {}) {
  const compactionId = `compaction-${session.seq}`
  const { start, summary, shadowedSeqs } = appendSummary(session, range, turn, compactionId)
  const checkpoint = session.append('user/message', createUserMessage({
    source: compactCheckpointSource(compactionId), content: [{ type: 'text', text: 'Checkpoint.' }],
  }), {
    surfaceOp: { op: 'replace', startSeq: range.start, endSeq: range.end },
    sourceEventSeqs: [start.seq, summary.seq, ...shadowedSeqs],
  })
  if (close) session.append('compaction/end', { compactionId, turn, ...(error === undefined ? {} : { error }) })
  return checkpoint
}

const select = (session, roundInterval = 2, retainRounds = 1, signal) =>
  selectRoundCompactionRange(session, { roundInterval, retainRounds }, signal)

async function assertRange(session, expected, roundInterval = 2, retainRounds = 1) {
  const before = await session.readEvents()
  const nodes = [...session.surface.nodes]
  const range = await select(session, roundInterval, retainRounds)
  assert.deepEqual(range, expected)
  assert.deepEqual(await session.readEvents(), before, 'selection does not append or rewrite events')
  assert.deepEqual(session.surface.nodes, nodes, 'selection does not mutate the surface')
  if (range !== null) {
    assert.ok(nodes.indexOf(range.start) <= nodes.indexOf(range.end), 'range is ordered by surface position')
    assert.ok(toolPairingBalancedBefore(session, range.start))
    assert.ok(toolPairingBalancedAfter(session, range.end))
  }
  return range
}

try {
  // Exact threshold, non-empty first-step admission, protected system, and default retention.
  {
    const session = await newSession({ system: true })
    const first = appendTurn(session, 1)
    const second = appendTurn(session, 2)
    await assertRange(session, null)
    openTurn(session, 3)
    await assertRange(session, null, 3)
    await assertRange(session, { start: first.first, end: first.last })
    assert.deepEqual(await selectRoundCompactionRange(session, { roundInterval: 2 }), { start: first.first, end: first.last })
    const current = user(session, 'Current-turn context must stay visible.')
    await assertRange(session, { start: first.first, end: second.last }, 2, 0)
    assert.ok(session.surface.nodes.includes(current.seq))
    session.append('step/start', { turn: 3, step: 1 })
    await assertRange(session, null, 2, 0)
  }

  // Model/tool steps and injected user-role messages do not inflate the turn count.
  {
    const session = await newSession()
    const first = appendTurn(session, 1, { steps: 8, extraUsers: 12 })
    openTurn(session, 2)
    await assertRange(session, null)
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const third = appendTurn(session, 3, { steps: 3 })
    openTurn(session, 4)
    await assertRange(session, { start: first.first, end: first.last })
    await assertRange(session, { start: first.first, end: third.last }, 2, 0)
    await assertRange(session, null, 2, 3)
  }

  // Only completed/max-tokens with an entered step qualify, including after failures.
  {
    const session = await newSession()
    const first = appendTurn(session, 1)
    const failures = [
      { kind: 'aborted', reason: { kind: 'user' } },
      { kind: 'error', error: { message: 'Request failed.', code: 'TEST' } },
      { kind: 'blocked' }, { kind: 'interrupted' }, { kind: 'forked' },
    ]
    let turn = 2
    let lastFailure
    for (const reason of failures) lastFailure = appendTurn(session, turn++, { reason })
    appendTurn(session, turn++, { steps: 0 })
    openTurn(session, turn)
    await assertRange(session, null)
    session.append('turn/end', { turn: turn++, reason: { kind: 'blocked' } })
    appendTurn(session, turn++, { reason: { kind: 'max-tokens' } })
    openTurn(session, turn)
    await assertRange(session, { start: first.first, end: lastFailure.last })
  }

  // A summary or failed marker pair without a replacement must not reset the interval.
  {
    const session = await newSession()
    const first = appendTurn(session, 1)
    appendTurn(session, 2)
    openTurn(session, 3)
    const expected = { start: first.first, end: first.last }
    appendSummary(session, expected, 3, 'failed-compaction')
    session.append('compaction/end', { compactionId: 'failed-compaction', turn: 3, error: 'Summary failed.' })
    await assertRange(session, expected)
    appendCheckpoint(session, expected, 3, { error: 'Close failed after replacement committed.' })
    await assertRange(session, null)
  }

  // Repeated replacements have late seqs at old surface positions; both watermarks reset.
  {
    const session = await newSession()
    const first = appendTurn(session, 1)
    const second = appendTurn(session, 2)
    openTurn(session, 3)
    const checkpoint = appendCheckpoint(session, { start: first.first, end: first.last }, 3)
    await assertRange(session, null, 1)
    session.append('step/start', { turn: 3, step: 1 })
    user(session, 'Third-turn request.')
    const thirdLast = assistant(session, 3, 1, [{ type: 'text', text: 'Third-turn answer.' }])
    session.append('step/end', { turn: 3, step: 1 })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    openTurn(session, 4)
    const range = await assertRange(session, { start: checkpoint.seq, end: second.last }, 1)
    assert.ok(range.start > range.end, 'numeric seq order really is reversed in this fixture')
    const nextCheckpoint = appendCheckpoint(session, range, 4, { close: false })
    await assertRange(session, null, 1)
    // A committed replacement is the watermark even without compaction/end.
    session.append('compaction/end', { compactionId: nextCheckpoint.data.source.compactionId, turn: 4 })
    session.append('step/start', { turn: 4, step: 1 })
    user(session, 'Fourth-turn request.')
    assistant(session, 4, 1, [{ type: 'text', text: 'Fourth-turn answer.' }])
    session.append('step/end', { turn: 4, step: 1 })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    openTurn(session, 5)
    await assertRange(session, { start: nextCheckpoint.seq, end: thirdLast.seq }, 1)
  }

  // If a checkpoint already covers a retained turn, preserve that checkpoint too.
  {
    const session = await newSession()
    const first = appendTurn(session, 1)
    const second = appendTurn(session, 2)
    openTurn(session, 3)
    appendCheckpoint(session, { start: first.first, end: second.last }, 3)
    session.append('step/start', { turn: 3, step: 1 })
    user(session, 'Third request.')
    assistant(session, 3, 1, [{ type: 'text', text: 'Third answer.' }])
    session.append('step/end', { turn: 3, step: 1 })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    openTurn(session, 4)
    await assertRange(session, null, 1, 2)
  }

  // Restore does not reset the interval; fork inheritance does, including open-tail closers.
  {
    const source = await newSession()
    const first = appendTurn(source, 1)
    appendTurn(source, 2)
    openTurn(source, 3)
    appendCheckpoint(source, { start: first.first, end: first.last }, 3)
    source.append('step/start', { turn: 3, step: 1 })
    user(source, 'Third request.')
    assistant(source, 3, 1, [{ type: 'text', text: 'Third answer.' }])
    source.append('step/end', { turn: 3, step: 1 })
    source.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    const stored = await source.readEvents()
    const restored = await newSession({ seed: stored, mode: 'restore' })
    openTurn(restored, 4)
    await assertRange(restored, null)
    restored.append('turn/end', { turn: 4, reason: { kind: 'blocked' } })
    appendTurn(restored, 5)
    openTurn(restored, 6)
    assert.notEqual(await select(restored), null, 'one new turn before and one after restore qualify together')

    const inheritedCount = stored.length
    const fork = await newSession({
      seed: buildForkSeed(stored, inheritedCount - 1), inheritedEventCount: inheritedCount, isSeeded: true,
    })
    openTurn(fork, 4)
    await assertRange(fork, null, 1)
    fork.append('turn/end', { turn: 4, reason: { kind: 'blocked' } })
    const ownFirst = appendTurn(fork, 5)
    appendTurn(fork, 6)
    openTurn(fork, 7)
    const forkRange = await select(fork)
    assert.equal(forkRange.end, ownFirst.last, 'retention counts child turns while the old prefix remains compactable')

    const partial = await newSession()
    appendTurn(partial, 1)
    openTurn(partial, 2)
    partial.append('step/start', { turn: 2, step: 1 })
    user(partial, 'Fork inside this unfinished turn.')
    const cut = partial.seq
    const partialFork = await newSession({
      seed: buildForkSeed(await partial.readEvents(), cut - 1), inheritedEventCount: cut, isSeeded: true,
    })
    appendTurn(partialFork, 3)
    openTurn(partialFork, 4)
    await assertRange(partialFork, null)
  }

  // The official pairing fold forces a cut before a call whose result is retained.
  {
    const session = await newSession()
    const first = appendTurn(session, 1)
    openTurn(session, 2)
    session.append('step/start', { turn: 2, step: 1 })
    const failedUser = user(session, 'Request with a result arriving later.')
    assistant(session, 2, 1, [{ type: 'tool-call', id: 'late-call', name: 'read', arguments: '{}' }])
    session.append('step/end', { turn: 2, step: 1 })
    session.append('turn/end', { turn: 2, reason: { kind: 'error', error: { message: 'Interrupted tool result.', code: 'TEST' } } })
    openTurn(session, 3)
    session.append('step/start', { turn: 3, step: 1 })
    user(session, 'Keep this turn.')
    session.append('tool/result', {
      turn: 3, step: 1,
      message: createMessage({ role: 'tool', source: { kind: 'tool', callId: 'late-call' }, toolCallId: 'late-call', content: [{ type: 'text', text: 'Late result.' }] }),
    }, { surfaceOp: 'append' })
    assistant(session, 3, 1, [{ type: 'text', text: 'Completed.' }])
    session.append('step/end', { turn: 3, step: 1 })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    openTurn(session, 4)
    await assertRange(session, { start: first.first, end: failedUser.seq })
  }

  // Disabled/invalid policy and cancellation never read or mutate history unnecessarily.
  {
    const session = await newSession()
    const originalRead = session.readEvents.bind(session)
    session.readEvents = () => { throw new Error('Disabled policy must not read history.') }
    assert.equal(await select(session, 0), null)
    for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(select(session, value), RangeError)
      await assert.rejects(select(session, 1, value), RangeError)
    }
    const reason = new Error('Cancelled before selection.')
    await assert.rejects(select(session, 1, 1, AbortSignal.abort(reason)), error => error === reason)
    session.readEvents = originalRead
    appendTurn(session, 1)
    appendTurn(session, 2)
    openTurn(session, 3)
    session.snapshotEvents = () => { throw new Error('Deprecated Session snapshotEvents must not be called.') }
    assert.notEqual(await select(session), null)
    session.readEvents = async () => {
      const snapshot = await originalRead()
      user(session, 'Concurrent context arrival.')
      return snapshot
    }
    assert.equal(await select(session), null, 'a read from an earlier log/surface cut must not select')
    session.readEvents = originalRead
    const controller = new AbortController()
    session.readEvents = async () => {
      const snapshot = await originalRead()
      controller.abort(reason)
      return snapshot
    }
    await assert.rejects(select(session, 2, 1, controller.signal), error => error === reason)
  }

  console.log('round-compaction: PASS (real turns, retention, checkpoint commits, replay/fork, pairing, cancellation, read race)')
} finally {
  for (const data of ownedData) await data.close()
}
