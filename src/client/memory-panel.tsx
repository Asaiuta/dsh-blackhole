/** Explicit-session, read-only memory inspection with a separate run-now action. */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  MemoryRunReceipt, MemoryRunResponse, MemorySessionsResponse, MemorySessionSummary,
  MemoryTruth, MemoryView, MemoryViewResponse,
} from '../om/view-types.ts'
import { request, RUN_REASONS } from './api.ts'
import { anchors, formatNumber, renderMemoryDiagnostics } from './memory-diagnostics.tsx'

const PAGE_LIMIT = 10
const POLL_INTERVAL_MS = 1_500
const RELEVANCE = { low: '低', medium: '中', high: '高', critical: '关键' }
const RECEIPTS = {
  queued: '已加入队列。', merged: '已合并到当前任务。', unknown: '请求已提交，暂时无法确认运行状态。',
}
const STATUS = { active: '有效', dropped: '已淘汰', superseded: '已替代' }
const truth = (value: MemoryTruth): string => value === 'unknown' ? '未知' : value ? '是' : '否'
const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

function runtimeMessage(error: string, retryPending: boolean): string {
  if (/^memory stream (finished with max-tokens|exceeds output budget)\b/i.test(error)) {
    return '输出达到上限，批次未保存。请提高输出上限或减小每批输入。'
  }
  if (/^memory output did not call the declared tool\b/i.test(error)) {
    return '模型未调用记忆工具，请检查模型或网关的工具调用。'
  }
  if (/^memory output contains an (unknown tool|unsupported block)\b/i.test(error)) {
    return '模型返回不支持的工具或内容。'
  }
  if (/^memory tool (arguments are invalid JSON|batch must explicitly declare complete:true)\b/i.test(error)) {
    return '模型返回不完整或格式不合法，批次未保存。'
  }
  if (/timed out|timeout/i.test(error)) return retryPending ? '处理超时。' : '处理超时，请稍后重试。'
  if (/checkpoint|persist/i.test(error)) return '暂时无法确认保存结果，请重试。'
  if (/context budget exceeded/i.test(error)) return '模型上下文不足，请减小每批输入上限或改用更大窗口的模型。'
  if (/oversized source constraint|complete (constraint|observation) (batch )?limit/i.test(error)) return '单条消息的记忆超出上限，请查看诊断信息。'
  return '上次处理失败，请重试或查看诊断信息。'
}

