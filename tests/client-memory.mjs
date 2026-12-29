/** Exercise the real MemoryPanel and shared request implementation offline. */
import assert from 'node:assert/strict'
import { flush, harness, textContent } from './client-harness.mjs'

const SESSION_IDS = ['alpha', 'beta', 'branch/a?b&c']
const sessionSummary = (id, patch = {}) => ({
  id, origin: 'root', seq: 1500, running: false, queued: false, canRun: true, runReason: null, ...patch,
})
const record = (patch = {}) => ({
  kind: 'observation', id: 'o-protected', content: '<img src=x onerror="throw 1"> literal memory',
  contentTruncated: true, relevance: 'critical', protected: true, status: 'dropped', time: 100,
  sourceSeqs: [11, 22, 33, 44], supportIDs: [], anchorsTruncated: false,
  committed: true, confirmed: true, visible: false, ...patch,
})

function memoryView(id = 'alpha', patch = {}) {
  const base = {
    schemaVersion: 1, session: sessionSummary(id), enabled: true, snapshotSeq: 1450,
    offset: 0, limit: 10, total: 5, hasMore: true,
    records: [record(), record({
      kind: 'reflection', id: 'r-superseded', content: 'Reflection content', contentTruncated: false,
      relevance: 'medium', protected: false, status: 'superseded', sourceSeqs: [44],
      supportIDs: ['o-one', 'o-two', 'o-three', 'o-four'], anchorsTruncated: true, confirmed: 'unknown', visible: true,
    })],
    counts: { observations: 4, reflections: 1, activeObservations: 3, activeReflections: 0,
      dropped: 1, superseded: 1, protected: 2, invalidRecords: 7, collisions: 8 },
    watermarks: { committedLogSeq: 1200, observedThroughSeq: 1100, reflectedThroughSeq: 1000 },
    confirmation: { state: 'known', logSeq: 1150, observedThroughSeq: 1050, reflectedThroughSeq: 950,
      source: 'active-provider-exact-prefix-readback', reason: null },
    visibility: { state: 'known', source: 'current-surface-checkpoints', surfaceGeneration: 12,
      checkpointSeqs: [1300, 1400], visibleRecords: 3, reason: null },
    tail: { sourceCount: 9, tokens: 2300 },
    runtime: { running: false, queued: false, generation: 4, pendingRecordSeq: 1199, error: 'last worker error' },
    usage: { successfulBatches: 6, inputTokens: 4500, outputTokens: 650,
      last: [{ stage: 'observer', provider: 'fallback-route', model: 'actual-success-model',
        inputTokens: 300, outputTokens: 40, logSeq: 1200 },
      { stage: 'reflector', provider: 'reflect-route', model: 'actual-reflector',
        inputTokens: null, outputTokens: null, logSeq: 1190 }] },
    projection: { state: 'known', omittedRecords: 10, omittedProtectedRecords: 2, driftRecords: 4, reason: null },
  }
  return {
    ...base, ...patch,
    session: { ...base.session, ...patch.session }, counts: { ...base.counts, ...patch.counts },
    watermarks: { ...base.watermarks, ...patch.watermarks }, confirmation: { ...base.confirmation, ...patch.confirmation },
    visibility: { ...base.visibility, ...patch.visibility }, tail: { ...base.tail, ...patch.tail },
    runtime: { ...base.runtime, ...patch.runtime }, usage: { ...base.usage, ...patch.usage },
    projection: { ...base.projection, ...patch.projection },
  }
}

const memoryHarness = (options = {}) => harness(() => undefined, {
  ...options, entry: 'memory-panel.tsx', component: 'MemoryPanel',
})
const listResponse = (patch = {}) => ({
  ok: true, sessions: SESSION_IDS.map(id => sessionSummary(id)), truncated: false, limit: 50, ...patch,
})
async function openMemory(options) {
  const page = memoryHarness(options)
  page.calls[0].respond(listResponse())
  await flush()
  return page
}
const sessionMenu = page => page.get(node => node.type === 'Menu')
const sessionTrigger = page => sessionMenu(page).props.anchor
async function chooseSession(page, id) {
  if (!sessionMenu(page).props.open) {
    sessionTrigger(page).props.onClick()
    await flush()
  }
  const menu = sessionMenu(page)
  assert.equal(menu.props.open, true)
  const item = menu.props.items.find(candidate => candidate.id === id)
  assert.ok(item, `session ${id} must be a real Menu item`)
  assert.notEqual(item.disabled, true)
  menu.props.onSelect(item.id)
  await flush()
  assert.equal(sessionMenu(page).props.open, false, 'selection closes the official menu')
}
async function select(page, id, snapshot = memoryView(id)) {
  await chooseSession(page, id)
  const call = page.calls.at(-1)
  assert.ok(call.url.pathname.endsWith('/memory/view'))
  call.respond({ ok: true, view: snapshot })
  await flush()
  return call
}
const button = (page, label) => page.get(node => ['button', 'Button'].includes(node.type) && textContent(node) === label)
function click(page, label) {
  const control = button(page, label)
  assert.notEqual(control.props.disabled, true, `${label} must be enabled`)
  control.props.onClick()
}
const posts = page => page.calls.filter(call => call.init.method === 'POST')
function recordNode(page, id) {
  return page.get(node => node.type === 'li' && node.props.className === 'dsh-bh-memoryRecord'
    && page.nodes(node).some(child => child.type === 'span' && textContent(child) === id))
}
function definition(page, label, root = null) {
  for (const list of (root === null ? page.nodes() : page.nodes(root)).filter(node => node.type === 'dl')) {
    const children = [list.props.children].flat(Infinity)
    const index = children.findIndex(node => node?.type === 'dt' && textContent(node) === label)
    if (index >= 0) {
      assert.equal(children[index + 1]?.type, 'dd')
      return textContent(children[index + 1])
    }
  }
  assert.fail(`missing definition: ${label}`)
}

