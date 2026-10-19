import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { PROTOCOL, TOOL, FINALIZE, hasToolMarkup, assertNoSecrets, initialMessages, json, reservation, reserve, serveRecall, sha, usageCost } from './protocol.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const under = (root, name) => {
  const path = resolve(root, name), rel = relative(root, path)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('PATH_ESCAPE')
  return path
}

export function verifyFreeze(snapshot) {
  const manifestBytes = readFileSync(join(snapshot, 'manifest.json'))
  assert.equal(sha(manifestBytes), readFileSync(join(snapshot, 'manifest.sha256'), 'utf8').trim())
  const manifest = JSON.parse(manifestBytes)
  assert.equal(manifest.protocol, PROTOCOL.id)
  assert.deepEqual(JSON.parse(readFileSync(join(snapshot, 'protocol.json'), 'utf8')), PROTOCOL)
  assert.equal(manifest.tasks.length, 3)
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.equal(sha(readFileSync(under(snapshot, file))), hash, `snapshot drift: ${file}`)
    if (file.startsWith('implementation/')) assert.equal(sha(readFileSync(under(repo, file.slice(15)))), hash, `implementation drift: ${file}`)
  }
  return { manifest, manifestSha256: sha(manifestBytes) }
}

export function previousSpending(priorRuns) {
  let peak = 0, offPeak = 0
  const seen = new Set(), evidence = []
  for (const directory of priorRuns) {
    const root = resolve(directory)
    if (seen.has(root)) throw new Error('DUPLICATE_PRIOR_RUN')
    seen.add(root)
    const hashes = JSON.parse(readFileSync(join(root, 'SHA256.json'), 'utf8'))
    for (const [file, expected] of Object.entries(hashes)) assert.equal(sha(readFileSync(under(root, file))), expected, 'prior run drift')
    assert.ok(hashes['results.json'], 'prior results must be covered by manifest')
    const results = JSON.parse(readFileSync(join(root, 'results.json'), 'utf8'))
    if (results.status !== 'complete' || results.heldReservationYuan !== 0
      || (results.priorRuns?.length ?? 0) > 0
      || ![results.peakSpentYuan, results.offPeakSpentYuan].every(value => Number.isFinite(value) && value >= 0)) throw new Error('UNRESOLVED_PRIOR_SPENDING')
    peak += results.peakSpentYuan; offPeak += results.offPeakSpentYuan
    evidence.push({ directory: root, resultsSha256: hashes['results.json'], peakYuan: results.peakSpentYuan, offPeakYuan: results.offPeakSpentYuan })
  }
  return { peak, offPeak, evidence }
}

