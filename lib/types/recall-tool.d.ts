import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { RecallSession } from './recall.ts';
export interface RecallToolRegistry {
    register: (definition: ToolDefinition) => (() => void) | void;
}
/** Compile and validate recall identically on the host and preset planes. */
export declare function registerRecallTool(registry: RecallToolRegistry, getSession: (exec: unknown) => RecallSession | undefined): (() => void) | void;
