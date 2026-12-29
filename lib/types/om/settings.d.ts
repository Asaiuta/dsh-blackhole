import type { MemoryConfig, MemoryModel, ResolvedMemoryConfig } from './types.ts';
export interface MemorySettings {
    readonly enabled: boolean;
    readonly model: MemoryModel | null;
    readonly observerModel: MemoryModel | null;
    readonly reflectorModel: MemoryModel | null;
    readonly dropperModel: MemoryModel | null;
    readonly fallbackModels: readonly MemoryModel[];
    readonly observeAfterTokens: number;
    readonly reflectAfterTokens: number;
    readonly chunkMaxTokens: number;
    readonly projectionMaxTokens: number;
    readonly poolMaxTokens: number;
    readonly timeoutMs: number;
    readonly retryDelayMs: number;
    readonly maxBatchesPerRun: number;
    readonly subagents: boolean;
}
/** Full HTTP/persistence contract, sharing bounds and candidate rules with YAML. */
export declare function normalizeMemorySettings(value: unknown): MemorySettings;
export declare const DEFAULT_MEMORY_SETTINGS: MemorySettings;
/** Convert a canonical immutable snapshot into the worker's immutable config. */
export declare function resolveMemorySettings(settings: MemorySettings): ResolvedMemoryConfig;
/** Each preset retains its original YAML until a host override is saved. */
export declare function memorySettingsFromConfig(config: MemoryConfig | null | undefined): MemorySettings;