export async function run({ snapshot, output, key, priorRuns = [], onProgress = () => {} }) {
  if (!key || typeof key !== 'string') throw new Error('API key required through memory or environment')
  snapshot = resolve(snapshot); output = resolve(output)
  if (existsSync(output)) throw new Error('refuses existing output; interrupted paid runs are never silently replayed')
  const frozen = verifyFreeze(snapshot), { manifest } = frozen
  const prior = previousSpending(priorRuns)
  const runtime = await import(pathToFileURL(join(snapshot, 'candidate-runtime.mjs')).href)
  const tasks = manifest.tasks.map(task => {
    const input = JSON.parse(readFileSync(join(snapshot, `inputs/${task.name}.json`), 'utf8'))
    return { ...task, ...input, ledger: runtime.createEvidenceLedger(input.identity, input.nodes) }
  })
  const requests = tasks.flatMap(task => PROTOCOL.candidates.map(candidate => {
    const checkpoint = readFileSync(join(snapshot, `checkpoints/${task.name}-${candidate}.txt`), 'utf8')
    const messages = initialMessages(checkpoint, task.nextUser)
    const body = { model: PROTOCOL.model, messages, tools: [TOOL], thinking: PROTOCOL.thinking,
      max_tokens: PROTOCOL.maxCompletionTokens, temperature: PROTOCOL.temperature, stream: false }
    assertNoSecrets(JSON.stringify(body))
    reserve(0, 0, reservation(body).yuan)
    return { task, candidate, messages }
  }))
  // Sum of first-call upper bounds is checked before making the first paid request.
  const initialReserve = requests.reduce((total, item) => total + reservation({ model: PROTOCOL.model, messages: item.messages,
    tools: [TOOL], thinking: PROTOCOL.thinking, max_tokens: PROTOCOL.maxCompletionTokens,
    temperature: PROTOCOL.temperature, stream: false }).yuan, 0)
  if (initialReserve + prior.peak > PROTOCOL.maxYuan) throw new Error('INITIAL_MATRIX_BUDGET')
  mkdirSync(output)
  const hashes = {}
  const put = (file, data) => {
    const path = under(output, file); mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data, { flag: 'wx' }); hashes[file] = sha(data)
  }
  put('frozen-manifest.json', json(manifest)); put('protocol.json', json(PROTOCOL))
  let peakSpent = prior.peak, offPeakSpent = prior.offPeak, heldReservation = 0, networkCalls = 0
  let active
  const cells = [], progress = { status: 'running', protocol: PROTOCOL.id, snapshot,
    manifestSha256: frozen.manifestSha256, model: PROTOCOL.model, maxYuan: PROTOCOL.maxYuan,
    priorRuns: prior.evidence, priorPeakSpentYuan: prior.peak, priorOffPeakSpentYuan: prior.offPeak,
    cells, networkCalls: 0, peakSpentYuan: 0, offPeakSpentYuan: 0, heldReservationYuan: 0 }
  const persist = () => {
    Object.assign(progress, { networkCalls, peakSpentYuan: peakSpent, offPeakSpentYuan: offPeakSpent, heldReservationYuan: heldReservation })
    writeFileSync(join(output, 'progress.json'), json(progress))
    onProgress({ status: progress.status, networkCalls, cells: cells.length, peakSpentYuan: peakSpent, heldReservationYuan: heldReservation })
  }
  const finishCell = (status, finalAnswer = '') => {
    const { task, candidate, calls, meter, messages, peakYuan } = active
    const citedSeqs = [...new Set([...finalAnswer.matchAll(/#(\d+)/g)].map(m => Number(m[1])))]
    const cell = { task: task.name, candidate, status, calls, modelCalls: calls.length,
      recallCalls: meter.calls, recallBytes: meter.bytes, peakYuan, finalAnswer, citedSeqs,
      invalidCitedSeqs: citedSeqs.filter(seq => !task.nodes.some(n => n.seq === seq)) }
    cells.push(cell); put(`cells/${task.name}-${candidate}.json`, json({ ...cell, transcript: messages }))
    active = undefined
  }
  persist()
  try {
    // Rotate arm order by task to reduce a fixed cache/order advantage.
    for (const [taskIndex, task] of tasks.entries()) {
      const order = [...PROTOCOL.candidates.slice(taskIndex), ...PROTOCOL.candidates.slice(0, taskIndex)]
      for (const candidate of order) {
        const setup = requests.find(item => item.task === task && item.candidate === candidate)
        const messages = [...setup.messages], meter = { calls: 0, bytes: 0 }, calls = []
        let cellPeak = 0, finalAnswer = '', status = 'call-limit'
        active = { task, candidate, calls, meter, messages, peakYuan: 0 }
        for (let round = 0; round < PROTOCOL.maxModelCalls; round++) {
          const finalize = round === PROTOCOL.maxModelCalls - 1 || meter.calls >= PROTOCOL.maxRecallCalls
          const body = { model: PROTOCOL.model,
            messages: finalize ? [...messages, { role: 'user', content: FINALIZE }] : messages,
            ...(finalize ? {} : { tools: [TOOL], tool_choice: 'auto' }), thinking: PROTOCOL.thinking,
            max_tokens: PROTOCOL.maxCompletionTokens, temperature: PROTOCOL.temperature, stream: false,
          }
          assertNoSecrets(JSON.stringify(body))
          const bound = reservation(body)
          try { reserve(peakSpent, cellPeak, bound.yuan) } catch {
            status = 'budget-stop'; break
          }
          // Persist a full reservation before dispatch. Unknown transport outcomes retain it and halt the run.
          heldReservation = bound.yuan; networkCalls++; persist()
          const stem = `calls/${task.name}-${candidate}-${round + 1}`
          put(`${stem}-request.json`, json(body))
          const start = Date.now()
          const response = await fetch(PROTOCOL.endpoint, { method: 'POST', redirect: 'error',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify(body), signal: AbortSignal.timeout(90000) })
          const raw = await response.text()
          try {
            assertNoSecrets(raw); put(`${stem}-response.raw.txt`, raw)
          } catch (error) {
            if (!String(error.message).startsWith('SECRET_PATTERN')) throw error
            put(`${stem}-response-redacted.json`, json({ status: response.status, sha256: sha(raw), reason: 'secret pattern; raw body omitted' }))
            throw error
          }
          if (!response.ok) throw new Error(`HTTP_${response.status}; no automatic retry`)
          const data = JSON.parse(raw), usage = usageCost(data.usage)
          put(`${stem}-response.json`, json(data))
          peakSpent += usage.peakYuan; offPeakSpent += usage.offPeakYuan; cellPeak += usage.peakYuan; heldReservation = 0
          active.peakYuan = cellPeak
          const choice = data.choices?.[0], message = choice?.message
          const record = { round: round + 1, id: data.id, model: data.model, systemFingerprint: data.system_fingerprint,
            finishReason: choice?.finish_reason, ms: Date.now() - start, reservation: bound, usage }
          calls.push(record)
          if (usage.prompt > bound.inputUpper || usage.output > PROTOCOL.maxCompletionTokens || usage.peakYuan > bound.yuan
            || peakSpent > PROTOCOL.maxYuan || cellPeak > PROTOCOL.cellMaxYuan) throw new Error('RESERVATION_EXCEEDED')
          if (data.model !== PROTOCOL.model) throw new Error('MODEL_DRIFT')
          if (!message || message.role !== 'assistant') throw new Error('INVALID_RESPONSE')
          messages.push({ role: 'assistant', content: message.content ?? null,
            ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) })
          if (!message.tool_calls?.length) {
            finalAnswer = message.content ?? ''
            status = hasToolMarkup(finalAnswer) ? 'invalid-tool-markup'
              : choice.finish_reason === 'stop' && finalAnswer ? 'answered' : `incomplete-${choice.finish_reason}`
            persist(); break
          }
          for (const call of message.tool_calls) {
            let result
            try {
              result = call.function?.name === 'recall' ? serveRecall(task.ledger, JSON.parse(call.function.arguments), meter) : { error: 'UNKNOWN_TOOL' }
            } catch { result = { error: 'INVALID_TOOL_JSON' } }
            messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) })
          }
          persist()
        }
        finishCell(status, finalAnswer); persist()
      }
    }
    progress.status = cells.length === 12 && cells.every(cell => cell.status === 'answered') ? 'complete' : 'incomplete'
  } catch (error) {
    progress.status = 'stopped'
    if (active) finishCell('stopped')
    // Network libraries can include the request configuration in exceptions. Only controlled messages are saved.
    progress.error = /^(HTTP_\d+|INVALID_USAGE|INVALID_RESPONSE|MODEL_DRIFT|RESERVATION_EXCEEDED|SECRET_PATTERN)/u.test(String(error.message))
      ? String(error.message).split(';')[0] : 'TRANSPORT_OR_PROTOCOL_ERROR; no retry; retained worst-case reservation'
  }
  persist()
  put('results.json', json(progress))
  const sums = PROTOCOL.candidates.map(candidate => {
    const rows = cells.filter(cell => cell.candidate === candidate)
    return { candidate, answered: rows.filter(row => row.status === 'answered').length,
      modelCalls: rows.reduce((s, r) => s + r.modelCalls, 0), recallCalls: rows.reduce((s, r) => s + r.recallCalls, 0),
      promptTokens: rows.reduce((s, r) => s + r.calls.reduce((n, c) => n + c.usage.prompt, 0), 0),
      outputTokens: rows.reduce((s, r) => s + r.calls.reduce((n, c) => n + c.usage.output, 0), 0),
      peakYuan: rows.reduce((s, r) => s + r.peakYuan, 0), invalidCitations: rows.reduce((s, r) => s + r.invalidCitedSeqs.length, 0) }
  })
  put('aggregate.json', json(sums))
  put('REPORT.md', `# Real continuation decision pilot\n\nStatus: ${progress.status}. ${cells.length}/12 cells recorded; ${networkCalls} model/API requests.\n\nThree historical sessions, four frozen arms, exact next user messages; read-only recall. This does not measure executed task completion. No automatic retries. v2 reruns all arms after the v1 finalization defect; it is exposed to the same task inputs, not new independent acceptance.\n\nThis run at peak rates: ${(peakSpent - prior.peak).toFixed(6)} CNY. Cumulative peak-price usage including prior runs: ${peakSpent.toFixed(6)} CNY. Cumulative off-peak-price usage: ${offPeakSpent.toFixed(6)} CNY. Unresolved reservation: ${heldReservation.toFixed(6)} CNY. Cumulative local ceiling: 2.8 CNY. These are documented rate calculations, not an account invoice.\n\n| Arm | Substantive response format / 3 | Model calls | Recall calls | Prompt tokens including retransmission | Output tokens | Peak CNY | Invalid citation addresses |\n|---|---:|---:|---:|---:|---:|---:|---:|\n${sums.map(row => `| ${row.candidate} | ${row.answered}/3 | ${row.modelCalls} | ${row.recallCalls} | ${row.promptTokens} | ${row.outputTokens} | ${row.peakYuan.toFixed(6)} | ${row.invalidCitations} |`).join('\n')}\n\nA format-valid response or citation address does not prove answer quality or claim-to-evidence correctness. Responses require separate blinded rubric review. No production default or package entry was changed.\n\nFrozen manifest SHA-256: ${frozen.manifestSha256}\n`)
  writeFileSync(join(output, 'SHA256.json'), json(hashes), { flag: 'wx' })
  return { output, ...progress, aggregate: sums }
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = flag => process.argv[process.argv.indexOf(flag) + 1]
  if (!process.argv.includes('--snapshot') || !process.argv.includes('--out')) throw new Error('--snapshot and --out required')
  const result = await run({ snapshot: arg('--snapshot'), output: arg('--out'), key: process.env.DSH_EVAL_KEY,
    priorRuns: process.argv.includes('--prior-run') ? [arg('--prior-run')] : [],
    onProgress: progress => console.log(JSON.stringify(progress)) })
  console.log(JSON.stringify({ output: result.output, status: result.status }))
  if (result.status !== 'complete') process.exitCode = 1
}
