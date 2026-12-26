import assert from 'node:assert/strict'
import {
  compileInstantRegion,
  DEFAULT_INSTANT_OPTIONS,
  compileBlackholeSummary,
  estimateEntryTokens,
  previousCheckpointSummary,
} from '../lib/index.js'

const messages = [
  {
    id: 'u1',
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'Implement the parser fix. Please never modify tests.' }],
  },
  {
    id: 'a1',
    role: 'assistant',
    source: { kind: 'model', provider: 'openai', model: 'gpt-5' },
    content: [
      {
        type: 'tool-call',
        id: 'call-1',
        name: 'edit',
        arguments: JSON.stringify({ file_path: 'src/parser.ts' }),
      },
      { type: 'text', text: 'The parser is still broken.' },
    ],
  },
  {
    id: 'r1',
    role: 'user',
    source: { kind: 'tool', callId: 'call-1' },
    content: [{
      type: 'tool-result',
      toolCallId: 'call-1',
      isError: true,
      content: [{ type: 'text', text: 'tests failed' }],
    }],
  },
]

const summary = compileBlackholeSummary({ messages, seqs: [10, 11, 12], maxTokens: 2_000 })
assert.match(summary, /\[Session Goal\]/)
assert.match(summary, /\[Files And Changes\]/)
assert.match(summary, /Modified: src\/parser\.ts/)
assert.match(summary, /\[Outstanding Context\]/)
assert.match(summary, /still broken/i)
assert.match(summary, /\[User Preferences\]/)
assert.match(summary, /recall/)
assert.match(summary, /seq 11 -> result 12/)
console.log('OK: structured summary sections, pointers, and recall footer')

const checkpoint = {
  id: 'checkpoint',
  role: 'user',
  source: { kind: 'plugin', plugin: 'compact' },
  content: [{ type: 'text', text: '[Session Goal]\n- Existing goal\n\n---\n\nold brief' }],
}
assert.equal(previousCheckpointSummary([messages[0], checkpoint]), '[Session Goal]\n- Existing goal\n\n---\n\nold brief')
const merged = compileBlackholeSummary({
  messages: [checkpoint, ...messages],
  seqs: [9, 10, 11, 12],
  previousSummary: previousCheckpointSummary([checkpoint]),
  maxTokens: 2_000,
})
assert.match(merged, /Existing goal/)
assert.match(merged, /Implement the parser fix/)
console.log('OK: previous checkpoint summary is merged without losing fresh context')

const transcriptOnly = compileBlackholeSummary({
  messages: [
    { id: 'a2', role: 'assistant', source: { kind: 'model', provider: 'openai', model: 'gpt-5' }, content: [{ type: 'text', text: 'A fresh assistant-only fact.' }] },
  ],
  previousSummary: '[Session Goal]\n- keep the parser goal\n\n---\n\n[assistant]\nold transcript',
})
assert.match(transcriptOnly, /A fresh assistant-only fact\./)
console.log('OK: assistant-only fresh transcript survives checkpoint merge')

const injected = [
  { id: 'sys', role: 'system', source: { kind: 'system' }, content: [{ type: 'text', text: 'SYSTEM-PERSONA-ONLY' }] },
  { id: 'instructions', role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: '禁止修改用户源码中的 tests。INJECTED-INSTRUCTIONS' }] },
  { id: 'skills', role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'SKILL-CATALOG-ONLY' }] },
  { id: 'time', role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'TIME-CONTEXT-ONLY' }] },
  { id: 'agent', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: 'Agent report: AGENT-CONTEXT-ONLY' }] },
  { id: 'direct', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Implement the active parser task.' }] },
]
const injectedNodes = injected.map((message, seq) => ({ seq: seq + 20, message }))
const injectedEntries = compileInstantRegion(injectedNodes, DEFAULT_INSTANT_OPTIONS, Number.MAX_SAFE_INTEGER)
assert.ok(!injectedEntries.entries.some((entry) => /SYSTEM-PERSONA|INJECTED-INSTRUCTIONS|SKILL-CATALOG|TIME-CONTEXT/u.test(entry.text)),
  'transient prompt material is omitted before entering the checkpoint history')
assert.ok(injectedEntries.entries.some((entry) => entry.text.includes('[context]') && entry.text.includes('AGENT-CONTEXT-ONLY')),
  'agent reports remain available as lower-priority context')
const injectedSummary = compileBlackholeSummary({
  messages: injected,
  seqs: injectedNodes.map((node) => node.seq),
  briefEntries: injectedEntries.entries,
  maxTokens: 2_000,
})
assert.match(injectedSummary, /Implement the active parser task\./)
assert.doesNotMatch(injectedSummary, /SYSTEM-PERSONA|INJECTED-INSTRUCTIONS|SKILL-CATALOG|TIME-CONTEXT/u)
const injectedPreferences = injectedSummary.split('[User Preferences]\n')[1]?.split('\n\n---\n\n')[0] ?? ''
assert.doesNotMatch(injectedPreferences, /禁止修改用户源码中的 tests|INJECTED-INSTRUCTIONS/u)
console.log('OK: transient prompts are omitted and harness reports are not user instructions')

const oldGoal = compileBlackholeSummary({
  messages: [],
  activeGoal: 'OLD-ACTIVE-GOAL: prove the initial abstraction.',
  maxTokens: 2_000,
})
const nextGoal = compileBlackholeSummary({
  messages: [],
  previousSummary: oldGoal,
  activeGoal: 'NEW-ACTIVE-GOAL: connect the production save path.',
  maxTokens: 2_000,
})
const nextGoalSection = nextGoal.split('[Session Goal]\n')[1]?.split('\n\n---\n\n')[0] ?? ''
assert.match(nextGoalSection, /NEW-ACTIVE-GOAL/u)
assert.doesNotMatch(nextGoalSection, /OLD-ACTIVE-GOAL/u)
assert.match(nextGoal, /\[previous goal\] OLD-ACTIVE-GOAL/u,
  'a superseded goal moves to optional history rather than remaining active')
console.log('OK: goal rollover replaces active state and demotes the prior goal')

const eventHistory = Array.from({ length: 80 }, (_, index) => ({
  seq: index + 100,
  kind: 'text',
  text: `[assistant] HIST-${index} ${'verified detail '.repeat(4)}(seq ${index + 100})`,
}))
const boundedHistory = compileBlackholeSummary({
  messages: [],
  activeGoal: 'ACTIVE-GOAL: keep the current proof objective.',
  briefEntries: eventHistory,
  maxTokens: 1_000,
})
assert.ok(estimateEntryTokens(boundedHistory) <= 1_000, 'task-aware history stays within the checkpoint budget')
assert.match(boundedHistory, /HIST-79/u, 'the newest event detail survives')
assert.doesNotMatch(boundedHistory, /HIST-0\s/u, 'old event detail is forgotten from the active checkpoint')
assert.match(boundedHistory, /Omitted source:.*seq/u, 'forgotten details remain addressable through recall ranges')
console.log('OK: active-task checkpoints cap carried event detail and preserve recall ranges')

console.log('ALL BLACKHOLE SUMMARY TESTS PASSED')
