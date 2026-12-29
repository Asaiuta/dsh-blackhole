/** Technical details are secondary to the actual memory records. */
import type { MemoryView } from '../om/view-types.ts'

const STAGES = { observer: '提取', reflector: '整理', dropper: '清理' }
export const formatNumber = (value: number | null): string => value === null ? '未知' : value === -1 ? '暂无' : value.toLocaleString('en-US')
export const anchors = (values: readonly (string | number)[]): string => values.length === 0 ? '无' : values.join(', ')

export function renderMemoryDiagnostics(view: MemoryView, ids: string) {
  const confirmed = view.confirmation.state === 'known'
  const visible = view.visibility.state === 'known'
  const projectionKnown = view.projection.state === 'known'
  const { usage } = view
  const live = usage.live
  return (
    <details className="dsh-bh-memoryDetails">
      <summary>诊断信息</summary>
      <section className="dsh-bh-memorySection" aria-labelledby={`${ids}-memory-watermarks`}>
        <h4 id={`${ids}-memory-watermarks`} className="dsh-bh-memorySectionTitle">记忆状态</h4>
        <dl className="dsh-bh-memoryFacts">
          {view.runtime.error && <dt>最近运行错误</dt>}
          {view.runtime.error && <dd className="dsh-bh-msg">{view.runtime.error}</dd>}
          <dt>会话版本</dt><dd>{formatNumber(view.runtime.generation)}</dd>
          <dt>待确认保存的记录序号</dt><dd>{view.runtime.pendingRecordSeq === null ? '无' : formatNumber(view.runtime.pendingRecordSeq)}</dd>
          <dt>读取时 / 当前事件数</dt><dd>{formatNumber(view.snapshotSeq)} / {formatNumber(view.session.seq)}</dd>
          <dt>最新记忆记录序号</dt><dd>{formatNumber(view.watermarks.committedLogSeq)}</dd>
          <dt>已提取至消息序号</dt><dd>{formatNumber(view.watermarks.observedThroughSeq)}</dd>
          <dt>已整理至消息序号</dt><dd>{formatNumber(view.watermarks.reflectedThroughSeq)}</dd>
          <dt>已保存至事件序号</dt><dd>{confirmed ? formatNumber(view.confirmation.logSeq) : '未知'}</dd>
          <dt>已保存的提取 / 整理进度</dt><dd>{confirmed ? `${formatNumber(view.confirmation.observedThroughSeq)} / ${formatNumber(view.confirmation.reflectedThroughSeq)}` : '未知'}</dd>
          <dt>当前上下文可见</dt><dd>{visible ? `${formatNumber(view.visibility.visibleRecords)} 条记录` : '未知'}</dd>
          <dt>上下文版本</dt><dd>{visible ? formatNumber(view.visibility.surfaceGeneration) : '未知'}</dd>
          <dt>当前检查点序号</dt><dd>{visible ? anchors(view.visibility.checkpointSeqs) : '未知'}</dd>
        </dl>
        <p className="dsh-bh-hint">记录进入上下文后，无法确认模型是否已读取。</p>
        {view.confirmation.reason ? <p className="dsh-bh-hint">存储确认：{view.confirmation.reason}</p> : null}
        {view.visibility.reason ? <p className="dsh-bh-hint">上下文状态：{view.visibility.reason}</p> : null}
      </section>
      <section className="dsh-bh-memorySection" aria-labelledby={`${ids}-memory-counts`}>
        <h4 id={`${ids}-memory-counts`} className="dsh-bh-memorySectionTitle">记录统计</h4>
        <dl className="dsh-bh-memoryFacts">
          <dt>提取记录 / 生效中</dt><dd>{formatNumber(view.counts.observations)} / {formatNumber(view.counts.activeObservations)}</dd>
          <dt>整理记录 / 生效中</dt><dd>{formatNumber(view.counts.reflections)} / {formatNumber(view.counts.activeReflections)}</dd>
          <dt>已淘汰 / 已替代</dt><dd>{formatNumber(view.counts.dropped)} / {formatNumber(view.counts.superseded)}</dd>
          <dt>受保护记录</dt><dd>{formatNumber(view.counts.protected)}</dd>
          <dt>无效记录 / ID 冲突</dt><dd>{formatNumber(view.counts.invalidRecords)} / {formatNumber(view.counts.collisions)}</dd>
          <dt>因长度限制省略的记忆</dt><dd>{projectionKnown ? formatNumber(view.projection.omittedRecords) : '未知'}</dd>
          <dt>省略的受保护记录</dt><dd>{projectionKnown ? formatNumber(view.projection.omittedProtectedRecords) : '未知'}</dd>
          <dt>上下文异常引用</dt><dd>{projectionKnown ? formatNumber(view.projection.driftRecords) : '未知'}</dd>
        </dl>
        {view.projection.reason ? <p className="dsh-bh-hint">上下文预算：{view.projection.reason}</p> : null}
      </section>
      <section className="dsh-bh-memorySection" aria-labelledby={`${ids}-memory-usage`}>
        <h4 id={`${ids}-memory-usage`} className="dsh-bh-memorySectionTitle">成功调用</h4>
        <dl className="dsh-bh-memoryFacts">
          <dt>已落账调用</dt><dd>{formatNumber(usage.successfulBatches)}</dd>
          <dt>累计输入 / 输出</dt><dd>{formatNumber(usage.inputTokens)} / {formatNumber(usage.outputTokens)} tokens</dd>
          <dt>累计缓存读取 / 写入</dt><dd>{formatNumber(usage.cacheReadTokens ?? null)} / {formatNumber(usage.cacheWriteTokens ?? null)} tokens</dd>
        </dl>
        <p className="dsh-bh-hint">输入不含缓存读写。各项只累计模型已报告的用量。</p>
        {live && live.calls > 0 ? (
          <div>
            <dl className="dsh-bh-memoryFacts">
              <dt>本次会话加载后的用量报告</dt><dd>{formatNumber(live.calls)} 次</dd>
              <dt>运行输入 / 输出</dt><dd>{formatNumber(live.inputTokens)} / {formatNumber(live.outputTokens)} tokens</dd>
              <dt>运行缓存读取 / 写入</dt><dd>{formatNumber(live.cacheReadTokens ?? null)} / {formatNumber(live.cacheWriteTokens ?? null)} tokens</dd>
            </dl>
            <p className="dsh-bh-hint">运行统计包括已落账调用、失败尝试和空清理结果，与累计值有重叠，请勿相加。</p>
          </div>
        ) : null}
        {usage.last.length > 0 ? (
          <ul className="dsh-bh-list dsh-bh-memoryUsage">
            {usage.last.map((call) => (
              <li key={call.stage}>
                <strong>{STAGES[call.stage]}</strong>
                <span>{call.provider} / {call.model}</span>
                <span className="dsh-bh-hint">输入 {formatNumber(call.inputTokens)} · 输出 {formatNumber(call.outputTokens)} tokens · 记录序号 {formatNumber(call.logSeq)}</span>
                <span className="dsh-bh-hint">缓存读取 {formatNumber(call.cacheReadTokens ?? null)} · 写入 {formatNumber(call.cacheWriteTokens ?? null)} tokens</span>
              </li>
            ))}
          </ul>
        ) : <p className="dsh-bh-hint">暂无成功调用。</p>}
      </section>
    </details>
  )
}