// Closed settings cannot initiate I/O. Collapsing stops polling without losing the selection.
const lazy = memoryHarness({ initialProps: { expanded: false } })
assert.equal(lazy.calls.length, 0)
lazy.rerender({ expanded: false, settingsKey: 'changed while closed' })
await flush()
assert.equal(lazy.calls.length, 0)
lazy.rerender({ expanded: true })
await flush()
assert.equal(lazy.calls.length, 1)
lazy.calls[0].respond(listResponse())
await flush()
await select(lazy, 'alpha', memoryView('alpha', { runtime: { running: true } }))
lazy.rerender({ expanded: false })
lazy.advance(3000)
await flush()
assert.equal(lazy.calls.length, 2)
lazy.rerender({ expanded: true })
await flush()
assert.equal(lazy.calls.length, 4)
assert.equal(lazy.calls.at(-1).url.searchParams.get('session'), 'alpha')
lazy.rerender({ expanded: false })
assert.ok(lazy.calls.slice(-2).every(call => call.init.signal.aborted))
lazy.unmount()

// The panel has no implicit settings-session context and never runs on read.
const readOnly = await openMemory()
assert.equal(readOnly.calls.length, 1)
assert.equal(sessionMenu(readOnly).props.selectedId, '')
assert.equal(sessionMenu(readOnly).props.open, false)
assert.equal(sessionTrigger(readOnly).type, 'Button')
assert.equal(sessionTrigger(readOnly).props['aria-label'], '会话：选择会话')
assert.equal(sessionTrigger(readOnly).props['aria-haspopup'], 'menu')
assert.equal(sessionTrigger(readOnly).props['aria-expanded'], false)
assert.equal(textContent(sessionTrigger(readOnly)), '选择会话')
assert.equal(sessionMenu(readOnly).props.portal, true)
assert.equal(sessionMenu(readOnly).props.minWidthFromAnchor, true)
assert.equal(sessionMenu(readOnly).props.maxVisibleRows, 8)
assert.equal(sessionMenu(readOnly).props.autoFocus, true)
assert.equal(textContent(readOnly.get(node => node.type === 'label')), '会话')
assert.ok(readOnly.loadedModules().some(url => url.endsWith('/src/client/api.ts')), 'load the real shared request module')
assert.equal(readOnly.nodes().filter(node => ['button', 'Button'].includes(node.type) && textContent(node) === '立即运行').length, 0)
sessionTrigger(readOnly).props.onClick()
await flush()
assert.equal(sessionTrigger(readOnly).props['aria-expanded'], true)
assert.equal(readOnly.calls.length, 1, 'opening the menu never reads or runs a session')
sessionMenu(readOnly).props.onClose()
await flush()
assert.equal(sessionTrigger(readOnly).props['aria-expanded'], false)
assert.equal(readOnly.calls.length, 1, 'dismissal never reads or runs a session')
await chooseSession(readOnly, '')
assert.equal(readOnly.calls.length, 1, 'the empty choice never reads an implicit session')
const encoded = await select(readOnly, 'branch/a?b&c')
assert.equal(encoded.url.pathname, '/settings/blackhole-mode/memory/view', 'use document.baseURI, not an invented absolute route')
assert.equal(encoded.url.searchParams.get('session'), 'branch/a?b&c')
assert.equal(encoded.url.searchParams.get('offset'), '0')
assert.equal(encoded.url.searchParams.get('limit'), '10')
assert.equal(encoded.init.cache, 'no-store')
assert.equal(encoded.init.headers.get('content-type'), 'application/json')
assert.equal(definition(readOnly, '最新记忆记录序号'), '1,200')
assert.equal(definition(readOnly, '已保存至事件序号'), '1,150')
assert.equal(definition(readOnly, '已保存的提取 / 整理进度'), '1,050 / 950')
assert.equal(definition(readOnly, '当前上下文可见'), '3 条记录')
assert.equal(definition(readOnly, '上下文版本'), '12')
assert.equal(definition(readOnly, '当前检查点序号'), '1300, 1400')
assert.equal(definition(readOnly, '提取记录 / 生效中'), '4 / 3')
assert.equal(definition(readOnly, '无效记录 / ID 冲突'), '7 / 8')
assert.equal(definition(readOnly, '因长度限制省略的记忆'), '10')
assert.equal(definition(readOnly, '省略的受保护记录'), '2')
assert.equal(definition(readOnly, '上下文异常引用'), '4')
assert.equal(definition(readOnly, '待处理消息'), '9 条 · 2,300 tokens')
assert.equal(definition(readOnly, '待确认保存的记录序号'), '1,199')
assert.match(definition(readOnly, '最近运行错误'), /上次处理失败/)
assert.equal(definition(readOnly, '累计输入 / 输出'), '4,500 / 650 tokens')
assert.match(readOnly.visibleText(), /fallback-route \/ actual-success-model/)
assert.match(readOnly.visibleText(), /输入 300 · 输出 40 tokens/)
assert.match(readOnly.visibleText(), /输入 未知 · 输出 未知 tokens/)
assert.match(readOnly.visibleText(), /无法确认模型是否已读取/)
assert.match(readOnly.visibleText(), /立即运行可能产生模型费用/)
const droppedRecord = recordNode(readOnly, 'o-protected')
const supersededRecord = recordNode(readOnly, 'r-superseded')
assert.match(textContent(droppedRecord), /已淘汰 · 受保护/)
assert.match(textContent(supersededRecord), /已替代/)
assert.equal(textContent(readOnly.nodes(droppedRecord).find(node => node.type === 'strong')), '提取记录')
assert.equal(textContent(readOnly.nodes(supersededRecord).find(node => node.type === 'strong')), '整理记录')
assert.equal(definition(readOnly, '重要程度', droppedRecord), '关键')
assert.equal(definition(readOnly, '已写入会话', droppedRecord), '是')
assert.equal(definition(readOnly, '已确认保存', droppedRecord), '是')
assert.equal(definition(readOnly, '已加入上下文', droppedRecord), '否')
assert.match(readOnly.visibleText(), /11, 22, 33, 44/)
assert.match(readOnly.visibleText(), /o-one, o-two, o-three, o-four/)
assert.equal(readOnly.nodes().filter(node => node.type === 'details').length, 3)
assert.equal(readOnly.nodes().filter(node => node.type === 'details' && node.props.className === 'dsh-bh-memoryAnchors').length, 2)
const diagnostics = readOnly.get(node => node.type === 'details' && node.props.className === 'dsh-bh-memoryDetails')
assert.equal(diagnostics.props.open, undefined, 'diagnostics start collapsed')
assert.equal(textContent(readOnly.nodes(diagnostics).find(node => node.type === 'summary')), '诊断信息')
const diagnosticSections = readOnly.nodes(diagnostics).filter(node => node.type === 'section')
assert.deepEqual(diagnosticSections.map(section => textContent(readOnly.nodes(section).find(node => node.type === 'h4'))),
  ['记忆状态', '记录统计', '成功调用'])
