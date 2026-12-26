export declare const COMPACTION_MODES: readonly ["native", "blackhole", "ledger", "index"];
export type CompactionMode = typeof COMPACTION_MODES[number];
export declare const RUNTIME_MODE_FILE = "compaction-mode.json";
export interface BlackholeModeController {
    getMode(): CompactionMode;
    setMode(mode: CompactionMode): void;
    /** Immediately reports the current mode, then reports successful switches. */
    subscribe(listener: (mode: CompactionMode) => void): () => void;
}
export declare function isCompactionMode(value: unknown): value is CompactionMode;
export declare function resolveModeDirectory(stateDir?: string): string;
export declare function getModeController(stateDir?: string): BlackholeModeController;
