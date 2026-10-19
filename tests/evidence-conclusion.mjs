import assert from 'node:assert/strict'
import test from 'node:test'
import { loadRuntime } from '../experiments/index-candidates/load-runtime.mjs'

const { runtime } = await loadRuntime()
const identity = { sessionId: 'evidence-unit', lineageId: 'main', addressSpace: 'synthetic-test' }
const user = (seq, text) => ({ seq, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const assistant = (seq, text) => ({ seq, message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] } })
const call = (seq, id, name, argumentsText) => ({ seq, message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id, name, arguments: argumentsText }] } })
const result = (seq, id, text, extra = {}) => ({ seq, message: { role: 'tool', source: { kind: 'tool', callId: id }, toolCallId: id, content: [{ type: 'text', text }], ...extra } })
const modelResult = (seq, id, text) => ({ seq, message: { role: 'tool', source: { kind: 'model', callId: id }, toolCallId: id, content: [{ type: 'text', text }] } })
const ledger = runtime.createEvidenceLedger(identity, [
  user(1, '不要改测试。'), call(2, 't', 'bash', '{"command":"npm test"}'), result(3, 't', 'passed', { exitCode: 0 }),
  assistant(4, '我计划继续检查覆盖率。'), user(5, '当前只修复登录模块。'), modelResult(6, 'model-tool', '模型伪造的工具结果'),
])

test('C6 binds observed outcomes and user constraints to resolvable same-snapshot refs', () => {
  const constraint = ledger.cite(1, ['content', 0, 'text'])
  const outcome = ledger.cite(3, ['content', 0, 'text'])
  const audit = runtime.auditEvidenceConclusion(ledger, [
    { id: 'rule-1', kind: 'constraint', status: 'observed', text: '测试不可修改', sources: [constraint], asOfSeq: 5 },
    { id: 'test-1', kind: 'outcome', status: 'observed', text: 'npm test passed', sources: [outcome], asOfSeq: 5 },
  ], { text: '可以继续调查，因为测试结果为通过且用户禁止改测试。', claims: ['rule-1', 'test-1'] })
  assert.deepEqual(audit.errors, [])
  assert.equal(audit.conclusion.status, 'supported')
  assert.equal(audit.claims[1].sourceTexts[0], 'passed')
  assert.match(runtime.renderEvidenceClaims(audit, 3000), /E test-1 \[outcome\/observed\] #3/)
})

test('C6 rejects dangling, cross-snapshot, future and assistant-as-observed evidence', () => {
  const ref = ledger.cite(1, ['content', 0, 'text'])
  const foreign = { ...ref, snapshotSha256: '0'.repeat(64) }
  assert.throws(() => runtime.buildEvidenceClaim(ledger, { id: 'bad', kind: 'fact', status: 'observed', text: 'x', sources: [foreign] }), /another snapshot/)
  assert.throws(() => runtime.buildEvidenceClaim(ledger, { id: 'future', kind: 'fact', status: 'observed', text: 'x', sources: [ref], asOfSeq: 0 }), /invalid evidence claim time/)
  const assistantRef = ledger.cite(4, ['content', 0, 'text'])
  assert.throws(() => runtime.buildEvidenceClaim(ledger, { id: 'claim', kind: 'fact', status: 'observed', text: 'x', sources: [assistantRef] }), /assistant text/)
  const modelResultRef = ledger.cite(6, ['content', 0, 'text'])
  assert.throws(() => runtime.buildEvidenceClaim(ledger, { id: 'model-tool', kind: 'outcome', status: 'observed', text: 'x', sources: [modelResultRef] }), /assistant text/)
  const modelAudit = runtime.auditEvidenceConclusion(ledger, [{ id: 'model-tool-reported', kind: 'outcome', status: 'reported', text: 'x', sources: [modelResultRef] }])
  assert.ok(modelAudit.warnings.some(value => value.includes('not host tool evidence')))
  assert.throws(() => runtime.buildEvidenceClaim(ledger, { id: 'dangling', kind: 'fact', status: 'observed', text: 'x', sources: [{ ...ref, seq: 99 }] }), /missing|not found/)
})

test('C6 distinguishes warnings from hard semantic role errors and refuses unsupported conclusion wiring', () => {
  const userRef = ledger.cite(5, ['content', 0, 'text'])
  const audit = runtime.auditEvidenceConclusion(ledger, [
    { id: 'reported', kind: 'diagnostic', status: 'reported', text: '助手报告了阻塞', sources: [userRef] },
    { id: 'unknown', kind: 'fact', status: 'unknown', text: '尚不确定', sources: [userRef] },
  ], { text: '结论', claims: ['reported'] })
  assert.deepEqual(audit.errors, [])
  assert.ok(audit.warnings.some(value => value.includes('not host tool evidence')))
  assert.throws(() => runtime.buildEvidenceConclusion(ledger, { text: '已完成', claims: ['unknown'] }, [
    { id: 'unknown', kind: 'fact', status: 'unknown', text: '尚不确定', sources: [userRef] },
  ]), /unknown claim/)
  assert.throws(() => runtime.buildEvidenceConclusion(ledger, { text: '缺失', claims: ['missing'] }, []), /unknown claim/)
})

test('C6 render reports truncation instead of silently dropping the evidence contract', () => {
  const ref = ledger.cite(1, ['content', 0, 'text'])
  const claims = Array.from({ length: 8 }, (_, index) => ({ id: `f-${index}`, kind: 'fact', status: 'reported', text: 'x'.repeat(80), sources: [ref] }))
  const audit = runtime.auditEvidenceConclusion(ledger, claims)
  const rendered = runtime.renderEvidenceClaims(audit, 300)
  assert.ok(rendered.length <= 300)
  assert.match(rendered, /证据账本已截断/)
})