for (const section of diagnosticSections) {
  assert.ok(readOnly.nodes(section).some(node => node.type === 'h4' && node.props.id === section.props['aria-labelledby']))
}
const diagnosticNodes = new Set(readOnly.nodes(diagnostics))
for (const suffix of ['memory-runtime', 'memory-records']) {
  const section = readOnly.get(node => node.type === 'section' && node.props['aria-labelledby']?.endsWith(suffix))
  assert.equal(diagnosticNodes.has(section), false, `${suffix} stays outside collapsed diagnostics`)
}
const runtimeError = readOnly.get(node => node.type === 'dd' && textContent(node) === 'last worker error')
assert.ok(diagnosticNodes.has(runtimeError), 'only diagnostic details show raw worker errors')
const recordHeadline = node => textContent(readOnly.nodes(node).find(item => item.props?.className === 'dsh-bh-memoryRecordHead'))
assert.match(recordHeadline(droppedRecord), /已保存.*未加入上下文/)
assert.match(recordHeadline(supersededRecord), /保存未确认.*已加入上下文/)
assert.ok(readOnly.nodes().indexOf(droppedRecord) < readOnly.nodes().indexOf(diagnostics))
assert.match(readOnly.visibleText(), /仅显示部分来源和相关记忆/)
assert.match(readOnly.visibleText(), /内容过长，已截断/)
assert.ok(readOnly.nodes().some(node => node.type === 'p' && node.props.children === '<img src=x onerror="throw 1"> literal memory'))
assert.ok(readOnly.nodes().every(node => !node.props?.dangerouslySetInnerHTML && !['img', 'script'].includes(node.type)))
assert.equal(readOnly.nodes().filter(node => ['select', 'option', 'button'].includes(node.type)).length, 0,
  'all memory controls come from the official primitives')
