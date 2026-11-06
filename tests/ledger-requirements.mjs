/**
 * Verbatim ledger: the two extraction defects found on real regions, and the
 * quoted-instruction section that replaces prose for constraints.
 *
 * Every assertion here is a measured regression:
 *
 * 1. `HARD_FAIL` used to anchor with `^(?:Error:|…)`, which binds the anchor to
 *    the first alternative only — `TypeError:` / `ReferenceError:` / `LlmError:`
 *    were invisible. On a real region the single useful fact was a
 *    `TypeError: Cannot mix BigInt…`, and the checkpoint recorded `fails: 0`.
 * 2. The same collector dropped any failure line over 200 characters. The
 *    missing-API-key failure in the custom-header session is 324 characters, so
 *    that region's checkpoint lost the one fact worth keeping.
 * 3. A ledger has no prose, which measured as **0% constraint retention** — the
 *    paths survived and "只允许调用 free 模型" did not. The `U` section quotes the
 *    user verbatim instead of paraphrasing (a paraphrase is exactly what loses
 *    a prohibition), keeps at most three, and is additive to F/P/C.
 *
 * Run: node tests/ledger-requirements.mjs
 */
import assert from 'node:assert/strict'
import {
  DEFAULT_LEDGER_OPTIONS, parseLedger, parseRequirementText, renderLedger, collectRequirements,
} from '../lib/index.js'

const options = { ...DEFAULT_LEDGER_OPTIONS }

const node = (seq, role, text, source) => ({
  seq,
  message: { role, content: [{ type: 'text', text }], ...(source === undefined ? {} : { source }) },
})
const tool = (seq, text) => node(seq, 'tool', text)
const user = (seq, text) => node(seq, 'user', text, { kind: 'user' })

