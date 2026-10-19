/** Shared host adapter: registries accept canonical JSON Schema, not author DSL. */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createRecallTool } from './recall.ts'
import type { RecallSession } from './recall.ts'

export interface RecallToolRegistry {
  register: (definition: ToolDefinition) => (() => void) | void
}

/** Compile and validate recall identically on the host and preset planes. */
export function registerRecallTool(
  registry: RecallToolRegistry,
  getSession: (exec: unknown) => RecallSession | undefined,
): (() => void) | void {
  // Avoid expanding the official recursive Infer types over the structural
  // author definition; defineTool performs compilation and validation at runtime.
  return registry.register(defineTool(createRecallTool(getSession) as never))
}