for (const control of [...readOnly.nodes().filter(node => node.type === 'Button'), sessionTrigger(readOnly)]) {
  assert.ok(['ghost', 'outline', 'primary'].includes(control.props.variant))
  assert.ok(['sm', 'md'].includes(control.props.size))
  assert.doesNotMatch(control.props.className ?? '', /dsh-bh-button|dsh-bh-reset/)
}
assert.ok(readOnly.nodes().some(node => node.type === 'label' && node.props.htmlFor === sessionTrigger(readOnly).props.id))
for (const control of [...readOnly.nodes(), sessionTrigger(readOnly)].filter(node => node.props?.['aria-describedby'])) {
  for (const id of control.props['aria-describedby'].split(' ')) assert.ok(readOnly.nodes().some(node => node.props?.id === id))
}
click(readOnly, '刷新列表')
readOnly.calls.at(-1).respond(listResponse({ truncated: true, sessions: SESSION_IDS.slice(0, 2).map(id => sessionSummary(id)) }))
await flush()
assert.match(readOnly.visibleText(), /最多显示 50 个会话/)
assert.equal(sessionMenu(readOnly).props.selectedId, 'branch/a?b&c', 'list refresh does not choose another session')
assert.equal(sessionMenu(readOnly).props.items.find(item => item.id === 'branch/a?b&c').label, 'branch/a?b&c（未在列表中）')
assert.equal(textContent(sessionTrigger(readOnly)), 'branch/a?b&c（未在列表中）')
assert.equal(sessionTrigger(readOnly).props['aria-label'], '会话：branch/a?b&c（未在列表中）')
click(readOnly, '刷新状态')
readOnly.calls.at(-1).respond({ ok: true, view: memoryView('branch/a?b&c', {
  confirmation: { state: 'unknown', reason: 'confirmation unavailable' },
  visibility: { state: 'unknown', reason: 'surface unavailable' },
  projection: { state: 'unknown', reason: 'projection unavailable' },
  records: [record({ confirmed: 'unknown', visible: 'unknown' })],
}) })
await flush()
for (const label of ['已保存至事件序号', '已保存的提取 / 整理进度', '当前上下文可见',
  '上下文版本', '当前检查点序号', '因长度限制省略的记忆', '省略的受保护记录', '上下文异常引用']) {
  assert.equal(definition(readOnly, label), '未知', `${label} must not infer truth from ledger data`)
}
assert.equal(definition(readOnly, '已写入会话'), '是')
assert.equal(definition(readOnly, '已确认保存'), '未知')
assert.equal(definition(readOnly, '已加入上下文'), '未知')
assert.match(readOnly.visibleText(), /confirmation unavailable/)
assert.match(readOnly.visibleText(), /surface unavailable/)
assert.match(readOnly.visibleText(), /projection unavailable/)
assert.equal(posts(readOnly).length, 0)
readOnly.unmount()

// Real view responses expose a short runtime message and keep bounded worker diagnostics verbatim.
const runtimeErrors = [
  ['memory stream finished with max-tokens', '输出达到上限，批次未保存。请提高输出上限或减小每批输入。'],
  ['memory stream exceeds output budget', '输出达到上限，批次未保存。请提高输出上限或减小每批输入。'],
  ['memory output did not call the declared tool (stage=observer; expected=record_observations; '
    + 'textBlocks=1; textChars=48; reasoningBlocks=0; reasoningChars=0; declaredTools=0; unknownTools=0; unsupportedBlocks=0)',
  '模型未调用记忆工具，请检查模型或网关的工具调用。'],
  ['memory output did not call the declared tool (stage=reflector; expected=record_reflections; '
    + 'textBlocks=0; textChars=0; reasoningBlocks=1; reasoningChars=320; declaredTools=0; unknownTools=0; unsupportedBlocks=0)',
  '模型未调用记忆工具，请检查模型或网关的工具调用。'],
  ['memory output contains an unknown tool (stage=dropper; expected=drop_observations; '
    + 'textBlocks=0; textChars=0; reasoningBlocks=0; reasoningChars=0; declaredTools=0; unknownTools=1; unsupportedBlocks=0)',
  '模型返回不支持的工具或内容。'],
  ['memory output contains an unsupported block (stage=observer; expected=record_observations; '
    + 'textBlocks=0; textChars=0; reasoningBlocks=0; reasoningChars=0; declaredTools=1; unknownTools=0; unsupportedBlocks=1)',
  '模型返回不支持的工具或内容。'],
  ['memory tool arguments are invalid JSON (stage=observer; expected=record_observations; '
    + 'textBlocks=0; textChars=0; reasoningBlocks=0; reasoningChars=0; declaredTools=2; unknownTools=0; unsupportedBlocks=0; call=2)',
  '模型返回不完整或格式不合法，批次未保存。'],
  ['memory tool batch must explicitly declare complete:true', '模型返回不完整或格式不合法，批次未保存。'],
  ['memory observer stage timed out after 60000 ms', '处理超时，请稍后重试。'],
  ['memory checkpoint persist failed', '暂时无法确认保存结果，请重试。'],
  ['memory model local/small context budget exceeded: 4000 input + 2000 output > 4096',
  '模型上下文不足，请减小每批输入上限或改用更大窗口的模型。'],
  ['complete observation batch limit', '单条消息的记忆超出上限，请查看诊断信息。'],
  ['gateway returned invalid JSON with complete:true and an output budget warning', '上次处理失败，请重试或查看诊断信息。'],
]
for (const [error, message] of runtimeErrors) {
  const failedRuntime = await openMemory()
  await select(failedRuntime, 'alpha', memoryView('alpha', { runtime: { error } }))
  const runtimeSection = failedRuntime.get(node => node.type === 'section'
    && node.props['aria-labelledby']?.endsWith('memory-runtime'))
  const rawDiagnostics = failedRuntime.get(node => node.type === 'details'
    && node.props.className === 'dsh-bh-memoryDetails')
  assert.equal(definition(failedRuntime, '最近运行错误', runtimeSection), message, error)
  assert.ok(error.length <= 500, 'worker error fixtures stay bounded')
  assert.equal(definition(failedRuntime, '最近运行错误', rawDiagnostics), error, 'diagnostics preserve the raw error')
  assert.doesNotMatch(textContent(runtimeSection), /stage=|textBlocks=|declaredTools=|call=/,
    'count diagnostics stay out of the short runtime message')
  assert.equal(rawDiagnostics.props.open, undefined, 'raw diagnostics remain collapsed')
  assert.equal(posts(failedRuntime).length, 0)
  failedRuntime.unmount()
}