export function MemoryPanel({ settingsKey, expanded = true }: { settingsKey?: string; expanded?: boolean } = {}) {
  const [sessions, setSessions] = useState<MemorySessionSummary[]>([])
  const [sessionsTruncated, setSessionsTruncated] = useState(false)
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsError, setSessionsError] = useState<string | null>(null)
  const [session, setSession] = useState('')
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false)
  const [offsets, setOffsets] = useState<number[]>([0])
  const [view, setView] = useState<MemoryView | null>(null)
  const [viewLoading, setViewLoading] = useState(false)
  const [viewError, setViewError] = useState<string | null>(null)
  const [runSession, setRunSession] = useState<string | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<MemoryRunReceipt['state'] | 'unknown' | null>(null)
  const ids = useId()
  const mounted = useRef(false)
  const navigation = useRef({ session: '', offset: 0, generation: 0, offsets: [0] })
  const currentView = useRef<MemoryView | null>(null)
  const sessionsSequence = useRef(0)
  const viewSequence = useRef(0)
  const sessionsController = useRef<AbortController | null>(null)
  const viewController = useRef<AbortController | null>(null)
  const controllers = useRef(new Set<AbortController>())
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const writeLock = useRef(false)

  const loadSessions = useCallback(async () => {
    if (!mounted.current) return
    sessionsController.current?.abort()
    const controller = new AbortController()
    const sequence = ++sessionsSequence.current
    sessionsController.current = controller
    controllers.current.add(controller)
    setSessionsLoading(true)
    setSessionsError(null)
    try {
      const result = await request<MemorySessionsResponse>('memory/sessions', { signal: controller.signal })
      if (!mounted.current || controller.signal.aborted || sequence !== sessionsSequence.current) return
      setSessions(result.sessions)
      setSessionsTruncated(result.truncated)
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted && sequence === sessionsSequence.current) {
        setSessionsError(errorMessage(cause))
      }
    } finally {
      controllers.current.delete(controller)
      if (sessionsController.current === controller) sessionsController.current = null
      if (mounted.current && sequence === sessionsSequence.current) setSessionsLoading(false)
    }
  }, [])

  const loadView = useCallback(async (selected: string, offset: number, mode: 'manual' | 'poll') => {
    if (!mounted.current || selected !== navigation.current.session || offset !== navigation.current.offset) return
    if (mode === 'poll' && viewController.current !== null) return
    if (pollTimer.current !== null) {
      clearTimeout(pollTimer.current)
      pollTimer.current = null
    }
    viewController.current?.abort()
    const controller = new AbortController()
    const sequence = ++viewSequence.current
    const generation = navigation.current.generation
    viewController.current = controller
    controllers.current.add(controller)
    setViewLoading(true)
    setViewError(null)
    const isCurrent = () => mounted.current && !controller.signal.aborted && sequence === viewSequence.current
      && selected === navigation.current.session && offset === navigation.current.offset
      && generation === navigation.current.generation
    try {
      const result = await request<MemoryViewResponse>(
        `memory/view?session=${encodeURIComponent(selected)}&offset=${offset}&limit=${PAGE_LIMIT}`,
        { signal: controller.signal },
      )
      if (!isCurrent()) return
      if (result.view.session.id !== selected || result.view.offset !== offset) {
        throw new Error('返回的记忆与当前会话或页码不符，请刷新状态。')
      }
      currentView.current = result.view
      setView(result.view)
      setReceipt(null)
    } catch (cause) {
      if (isCurrent()) {
        setViewError(errorMessage(cause))
        setReceipt(previous => previous === null ? null : 'unknown')
      }
    } finally {
      controllers.current.delete(controller)
      if (viewController.current === controller) viewController.current = null
      if (mounted.current && sequence === viewSequence.current && generation === navigation.current.generation) {
        setViewLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      sessionsSequence.current++
      viewSequence.current++
      if (pollTimer.current !== null) clearTimeout(pollTimer.current)
      pollTimer.current = null
      for (const controller of controllers.current) controller.abort()
      controllers.current.clear()
      sessionsController.current = null
      viewController.current = null
    }
  }, [])

  useEffect(() => {
    if (!expanded || !view || view.session.id !== session || view.offset !== navigation.current.offset
      || viewLoading || viewError !== null) return
    const active = view.runtime.running || view.runtime.queued || view.session.running || view.session.queued
    if (!active && view.runtime.retryInMs === undefined) return
    const sequence = viewSequence.current
    const generation = navigation.current.generation
    const offset = view.offset
    const timer = setTimeout(() => {
      if (pollTimer.current === timer) pollTimer.current = null
      if (!mounted.current || sequence !== viewSequence.current || generation !== navigation.current.generation
        || session !== navigation.current.session || offset !== navigation.current.offset) return
      void loadView(session, offset, 'poll')
    }, active ? POLL_INTERVAL_MS : Math.max(POLL_INTERVAL_MS, view.runtime.retryInMs ?? 0))
    pollTimer.current = timer
    return () => {
      clearTimeout(timer)
      if (pollTimer.current === timer) pollTimer.current = null
    }
  }, [expanded, view, session, viewLoading, viewError, loadView])

  useEffect(() => {
    if (!expanded) return
    // A reopened panel keeps its selection, never an obsolete receipt or snapshot.
    const selected = navigation.current
    currentView.current = null
    setView(null)
    setReceipt(null)
    setRunError(null)
    void loadSessions()
    if (selected.session) void loadView(selected.session, selected.offset, 'manual')
    return () => {
      navigation.current.generation++
      sessionsController.current?.abort()
      viewController.current?.abort()
      if (pollTimer.current !== null) clearTimeout(pollTimer.current)
      pollTimer.current = null
    }
  }, [expanded, settingsKey, loadSessions, loadView])

  const chooseSession = (selected: string) => {
    if (!mounted.current || selected === navigation.current.session) return
    viewController.current?.abort()
    viewController.current = null
    viewSequence.current++
    if (pollTimer.current !== null) clearTimeout(pollTimer.current)
    pollTimer.current = null
    navigation.current = { session: selected, offset: 0, generation: navigation.current.generation + 1, offsets: [0] }
    currentView.current = null
    setSession(selected)
    setOffsets([0])
    setView(null)
    setViewError(null)
    setRunError(null)
    setReceipt(null)
    setViewLoading(false)
    if (selected) void loadView(selected, 0, 'manual')
  }

  const changePage = (direction: 'previous' | 'next') => {
    const selected = navigation.current.session
    if (!mounted.current || !selected) return
    let history = navigation.current.offsets
    if (direction === 'previous') {
      if (history.length < 2) return
      history = history.slice(0, -1)
    } else {
      const snapshot = currentView.current
      if (!snapshot || snapshot.session.id !== selected || snapshot.offset !== navigation.current.offset
        || !snapshot.hasMore || snapshot.records.length === 0) return
      history = [...history, snapshot.offset + snapshot.records.length]
    }
    const offset = history[history.length - 1]!
    navigation.current = { ...navigation.current, offset, offsets: history }
    setOffsets(history)
    void loadView(selected, offset, 'manual')
  }

  const runNow = async () => {
    const selected = navigation.current.session
    const snapshot = currentView.current
    if (!mounted.current || writeLock.current || viewError !== null || receipt !== null || viewController.current !== null || !snapshot
      || snapshot.session.id !== selected || snapshot.offset !== navigation.current.offset
      || !snapshot.session.canRun || snapshot.session.running || snapshot.session.queued
      || snapshot.runtime.running || snapshot.runtime.queued) return
    writeLock.current = true
    const generation = navigation.current.generation
    const controller = new AbortController()
    controllers.current.add(controller)
    setRunSession(selected)
    setRunError(null)
    setReceipt(null)
    const isCurrent = () => mounted.current && !controller.signal.aborted
      && selected === navigation.current.session && generation === navigation.current.generation
    try {
      const result = await request<MemoryRunResponse>('memory/run', {
        method: 'POST', body: JSON.stringify({ session: selected }), signal: controller.signal,
      })
      if (!isCurrent()) return
      if (result.accepted.session !== selected || result.accepted.action !== 'run-now'
        || (result.accepted.state !== 'queued' && result.accepted.state !== 'merged')) {
        throw new Error('运行回执不匹配，请刷新状态。')
      }
      currentView.current = null
      setReceipt(result.accepted.state)
      // A read started before the acknowledgement can still report the old idle state.
      void loadView(selected, navigation.current.offset, 'manual')
    } catch (cause) {
      if (isCurrent()) setRunError(errorMessage(cause))
    } finally {
      controllers.current.delete(controller)
      writeLock.current = false
      if (mounted.current) setRunSession(null)
    }
  }

  if (!expanded) return null
  const selectedIsListed = sessions.some((candidate) => candidate.id === session)
  const sessionItems = [
    { id: '', label: '选择会话' },
    ...(session && !selectedIsListed ? [{ id: session, label: `${session}（未在列表中）` }] : []),
    ...sessions.map((candidate) => ({ id: candidate.id, label: `${candidate.id} · ${candidate.origin}` })),
  ]
  const sessionLabel = sessionItems.find((item) => item.id === session)?.label ?? '选择会话'
  const displayedView = view?.session.id === session ? view : null
  const pageIsCurrent = displayedView !== null && displayedView.offset === navigation.current.offset
  const canRun = displayedView !== null && pageIsCurrent && displayedView.session.canRun
    && !displayedView.session.running && !displayedView.session.queued
    && !displayedView.runtime.running && !displayedView.runtime.queued && runSession === null && !viewLoading
    && viewError === null && receipt === null
  const runReason = displayedView?.session.runReason

  const busy = displayedView?.runtime.running || displayedView?.session.running
  const queued = displayedView?.runtime.queued || displayedView?.session.queued
  const retryPending = displayedView?.runtime.retryInMs !== undefined
  const status = receipt ? (viewError ? '待确认' : '正在确认') : busy ? '运行中' : queued ? '等待运行'
    : retryPending ? '等待自动重试' : '空闲'

  return (
    <>
      <div className="dsh-bh-field">
        <div className="dsh-bh-fieldHead">
          <label className="dsh-bh-label" htmlFor={`${ids}-memory-session`}>会话</label>
          <Button variant="ghost" size="sm" onClick={() => { void loadSessions() }}>
            {sessionsLoading ? '刷新列表…' : '刷新列表'}
          </Button>
        </div>
        <Menu open={sessionMenuOpen} items={sessionItems} selectedId={session}
          className="dsh-bh-sessionMenu" portal minWidthFromAnchor maxVisibleRows={8} autoFocus
          onClose={() => setSessionMenuOpen(false)}
          onSelect={(id) => {
            setSessionMenuOpen(false)
            chooseSession(id)
          }}
          anchor={(
            <Button id={`${ids}-memory-session`} variant="outline" size="md"
              className="dsh-bh-sessionTrigger" aria-label={`会话：${sessionLabel}`} aria-haspopup="menu"
              aria-expanded={sessionMenuOpen} aria-describedby={`${ids}-memory-session-hint`}
              onClick={() => setSessionMenuOpen(!sessionMenuOpen)}>
              {sessionLabel}
              <IconChevronDownOutlineRegular size={16} />
            </Button>
          )} />
        <p id={`${ids}-memory-session-hint`} className="dsh-bh-hint">
          仅列出可访问的已加载会话。
          {sessionsTruncated ? ' 最多显示 50 个会话。' : ''}
        </p>
      </div>
      {sessionsError !== null ? (
        <div className="dsh-bh-error" role="alert">
          <p className="dsh-bh-msg">会话列表读取失败：{sessionsError}</p>
          <Button variant="outline" size="sm" onClick={() => { void loadSessions() }}>重试列表</Button>
        </div>
      ) : null}
      {!sessionsLoading && sessions.length === 0 && !session && sessionsError === null ? (
        <p className="dsh-bh-hint">暂无可查看的会话。新建会话后刷新列表。</p>
      ) : null}
      {session ? (
        <>
          <div className="dsh-bh-actions dsh-bh-memoryActions">
            <Button variant="ghost" size="sm" onClick={() => {
              void loadView(navigation.current.session, navigation.current.offset, 'manual')
            }}>刷新状态</Button>
            <Button variant="primary" size="sm" disabled={!canRun}
              aria-describedby={`${ids}-memory-run-hint`} onClick={() => { void runNow() }}>
              {runSession === session ? '正在提交…' : '立即运行'}
            </Button>
          </div>
          <p id={`${ids}-memory-run-hint`} className="dsh-bh-hint">
            查看记忆不收费。立即运行可能产生模型费用。
            {runReason ? ` ${RUN_REASONS[runReason]}。` : ''}
            {runSession !== null && runSession !== session ? ' 正在提交其他会话的请求。' : ''}
          </p>
          <div className="dsh-bh-memoryFeedback" role="status" aria-live="polite">
            {viewLoading ? <p className="dsh-bh-hint">正在读取记忆…</p> : null}
            {receipt !== null ? <p className="dsh-bh-hint">{RECEIPTS[receipt]}</p> : null}
          </div>
          {viewError !== null ? (
            <div className="dsh-bh-error" role="alert">
              <p className="dsh-bh-msg">记忆读取失败：{viewError}{displayedView ? '；仍显示上次结果。' : ''}</p>
              <Button variant="outline" size="sm" onClick={() => {
                void loadView(navigation.current.session, navigation.current.offset, 'manual')
              }}>重试读取</Button>
            </div>
          ) : null}
          {runError !== null ? (
            <div className="dsh-bh-error" role="alert">
              <p className="dsh-bh-msg">运行请求失败：{runError}</p>
              <Button variant="outline" size="sm" disabled={!canRun}
                aria-describedby={`${ids}-memory-run-hint`} onClick={() => { void runNow() }}>重试运行</Button>
            </div>
          ) : null}
        </>
      ) : null}
      {displayedView ? (
        <div className="dsh-bh-memorySnapshot" aria-busy={viewLoading}>
          <section className="dsh-bh-memorySection" aria-labelledby={`${ids}-memory-runtime`}>
            <h4 id={`${ids}-memory-runtime`} className="dsh-bh-memorySectionTitle">运行状态</h4>
            <dl className="dsh-bh-memoryFacts">
              <dt>对话记忆</dt><dd>{displayedView.enabled ? '已启用' : '未启用'}</dd>
              <dt>运行状态</dt><dd>{status}{!receipt && busy && queued ? '；另有请求排队' : ''}</dd>
              {displayedView.runtime.error && !receipt && <dt>最近运行错误</dt>}
              {displayedView.runtime.error && !receipt && <dd className="dsh-bh-msg">{runtimeMessage(displayedView.runtime.error, retryPending)}</dd>}
              <dt>待处理消息</dt><dd>{formatNumber(displayedView.tail.sourceCount)} 条 · {formatNumber(displayedView.tail.tokens)} tokens</dd>
            </dl>
          </section>
          <section className="dsh-bh-memorySection" aria-labelledby={`${ids}-memory-records`}>
            <div className="dsh-bh-cardHead">
              <h4 id={`${ids}-memory-records`} className="dsh-bh-memorySectionTitle">记忆记录</h4>
              <span className="dsh-bh-hint">{displayedView.records.length > 0 ? `记录 ${displayedView.offset + 1}–${displayedView.offset + displayedView.records.length} / ${displayedView.total}` : `共 ${displayedView.total} 条`}</span>
            </div>
            {displayedView.records.length === 0 ? (
              <p className="dsh-bh-hint">{displayedView.total === 0
                ? (displayedView.enabled ? '还没有记忆。继续对话后会自动提取。' : '启用对话记忆后继续对话，即可在这里查看。')
                : '本页暂无记录。刷新状态或返回上一页。'}</p>
            ) : (
              <ol className="dsh-bh-memoryRecords">
                {displayedView.records.map((record, index) => (
                  <li key={`${record.kind}:${record.id}:${displayedView.offset + index}`} className="dsh-bh-memoryRecord">
                    <p className="dsh-bh-memoryContent">{record.content}</p>
                    {record.contentTruncated ? <p className="dsh-bh-hint">内容过长，已截断。</p> : null}
                    <div className="dsh-bh-memoryRecordHead">
                      <strong>{record.kind === 'observation' ? '提取记录' : '整理记录'}</strong>
                      <span className="dsh-bh-dim">{STATUS[record.status]}{record.protected ? ' · 受保护' : ''}</span>
                      <span className="dsh-bh-dim">{record.confirmed === true ? '已保存' : '保存未确认'}</span>
                      <span className="dsh-bh-dim">{record.visible === 'unknown' ? '上下文状态未知' : record.visible ? '已加入上下文' : '未加入上下文'}</span>
                    </div>
                    <details className="dsh-bh-memoryAnchors">
                      <summary>来源与详情</summary>
                      <dl className="dsh-bh-memoryFacts dsh-bh-memoryRecordFacts">
                        <dt>已写入会话</dt><dd>{truth(record.committed)}</dd>
                        <dt>记忆 ID</dt><dd><span className="dsh-bh-mono">{record.id}</span></dd>
                        <dt>重要程度</dt><dd>{RELEVANCE[record.relevance]}</dd>
                        <dt>已确认保存</dt><dd>{truth(record.confirmed)}</dd>
                        <dt>已加入上下文</dt><dd>{truth(record.visible)}</dd>
                        <dt>来源序号</dt><dd>{anchors(record.sourceSeqs)}</dd>
                        {record.supportIDs.length > 0 && <dt>相关记忆 ID</dt>}
                        {record.supportIDs.length > 0 && <dd>{anchors(record.supportIDs)}</dd>}
                      </dl>
                      {record.anchorsTruncated ? <p className="dsh-bh-hint">仅显示部分来源和相关记忆。</p> : null}
                    </details>
                  </li>
                ))}
              </ol>
            )}
            <nav className="dsh-bh-actions dsh-bh-memoryPagination" aria-label="记忆记录分页">
              <Button variant="ghost" size="sm" disabled={offsets.length < 2} onClick={() => changePage('previous')}>上一页</Button>
              <span className="dsh-bh-hint">第 {offsets.length} 页{!pageIsCurrent ? '（仍显示上次结果）' : ''}</span>
              <Button variant="ghost" size="sm" disabled={receipt !== null || !pageIsCurrent || !displayedView.hasMore || displayedView.records.length === 0}
                onClick={() => changePage('next')}>下一页</Button>
            </nav>
            {displayedView.hasMore && displayedView.records.length < displayedView.limit ? (
              <p className="dsh-bh-hint">内容较多，余下记录见下一页。</p>
            ) : null}
          </section>
          {renderMemoryDiagnostics(displayedView, ids)}
        </div>
      ) : null}
    </>
  )
}
