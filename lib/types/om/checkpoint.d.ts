import type { Context } from '@deepseek-ai/cordis';
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session';
export declare function waitForMemory<T>(work: Promise<T>, signal: AbortSignal): Promise<T>;
export declare class MemoryCheckpoint {
    private readonly context;
    private readonly timeoutMs;
    private availableSlots;
    private readonly waiting;
    constructor(context: Context, timeoutMs: number);
    private provider;
    available(session: Session): boolean;
    identity(session: Session): symbol | undefined;
    private acquire;
    private release;
    /** A dashboard read and a flush + verify each occupy one slot until close. */
    readback(session: Session, expected: readonly SessionEvent[], signal: AbortSignal, current: () => boolean): Promise<boolean>;
    verify(session: Session, seq: number, signal: AbortSignal, current: () => boolean): Promise<boolean>;
    private check;
}