// Backoff allows immediate manual recovery and needs only one read at the scheduled wake-up.
const delayed = await openMemory()
await select(delayed, 'alpha', memoryView('alpha', { runtime: { retryInMs: 30_000, error: 'memory observer stage timed out' } }))
assert.equal(definition(delayed, '运行状态'), '等待自动重试')
assert.equal(button(delayed, '立即运行').props.disabled, false)
delayed.advance(29_999)
await flush()
assert.equal(delayed.calls.length, 2)
delayed.advance(1)
await flush()
assert.equal(delayed.calls.length, 3)
delayed.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { runtime: { error: null } }) })
await flush()
assert.equal(definition(delayed, '运行状态'), '空闲')
assert.equal(posts(delayed).length, 0)
delayed.unmount()

// The official scrolling menu retains all 50 authorized choices and does not auto-select.
const manySessions = memoryHarness()
const fifty = Array.from({ length: 50 }, (_, index) => sessionSummary(`session-${index + 1}`))
manySessions.calls[0].respond(listResponse({ sessions: fifty, truncated: true }))
await flush()
assert.equal(sessionMenu(manySessions).props.items.length, 51, '50 sessions plus the empty choice')
assert.equal(sessionMenu(manySessions).props.selectedId, '')
assert.equal(manySessions.calls.length, 1)
await select(manySessions, 'session-50')
assert.equal(sessionMenu(manySessions).props.selectedId, 'session-50')
assert.equal(posts(manySessions).length, 0)
manySessions.unmount()

const noSessions = memoryHarness()
noSessions.calls[0].respond(listResponse({ sessions: [] }))
await flush()
assert.match(noSessions.visibleText(), /暂无可查看的会话/)
assert.equal(sessionMenu(noSessions).props.items.length, 1)
await chooseSession(noSessions, '')
assert.equal(noSessions.calls.length, 1)
assert.equal(posts(noSessions).length, 0)
noSessions.unmount()

// Budget-limited pages advance by whole records, with a real offset history.
const pages = await openMemory()
await select(pages, 'alpha')
click(pages, '下一页')
assert.equal(pages.calls.at(-1).url.searchParams.get('offset'), '2')
pages.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { offset: 2, records: [record({ id: 'page-two' })] }) })
await flush()
click(pages, '下一页')
assert.equal(pages.calls.at(-1).url.searchParams.get('offset'), '3')
pages.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { offset: 3, hasMore: false }) })
await flush()
assert.equal(button(pages, '下一页').props.disabled, true)
click(pages, '上一页')
assert.equal(pages.calls.at(-1).url.searchParams.get('offset'), '2')
pages.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { offset: 2, records: [record({ id: 'page-two' })] }) })
await flush()
click(pages, '上一页')
assert.equal(pages.calls.at(-1).url.searchParams.get('offset'), '0')
pages.calls.at(-1).respond({ ok: true, view: memoryView('alpha') })
await flush()
assert.equal(button(pages, '上一页').props.disabled, true)
assert.equal(posts(pages).length, 0)
pages.unmount()

