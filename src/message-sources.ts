export interface MessageSourceLike {
  readonly kind?: string
  readonly form?: string
}

const TRANSIENT_CONTEXT_SOURCES = new Set([
  'agent-instructions',
  'runtime-context',
  'skill-catalog',
  'time-context',
])

const HARNESS_CONTEXT_SOURCES = new Set([
  'agent-message',
  'goal',
  'subagent-settled',
  'tool-jobs',
  'working-directory',
])

export function isTransientContextSource(source: MessageSourceLike | undefined): boolean {
  return TRANSIENT_CONTEXT_SOURCES.has(source?.kind ?? '')
}

export function isHarnessContextSource(source: MessageSourceLike | undefined): boolean {
  return HARNESS_CONTEXT_SOURCES.has(source?.kind ?? '')
}
