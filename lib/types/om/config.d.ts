/** Explicit worker settings; no implicit conversation-model fallback. */
import z from '@deepseek-ai/schemastery';
import type { MemoryConfig, ResolvedMemoryConfig } from './types.ts';
export declare const MemoryConfigSchema: z<any, any, "defined">;
export declare function resolveMemoryConfig(config?: MemoryConfig | null): ResolvedMemoryConfig;