// An abort-ignoring transport must not defeat sequence, session or page checks.
const races = await openMemory({ ignoreAbort: true })
await chooseSession(races, 'alpha')
const oldAlpha = races.calls.at(-1)
await chooseSession(races, 'beta')
const oldBeta = races.calls.at(-1)
await chooseSession(races, 'alpha')
const newAlpha = races.calls.at(-1)
assert.equal(oldAlpha.init.signal.aborted, true)
assert.equal(oldBeta.init.signal.aborted, true)
newAlpha.respond({ ok: true, view: memoryView('alpha', { records: [record({ content: 'fresh alpha' })] }) })
await flush()
oldAlpha.respond({ ok: true, view: memoryView('alpha', { records: [record({ content: 'obsolete alpha' })] }) })
oldBeta.respond({ ok: false, error: 'obsolete beta error' }, 500)
await flush()
assert.match(races.visibleText(), /fresh alpha/)
assert.doesNotMatch(races.visibleText(), /obsolete alpha|obsolete beta error/)
click(races, '刷新状态')
const olderRefresh = races.calls.at(-1)
click(races, '刷新状态')
const newerRefresh = races.calls.at(-1)
assert.equal(olderRefresh.init.signal.aborted, true)
newerRefresh.respond({ ok: true, view: memoryView('alpha', { records: [record({ content: 'newer refresh' })] }) })
await flush()
olderRefresh.respond({ ok: true, view: memoryView('alpha', { records: [record({ content: 'older refresh' })] }) })
await flush()
assert.match(races.visibleText(), /newer refresh/)
assert.doesNotMatch(races.visibleText(), /older refresh/)
click(races, '下一页')
const obsoletePage = races.calls.at(-1)
assert.equal(obsoletePage.url.searchParams.get('offset'), '1')
await flush()
click(races, '上一页')
const currentPage = races.calls.at(-1)
assert.equal(obsoletePage.init.signal.aborted, true)
currentPage.respond({ ok: true, view: memoryView('alpha') })
await flush()
obsoletePage.respond({ ok: true, view: memoryView('alpha', { offset: 1, records: [record({ content: 'obsolete page' })] }) })
await flush()
assert.doesNotMatch(races.visibleText(), /obsolete page/)
races.unmount()

// Actual request timeouts release loading, keep snapshots and require explicit retries.
const failures = memoryHarness()
failures.advance(15_000)
await flush()
assert.match(failures.visibleText(), /请求超过 15 秒/)
click(failures, '重试列表')
failures.calls.at(-1).respond(listResponse())
await flush()
await chooseSession(failures, 'alpha')
const timedRead = failures.calls.at(-1)
failures.advance(15_000)
await flush()
assert.equal(timedRead.init.signal.aborted, true)
assert.match(failures.visibleText(), /记忆读取失败：请求超过 15 秒/)
click(failures, '重试读取')
failures.calls.at(-1).respond({ ok: true, view: memoryView('alpha') })
await flush()
click(failures, '刷新状态')
failures.calls.at(-1).respond({ ok: false, error: 'view offline' }, 503)
await flush()
assert.equal(definition(failures, '最新记忆记录序号'), '1,200')
assert.match(failures.visibleText(), /view offline.*仍显示上次结果/)
const failedCount = failures.calls.length
failures.advance(20_000)
await flush()
assert.equal(failures.calls.length, failedCount, 'a failed read cannot start an automatic retry loop')
click(failures, '刷新列表')
failures.calls.at(-1).respond({ ok: false, error: 'list offline' }, 503)
await flush()
assert.equal(sessionMenu(failures).props.selectedId, 'alpha')
assert.equal(sessionMenu(failures).props.items.length, 4, 'failed list refresh keeps the placeholder and all three existing sessions')
assert.equal(posts(failures).length, 0)
failures.unmount()

// A saved configuration reloads the current session without starting paid work.
const changed = await openMemory()
await select(changed, 'alpha', memoryView('alpha', { enabled: false, session: { canRun: false, runReason: 'disabled' } }))
assert.equal(button(changed, '立即运行').props.disabled, true)
changed.rerender({ settingsKey: 'enabled' })
await flush()
assert.equal(changed.calls.at(-1).url.searchParams.get('session'), 'alpha')
changed.calls.at(-2).respond(listResponse())
changed.calls.at(-1).respond({ ok: true, view: memoryView('alpha') })
await flush()
assert.equal(button(changed, '立即运行').props.disabled, false)
assert.equal(posts(changed).length, 0)
click(changed, '刷新状态')
changed.calls.at(-1).respond({ ok: false, code: 'missing', error: 'live session was not found' }, 404)
await flush()
assert.match(changed.visibleText(), /会话不存在，请刷新列表/)
assert.doesNotMatch(changed.visibleText(), /blackhole-http|记忆服务不可用/)
changed.unmount()

