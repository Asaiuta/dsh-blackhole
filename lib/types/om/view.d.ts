/** Deterministic bounded dashboard rendering over one real Session snapshot. */
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session';
import { type MemoryLedgerFold } from './ledger.ts';
import type { MemorySessionSummary, MemoryView } from './view-types.ts';
interface ViewOptions {
    session: MemorySessionSummary;
    enabled: boolean;
    history: MemoryLedgerFold;
    liveUsage: MemoryView['usage']['live'];
    offset: number;
    limit: number;
    confirmedLogSeq?: number;
    confirmationReason: string | null;
    runtime: MemoryView['runtime'];
}
export declare function buildMemoryView(session: Session, events: readonly SessionEvent[], options: ViewOptions): MemoryView;
export {};
