/** Durable facts shared by local checkpoint formats. Parsing never invents a source address. */
import { foldRequirements, parseRequirementText } from './requirements.ts'
import type { Requirement, RequirementKind } from './requirements.ts'

export interface CheckpointRow {
  seq: number
  tool: string
  callSeq?: number
  arg: string
  flagged: boolean
}

export interface CheckpointFact {
  kind: 'P' | 'F' | 'C' | 'K'
  seq: number
  text: string
}

export interface CheckpointState {
  rows: CheckpointRow[]
  diagnostics: { seq: number; line: string }[]
  facts: CheckpointFact[]
  requirements: Requirement[]
  omissions: string[]
}

const absolutePath = (value: string): boolean => /^(?:[A-Za-z]:[\\/]|\/|\\\\)/u.test(value)
const FILE_TOOLS = new Set(['read', 'write', 'edit', 'create', 'multiedit', 'multi_edit', 'apply_patch', 'ls', 'glob', 'read_file', 'write_file', 'edit_file', 'str_replace', 'list_directory'])

/** Root compression only applies to path arguments, never shell commands. */
export const isCheckpointPath = (value: string): boolean =>
  value.length > 0 && !/["'`;|&<>\n]/u.test(value)
  && (absolutePath(value) || !/\s/u.test(value) && /[\\/]/u.test(value))

/** Unknown tool labels stay literal: a slash alone does not make a command a file argument. */
export const isCheckpointPathArgument = (tool: string, value: string): boolean =>
  FILE_TOOLS.has(tool.toLowerCase()) && isCheckpointPath(value)

const restoreRoot = (arg: string, tool: string, root: string | undefined, explicit: boolean): string => {
  if (arg.startsWith('"')) {
    try { const literal: unknown = JSON.parse(arg); if (typeof literal === 'string') return literal } catch { /* Legacy literal label. */ }
  }
  if (explicit) {
    if (!root || !FILE_TOOLS.has(tool.toLowerCase()) || !arg.startsWith('R:')) return arg
    let suffix = arg.slice(2)
    if (suffix.startsWith('"')) {
      try { const literal: unknown = JSON.parse(suffix); if (typeof literal === 'string') suffix = literal } catch { /* Literal suffix. */ }
    }
    return root + suffix
  }
  if (!root || !arg || absolutePath(arg)) return arg
  if (!FILE_TOOLS.has(tool.toLowerCase())) return arg
  if (/["'`;|&<>]/u.test(arg)) return arg
  return root + arg
}

const validSeq = (value: string): boolean => Number.isSafeInteger(Number(value)) && Number(value) > 0

export function parseCheckpointState(text = ''): CheckpointState {
  const state: CheckpointState = { rows: [], diagnostics: [], facts: [], requirements: [], omissions: [] }
  const lines = text.split('\n')
  // A root belongs to its index segment only. Never bind an earlier row to a
  // later declaration or apply a preceding segment's root to an unrooted row.
  let root: string | undefined
  let explicit = false
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (line === '---' || line.startsWith('## ')) {
      root = undefined
      explicit = false
      continue
    }
    if (raw.startsWith('R: ') || raw.startsWith('R ')) {
      explicit = raw.startsWith('R: ')
      const prefix = raw.slice(explicit ? 3 : 2)
      root = /[\\/]$/u.test(prefix) && isCheckpointPath(prefix) ? prefix : undefined
      continue
    }
    const row = /^#(\d+) (\S+?)(?:@(\d+))?(?: (.*?))?( !)?$/u.exec(line)
    if (row && validSeq(row[1]) && (row[3] === undefined || validSeq(row[3]))) {
      state.rows.push({ seq: Number(row[1]), tool: row[2], callSeq: row[3] ? Number(row[3]) : undefined,
        arg: restoreRoot(row[4] ?? '', row[2], root, explicit), flagged: row[5] !== undefined })
      continue
    }
    const diagnostic = /^F #(\d+) (.+)$/u.exec(line)
    if (diagnostic) {
      if (validSeq(diagnostic[1])) state.diagnostics.push({ seq: Number(diagnostic[1]), line: diagnostic[2] })
      continue
    }
    const fact = /^([PFC])(?:#(\d+))? (.+)$/u.exec(line) ?? /^(K)(\d+) (.+)$/u.exec(line)
    if (fact && (fact[2] === undefined || validSeq(fact[2]))) {
      state.facts.push({ kind: fact[1] as CheckpointFact['kind'], seq: fact[2] === undefined ? -1 : Number(fact[2]), text: fact[3] })
      continue
    }
    const requirement = /^U(?: \(seq (\d+)\))?(?: \[(goal|constraint|preference|revocation)\])? (.+)$/u.exec(line)
    if (requirement && (requirement[1] === undefined || validSeq(requirement[1]))) {
      const seq = requirement[1] === undefined ? index - lines.length : Number(requirement[1])
      if (requirement[2]) {
        const kind = requirement[2] as RequirementKind
        state.requirements.push({ id: `${kind}:${seq}:${requirement[3]}`, kind, text: requirement[3],
          sourceSeq: seq, status: 'active', evidence: seq >= 0 ? [seq] : [] })
      } else state.requirements.push(...parseRequirementText(requirement[3], seq))
      continue
    }
    if (line.startsWith('#omitted:')) state.omissions.push(line)
  }
  return state
}

export function mergeCheckpointRequirements(previous: readonly Requirement[], fresh: readonly Requirement[]): Requirement[] {
  const items = new Map<string, Requirement>()
  for (const item of [...previous, ...fresh]) items.set(`${item.sourceSeq}:${item.kind}:${item.text}`, item)
  return foldRequirements([...items.values()])
    .filter((item) => item.kind === 'revocation' || item.status === 'active')
}

/** Count/character limits apply to optional goals; an active rule is kept whole. */
export function selectCheckpointRequirements(items: readonly Requirement[], goalCount: number, goalChars: number): Requirement[] {
  const goals = goalCount <= 0 ? [] : items.filter((item) => item.kind === 'goal').slice(-goalCount)
  const goalIds = new Set(goals.map((item) => item.id))
  return items.filter((item) => item.kind !== 'goal' || goalIds.has(item.id)).map((item) =>
    item.kind === 'goal' && item.text.length > goalChars
      ? { ...item, text: `${item.text.slice(0, goalChars)}…` }
      : item,
  )
}

export const renderCheckpointRequirement = (item: Requirement): string =>
  `U${item.sourceSeq >= 0 ? ` (seq ${item.sourceSeq})` : ''} [${item.kind}] ${item.text}`