// Poll only busy state, abort it for manual reads, and stop on idle or error.
const polling = await openMemory({ ignoreAbort: true })
await select(polling, 'alpha', memoryView('alpha', { runtime: { running: true, error: null } }))
assert.equal(button(polling, '立即运行').props.disabled, true)
const beforePoll = polling.calls.length
polling.advance(1499)
await flush()
assert.equal(polling.calls.length, beforePoll)
polling.advance(1)
await flush()
assert.equal(polling.calls.length, beforePoll + 1)
const oldPoll = polling.calls.at(-1)
click(polling, '刷新状态')
const manualRead = polling.calls.at(-1)
assert.equal(oldPoll.init.signal.aborted, true)
manualRead.respond({ ok: true, view: memoryView('alpha', { records: [record({ content: 'manual wins' })] }) })
await flush()
oldPoll.respond({ ok: true, view: memoryView('alpha', { runtime: { running: true }, records: [record({ content: 'poll loses' })] }) })
await flush()
assert.match(polling.visibleText(), /manual wins/)
assert.doesNotMatch(polling.visibleText(), /poll loses/)
const idleCount = polling.calls.length
polling.advance(20_000)
await flush()
assert.equal(polling.calls.length, idleCount)
assert.equal(polling.timerCount(), 0)
click(polling, '刷新状态')
polling.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { runtime: { queued: true } }) })
await flush()
assert.equal(definition(polling, '运行状态'), '等待运行')
polling.advance(1500)
await flush()
polling.calls.at(-1).respond({ ok: false, error: 'poll unavailable' }, 503)
await flush()
const errorCount = polling.calls.length
polling.advance(20_000)
await flush()
assert.equal(polling.calls.length, errorCount)
assert.equal(polling.timerCount(), 0)
assert.match(polling.visibleText(), /poll unavailable/)
assert.equal(posts(polling).length, 0)
polling.unmount()

// Run is a separate serialized POST; accepted/merged never means completed.
const runs = await openMemory()
await select(runs, 'alpha')
const submitRun = button(runs, '立即运行').props.onClick
submitRun()
submitRun()
assert.equal(posts(runs).length, 1, 'the lock must work before React rerenders')
assert.deepEqual(posts(runs)[0].body, { session: 'alpha' })
assert.equal(posts(runs)[0].url.pathname, '/settings/blackhole-mode/memory/run')
await flush()
assert.equal(button(runs, '正在提交…').props.disabled, true)
assert.equal(definition(runs, '最新记忆记录序号'), '1,200', 'a write cannot optimistically invent committed memory')
posts(runs)[0].respond({ ok: true, accepted: { session: 'alpha', action: 'run-now', state: 'queued', generation: 5 } }, 202)
await flush()
assert.match(runs.visibleText(), /已加入队列/)
assert.ok(runs.calls.at(-1).url.pathname.endsWith('/memory/view'))
runs.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { runtime: { queued: true, generation: 5 } }) })
await flush()
assert.equal(button(runs, '立即运行').props.disabled, true)
runs.advance(1500)
await flush()
runs.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { runtime: { generation: 5 } }) })
await flush()
assert.equal(definition(runs, '运行状态'), '空闲')
assert.doesNotMatch(runs.visibleText(), /已加入队列/)
click(runs, '立即运行')
posts(runs)[1].respond({ ok: true, accepted: { session: 'alpha', action: 'run-now', state: 'merged', generation: 6 } }, 202)
await flush()
assert.match(runs.visibleText(), /已合并到当前任务/)
runs.calls.at(-1).respond({ ok: true, view: memoryView('alpha') })
await flush()
click(runs, '立即运行')
posts(runs)[2].respond({ ok: false, error: 'run rejected' }, 400)
await flush()
assert.match(runs.visibleText(), /运行请求失败：run rejected/)
assert.equal(definition(runs, '最新记忆记录序号'), '1,200')
const rejectedCount = runs.calls.length
runs.advance(20_000)
await flush()
assert.equal(runs.calls.length, rejectedCount, 'a failed POST must not be retried without an explicit action')
click(runs, '重试运行')
const disposedPost = posts(runs).at(-1)
runs.unmount()
await flush()
assert.equal(disposedPost.init.signal.aborted, true)
assert.equal(runs.updatesAfterUnmount(), 0)
assert.equal(runs.timerCount(), 0)

// A 202 receipt is not proof of either idle or queued after a failed readback.
for (const state of ['queued', 'merged']) {
  const uncertain = await openMemory()
  await select(uncertain, 'alpha')
  click(uncertain, '立即运行')
  posts(uncertain)[0].respond({ ok: true, accepted: { session: 'alpha', action: 'run-now', state, generation: 5 } }, 202)
  await flush()
  assert.equal(definition(uncertain, '运行状态'), '正在确认')
  uncertain.calls.at(-1).respond({ ok: false, error: 'unavailable' }, 503)
  await flush()
  assert.equal(definition(uncertain, '运行状态'), '待确认')
  assert.match(uncertain.visibleText(), /请求已提交，暂时无法确认运行状态/)
  assert.doesNotMatch(uncertain.visibleText(), /已加入队列|已合并到当前任务/)
  assert.equal(button(uncertain, '立即运行').props.disabled, true)
  button(uncertain, '立即运行').props.onClick()
  assert.equal(posts(uncertain).length, 1)
  click(uncertain, '重试读取')
  await flush()
  assert.doesNotMatch(uncertain.visibleText(), /已加入队列|已合并到当前任务/, 'a retry never restores the old acknowledgement')
  uncertain.calls.at(-1).respond({ ok: true, view: memoryView('alpha') })
  await flush()
  assert.equal(definition(uncertain, '运行状态'), '空闲')
  assert.equal(button(uncertain, '立即运行').props.disabled, false)
  assert.equal(posts(uncertain).length, 1)
  uncertain.unmount()
}

