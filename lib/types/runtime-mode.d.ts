import type { MemorySettings } from './om/settings.ts';
export declare const COMPACTION_MODES: readonly ["native", "blackhole", "ledger", "index"];
export type CompactionMode = typeof COMPACTION_MODES[number];
export declare const RUNTIME_MODE_FILE = "compaction-mode.json";
export declare const RUNTIME_SETTINGS_FILE = "compaction-settings.json";
export declare const RUNTIME_MEMORY_SETTINGS_FILE = "memory-settings.json";
export interface SummaryModelSettings {
    readonly provider: string;
    readonly model: string;
    readonly maxTokens: number;
}
export interface CompactionSettings {
    readonly roundInterval: number;
    readonly retainRounds: number;
    /** Null keeps each engine's official summary target and model policies. */
    readonly summaryModel: SummaryModelSettings | null;
}
export declare const DEFAULT_COMPACTION_SETTINGS: CompactionSettings;
/** Validate persisted state and HTTP input through the same strict contract. */
export declare function normalizeCompactionSettings(value: unknown): CompactionSettings;
export interface BlackholeModeController {
    getMode(): CompactionMode;
    setMode(mode: CompactionMode): void;
    /** Null means that each engine still uses its own configured defaults. */
    getSettings(): CompactionSettings | null;
    setSettings(settings: CompactionSettings | null): void;
    getMemorySettings(): MemorySettings | null;
    setMemorySettings(settings: MemorySettings | null): void;
    /** Reports the override immediately; listeners participate in switch rollback. */
    subscribeMemory(listener: (settings: MemorySettings | null) => void): () => void;
    /** Immediately reports the current mode, then reports successful switches. */
    subscribe(listener: (mode: CompactionMode) => void): () => void;
}
export declare function isCompactionMode(value: unknown): value is CompactionMode;
export declare function resolveModeDirectory(stateDir?: string): string;
export declare function getModeController(stateDir?: string): BlackholeModeController;
