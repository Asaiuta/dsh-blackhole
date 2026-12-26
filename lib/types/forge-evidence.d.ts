import type { SessionEventLike } from './session-access.ts';
import type { BlackholeMessage } from './blackhole-summary.ts';
export interface ForgeReceipt {
    seq: number;
    evidence: Record<string, unknown>;
}
export declare function readForgeReceipt(event: SessionEventLike): ForgeReceipt | undefined;
export declare const stripForgeEvidence: (text: string) => string;
export declare const forgeReceiptLine: (receipt: ForgeReceipt) => string;
/** Resolve carried references back to real events, including when switching local formats. */
export declare function prepareForgeEvidence(events: readonly SessionEventLike[], messages: readonly BlackholeMessage[], cap: number): {
    text: string;
    tokens: number;
};
