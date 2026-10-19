import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

/** Independent audit of the legacy fixture projection, against archived raw JSONL bytes. */
export function verifyPiProjection(raw, nodes, { sourceFile, sourceFileSha256 }) {
  const decoded = raw.toString('utf8')
  assert.ok(Buffer.from(decoded, 'utf8').equals(raw), 'raw source must be valid UTF-8 without replacement')
  assert.equal(createHash('sha256').update(raw).digest('hex'), sourceFileSha256, 'raw source fingerprint')
  const mapping = []
  const seenIds = new Set()
  let lastEventId
  let projectedIndex = 0; let generatedCall = 0; let serializedArguments = 0
  for (const [lineIndex, line] of decoded.split('\n').entries()) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    assert.ok(typeof event.id === 'string' && event.id.length > 0 && !seenIds.has(event.id), 'Pi event IDs must be present and unique')
    if (event.type === 'session') {
      assert.equal(seenIds.size, 0, 'session header must precede one connected event chain')
    } else {
      if (lastEventId === undefined) assert.ok(event.parentId === null || event.parentId === undefined, 'first event must be a root')
      else {
        assert.ok(typeof event.parentId === 'string', 'multiple roots or disconnected Pi events require explicit lineage selection')
        assert.ok(seenIds.has(event.parentId), 'Pi parent must exist before its child')
        assert.equal(event.parentId, lastEventId, 'branched or disconnected Pi logs require an explicit lineage projection')
      }
      lastEventId = event.id
    }
    seenIds.add(event.id)
    const original = event.message
    if (event.type !== 'message' || !original || !['user', 'assistant', 'toolResult'].includes(original.role)) continue
    if (original.role === 'assistant' && (!Array.isArray(original.content) || original.content.length === 0)) continue
    const fields = []
    const blocks = []
    const add = (block, rawIndex, rawKey, projectedPath, transform = 'identity') => {
      blocks.push(block)
      if (rawKey) fields.push({ projected: ['content', ...projectedPath], raw: ['message', 'content', rawIndex, rawKey], transform })
    }
    let expected
    if (original.role === 'user') {
      for (const [index, block] of [...original.content].entries()) {
        if (block.type === 'text') add({ type: 'text', text: block.text }, index, 'text', [blocks.length, 'text'])
        else if (block.type === 'image') add({ type: 'image', mediaType: block.mimeType }, index, null, [])
      }
      if (!blocks.length) blocks.push({ type: 'text', text: '' })
      expected = { id: `u${projectedIndex}`, role: 'user', source: { kind: 'user' }, content: blocks }
    } else if (original.role === 'assistant') {
      for (const [index, block] of original.content.entries()) {
        if (block.type === 'text') add({ type: 'text', text: block.text }, index, 'text', [blocks.length, 'text'])
        else if (block.type === 'thinking') add({ type: 'reasoning', text: block.thinking }, index, 'thinking', [blocks.length, 'text'])
        else if (block.type === 'toolCall') {
          generatedCall++
          const isString = typeof block.arguments === 'string'
          if (!isString) serializedArguments++
          add({ type: 'tool-call', id: block.id ?? `call_${generatedCall}`, name: block.name,
            arguments: isString ? block.arguments : JSON.stringify(block.arguments ?? {}) }, index, 'arguments',
          [blocks.length, 'arguments'], isString ? 'identity' : 'json-stringify-object-or-default')
        }
      }
      if (!blocks.length) continue
      expected = { id: `a${projectedIndex}`, role: 'assistant', source: { kind: 'model', provider: 'openai', model: 'real-session' }, content: blocks }
    } else {
      for (const [index, block] of (original.content ?? []).entries()) {
        if (block.type === 'text') add({ type: 'text', text: block.text }, index, 'text', [0, 'content', blocks.length, 'text'])
      }
      expected = { id: `r${projectedIndex}`, role: 'user', source: { kind: 'tool', callId: original.toolCallId },
        content: [{ type: 'tool-result', toolCallId: original.toolCallId, isError: original.isError === true, content: blocks }] }
    }
    const node = nodes[projectedIndex]
    assert.ok(node, 'missing projected source event')
    assert.equal(node.seq, projectedIndex + 1, 'Pi addresses are projected indices, not host seqs')
    assert.deepEqual(node.message, expected, `raw/projection fields differ at source line ${lineIndex + 1}`)
    assert.equal(node.origin.sourceLine, lineIndex + 1)
    assert.equal(node.origin.sourceFile, sourceFile)
    assert.equal(node.origin.sourceFileSha256, sourceFileSha256)
    assert.equal(node.origin.eventId, typeof event.id === 'string' ? event.id : undefined)
    assert.equal(node.origin.parentId, typeof event.parentId === 'string' ? event.parentId : undefined)
    mapping.push({ seq: node.seq, sourceLine: lineIndex + 1, ...(event.id ? { eventId: event.id } : {}),
      ...(typeof original.timestamp === 'number' || typeof original.timestamp === 'string' ? { originalTimestamp: original.timestamp } : {}), fields })
    projectedIndex++
  }
  assert.equal(projectedIndex, nodes.length, 'unmapped projected event')
  return { events: projectedIndex, serializedArguments, mapping }
}
