/** Browser-safe bounds shared by settings controls, YAML, and HTTP validation. */
export declare const MEMORY_NUMBER_LIMITS: {
    readonly observeAfterTokens: {
        readonly min: 1;
        readonly max: 1000000;
        readonly initial: 8192;
    };
    readonly reflectAfterTokens: {
        readonly min: 1;
        readonly max: 1000000;
        readonly initial: 32768;
    };
    readonly chunkMaxTokens: {
        readonly min: 256;
        readonly max: 131072;
        readonly initial: 16384;
    };
    readonly projectionMaxTokens: {
        readonly min: 128;
        readonly max: 65536;
        readonly initial: 2048;
    };
    readonly poolMaxTokens: {
        readonly min: 256;
        readonly max: 1000000;
        readonly initial: 16384;
    };
    readonly timeoutMs: {
        readonly min: 100;
        readonly max: 120000;
        readonly initial: 30000;
    };
    readonly retryDelayMs: {
        readonly min: 0;
        readonly max: 3600000;
        readonly initial: 30000;
    };
    readonly maxBatchesPerRun: {
        readonly min: 1;
        readonly max: 8;
        readonly initial: 2;
    };
};
export type MemoryNumber = keyof typeof MEMORY_NUMBER_LIMITS;
export declare const MEMORY_MODEL_OUTPUT: {
    readonly min: 1;
    readonly max: 65536;
    readonly initial: 2048;
};
export declare const MEMORY_MAX_FALLBACKS = 4;
export declare const MEMORY_NUMBER_KEYS: MemoryNumber[];
export declare const MEMORY_NUMBER_DEFAULTS: Record<MemoryNumber, number>;