// The same ID returning after A→B→A is still a different selection generation.
const runRaces = await openMemory({ ignoreAbort: true })
await select(runRaces, 'alpha')
click(runRaces, '立即运行')
const oldRun = posts(runRaces).at(-1)
await select(runRaces, 'beta')
assert.equal(button(runRaces, '立即运行').props.disabled, true, 'the outstanding write lock is global to this panel')
await select(runRaces, 'alpha')
const beforeAck = runRaces.calls.length
oldRun.respond({ ok: true, accepted: { session: 'alpha', action: 'run-now', state: 'queued', generation: 77 } }, 202)
await flush()
assert.equal(runRaces.calls.length, beforeAck, 'a late acknowledgement must not refresh a new selection')
assert.doesNotMatch(runRaces.visibleText(), /已加入队列|已合并到当前任务/)
assert.equal(button(runRaces, '立即运行').props.disabled, false)
click(runRaces, '立即运行')
const oldFailure = posts(runRaces).at(-1)
await select(runRaces, 'beta')
oldFailure.respond({ ok: false, error: 'old alpha run failure' }, 400)
await flush()
assert.doesNotMatch(runRaces.visibleText(), /old alpha run failure/)
assert.equal(button(runRaces, '立即运行').props.disabled, false)
runRaces.unmount()

const blocked = await openMemory()
await select(blocked, 'alpha', memoryView('alpha', { session: { canRun: false, runReason: 'no-model' } }))
assert.equal(button(blocked, '立即运行').props.disabled, true)
assert.match(blocked.visibleText(), /请先配置记忆提取模型/)
button(blocked, '立即运行').props.onClick()
assert.equal(posts(blocked).length, 0)
click(blocked, '刷新状态')
blocked.calls.at(-1).respond({ ok: true, view: memoryView('alpha', { session: { running: true } }) })
await flush()
assert.equal(button(blocked, '立即运行').props.disabled, true, 'session busy flags also guard the action')
button(blocked, '立即运行').props.onClick()
assert.equal(posts(blocked).length, 0)
blocked.unmount()

// Empty records explain the prerequisite without triggering any model calls.
const empty = await openMemory()
await select(empty, 'alpha', memoryView('alpha', { enabled: false, total: 0, hasMore: false, records: [],
  usage: { successfulBatches: 0, last: [] }, session: { canRun: false, runReason: 'disabled' } }))
assert.match(empty.visibleText(), /启用对话记忆后继续对话/)
assert.match(empty.visibleText(), /暂无成功调用/)
assert.equal(button(empty, '下一页').props.disabled, true)
assert.equal(posts(empty).length, 0)
empty.unmount()

const disposed = await openMemory({ ignoreAbort: true })
await chooseSession(disposed, 'alpha')
const lateRead = disposed.calls.at(-1)
disposed.unmount()
assert.equal(lateRead.init.signal.aborted, true)
lateRead.respond({ ok: true, view: memoryView('alpha', { runtime: { running: true } }) })
await flush()
assert.equal(disposed.updatesAfterUnmount(), 0)
assert.equal(disposed.timerCount(), 0)
const lateWriter = await openMemory({ ignoreAbort: true })
await select(lateWriter, 'alpha')
click(lateWriter, '立即运行')
const latePost = posts(lateWriter).at(-1)
lateWriter.unmount()
assert.equal(latePost.init.signal.aborted, true)
latePost.respond({ ok: true, accepted: { session: 'alpha', action: 'run-now', state: 'queued', generation: 88 } }, 202)
await flush()
assert.equal(lateWriter.updatesAfterUnmount(), 0, 'a late POST acknowledgement cannot update an unmounted panel')
assert.equal(lateWriter.timerCount(), 0)

const busyDisposed = await openMemory()
await select(busyDisposed, 'alpha', memoryView('alpha', { runtime: { running: true } }))
assert.equal(busyDisposed.timerCount(), 1)
const disposedCount = busyDisposed.calls.length
busyDisposed.unmount()
busyDisposed.advance(20_000)
await flush()
assert.equal(busyDisposed.calls.length, disposedCount)
assert.equal(busyDisposed.timerCount(), 0)
assert.equal(busyDisposed.updatesAfterUnmount(), 0)

console.log('client-memory: PASS (real modules/request, official menu/buttons, explicit sessions/50 choices, field truth, budget pagination, A-B-A and read races, timeouts, polling, run locks/receipts, labels/plain text, disposal)')