// Atom lines are anchored by default (`F#12 …`), so the prefix test has to
// allow the anchor rather than assume a bare marker.
const failLines = (result) => result.text.split('\n').filter((line) => /^F(#\d+)? /.test(line))
const uLines = (result) => result.text.split('\n').filter((line) => line.startsWith('U '))

// --- 1. typed errors are hard failures -------------------------------------
for (const line of [
  'TypeError: Cannot mix BigInt and other types, use explicit conversions',
  'ReferenceError: rows is not defined',
  'LlmError: 429 rate limit exceeded, retry after 60s',
  'Error: spawn node ENOENT',
  'error TS2741: Property warmup is missing in type',
  'fatal: not a git repository (or any of the parent directories)',
]) {
  const out = renderLedger([tool(1, line)], options)
  assert.equal(out.stats.fails, 1, `failure line should be kept: ${line}`)
  assert.match(out.text, /^F#?\d* /m)
  // Anchored by default: the line must point at the message it came from.
  assert.match(out.text, /^F#1 /m)
  assert.ok(out.text.includes(line.slice(0, 20)), `F line keeps the text: ${line}`)
}

// A non-failure line (a 200 log line) is still not an atom.
const ok = renderLedger([tool(1, '2026-10-17T02:41:00Z handler="orders.create" status=200 elapsed=12ms')], options)
assert.equal(ok.stats.fails, 0, 'a 200 log line is not a failure')
assert.equal(failLines(ok).length, 0)

// --- 2. long failure lines are kept, visibly cut ---------------------------
const longLine = `Error: DeepSeek search has no API key configured. ${'trace '.repeat(50)}`
assert.ok(longLine.length > 240, 'the fixture must exceed the old 200-character cap')
const long = renderLedger([tool(1, longLine)], options)
assert.equal(long.stats.fails, 1, 'a long failure line is not silently dropped')
const longF = failLines(long)[0]
// Strip the anchor before asserting on the body: `atomChars` bounds the text,
// not the address that points at it.
const longBody = longF.replace(/^F(#\d+)? /, '')
assert.ok(longBody.startsWith('Error: DeepSeek search has no API key'), longBody)
assert.ok(longBody.endsWith('…'), 'a cut failure line ends with an ellipsis instead of pretending to be whole')
assert.ok(longBody.length <= options.atomChars + 1, `F line respects atomChars: ${longBody.length}`)

// --- 3. the user's instructions are quoted, newest last --------------------
const prose = '帮我把这个函数改快一点。先别改测试，也不要动公共接口。'
const quoted = renderLedger([user(1, prose), tool(2, 'TypeError: boom boom boom')], options)
assert.equal(quoted.stats.requirements, 2)
const firstU = uLines(quoted).join('\n')
assert.ok(firstU.includes('帮我把这个函数改快一点'), firstU)
assert.ok(firstU.includes('先别改测试'), 'the rule at the end of a long message is found too')
assert.ok(quoted.text.indexOf('## 用户要求') >= 0)
assert.ok(
  quoted.text.indexOf('## 用户要求') < quoted.text.indexOf('## 关键事实'),
  'constraints are read before the facts they constrain',
)

// The verbatim words survive a round trip through parseLedger (accumulation).
assert.deepEqual(parseLedger(quoted.text).requirements, ['帮我把这个函数改快一点。', '先别改测试，也不要动公共接口。'])

// --- 4. count limits never discard an active rule --------------------------
const packed = renderLedger(
  [user(1, '第一条要求，用中文回答。'), user(2, '第二条要求，不要改测试。'), user(3, '第三条要求，只允许调用 free 模型。'), user(4, '第四条要求，禁止 git stash。')],
  options,
)
assert.equal(packed.stats.requirements, 4, 'REQUIREMENT_COUNT caps optional goals, never active rules')
const packedU = uLines(packed)
assert.ok(packedU.some((line) => line.includes('第一条要求')), 'the oldest active rule survives')
assert.ok(packedU[3].includes('第四条要求'), 'the newest instruction is last')

const firstPass = renderLedger([user(1, '只允许调用 free 模型。'), user(2, '不要改测试。')], options)
const secondPass = renderLedger([user(3, '回答用中文。'), user(4, '禁止 git stash。')], options, firstPass.text)
const carriedU = uLines(secondPass)
assert.equal(carriedU.length, 4)
assert.ok(carriedU.some((line) => line.includes('不要改测试')), 'a carried constraint survives re-compaction')
assert.ok(carriedU.some((line) => line.includes('只允许调用 free')), 'an older active prohibition must not be dropped')
assert.ok(carriedU[3].includes('禁止 git stash'), 'newest still last after merging')

// --- 5. injected context is never quoted as a user instruction -------------
const injected = renderLedger(
  [
    node(1, 'user', '本轮可用技能：…', { kind: 'skill-catalog', form: 'catalog' }),
    node(2, 'user', '<runtime-context>…</runtime-context>', { kind: 'runtime-context', form: 'snapshot' }),
    node(3, 'user', 'snapshot without a kind', { form: 'snapshot' }),
    node(4, 'assistant', 'the user said: 不要改测试'),
    node(5, 'user', '工具结果', { kind: 'tool', callId: 'c1' }),
    tool(6, 'TypeError: something failed at boot'),
  ],
  options,
)
assert.equal(injected.stats.requirements, 0, 'only the user’s own words are quoted')
assert.ok(!injected.text.includes('## 用户要求'), 'no empty section is emitted')

// collectRequirements itself sees the same set (the benchmarks call it directly).
assert.equal(
  collectRequirements([user(1, '用中文回答。'), node(2, 'user', 'catalog', { kind: 'skill-catalog' })]).length,
  1,
)

// --- 6. a requirement is not cut off after its first sentence --------------
// Each case is one of the shapes that used to lose the actionable half.
{
  const short = parseRequirementText('别在整手机了好吗？直接电脑上操作', 1)
  assert.equal(short.length, 1, 'a short message is one entry, not one entry per sentence')
  assert.ok(short[0].text.includes('直接电脑上操作'),
    'the instruction lives in the second sentence; keeping only the question loses it')

  // Nothing is lost by the sentence path here, so it must be left alone: this
  // message produces two joined sentences and rewriting it whole would be a
  // change with no benefit.
  const both = parseRequirementText('帮我把这个函数改快一点。先别改测试，也不要动公共接口。', 2)
  assert.equal(both.length, 2, 'a message whose sentences all survive keeps its sentence structure')
  assert.equal(both[0].kind, 'goal')
  assert.equal(both[1].kind, 'constraint')

  // A numbered list is a list of requirements even without a rule word.
  const listed = parseRequirementText(
    '这些都修复了吗？1. build_dsp_chain 从未把 chain 采样率下发给各 stage。2. 卷积注册表用 is_quiescent() 剪枝。', 3)
  const texts = listed.map((item) => item.text).join(' | ')
  assert.ok(texts.includes('build_dsp_chain'), `the numbered payload must survive: ${texts}`)
  assert.ok(texts.includes('is_quiescent'), `every item, not just the first: ${texts}`)
  assert.equal(listed[0].kind, 'goal', 'the question stays first')

  // …but a transcript bullet is not a user list. `• Ran <cmd>` is how a tool
  // call is rendered, and an injected context block arrives full of them.
  const transcript = parseRequirementText(
    '今晚把这件事做完。' + 'x'.repeat(130) + '\n• Ran Get-ChildItem -LiteralPath C:\\tmp\n• Read src/a.ts', 4)
  const transcriptText = transcript.map((item) => item.text).join(' | ')
  assert.ok(!transcriptText.includes('Ran Get-ChildItem'), `a transcript bullet is not a requirement: ${transcriptText}`)

  // Short-circuiting to the whole message must not swallow a revocation:
  // collectRequirements drops that kind, so it has to keep the long path.
  const revoked = parseRequirementText('撤销刚才那条限制。以后可以改测试了。', 5)
  assert.equal(revoked[0].kind, 'revocation', 'a revocation is not flattened into a goal')
}

// English rule words match whole words only. As substrings, `only` matched
// `commonly`, `never` matched `nevertheless` and `do not` matched `do nothing`,
// so an ordinary sentence became a pinned constraint.
{
  const kinds = (text) => parseRequirementText(text, 1).map((item) => item.kind)
  for (const text of [
    'Check the logs. The test commonly fails on Windows.',
    'Ship the fix. Nevertheless the docs lag behind.',
    'Look at the trace. Do nothing until CI is green.',
    'Read the diff. The mustache template renders twice.',
  ]) {
    assert.ok(!kinds(text).includes('constraint'), `no rule word inside another word: ${text} → ${kinds(text)}`)
  }
  for (const text of [
    'Run the build. Only touch src/.',
    "Fix it. Don't change the public API.",
    'Fix it. Don’t change the public API.',
    'Fix it. Avoid adding dependencies.',
    'Fix it. NEVER force-push.',
    '修一下。不要改公共接口。',
  ]) {
    assert.ok(kinds(text).includes('constraint'), `a real rule word still counts: ${text} → ${kinds(text)}`)
  }
  // `rather` only decides preference vs constraint once a rule word matched.
  assert.ok(kinds("Please use pnpm, I'd rather not mix lockfiles.").includes('preference'), 'rather marks a preference')
  assert.deepEqual(kinds('Please use pnpm for the ratherite build.'), ['constraint'], 'but not inside another word')
}

console.log('ledger-requirements: PASS')
