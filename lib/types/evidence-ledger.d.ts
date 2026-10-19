export interface EvidenceIdentity {
    readonly sessionId: string;
    readonly lineageId: string;
    readonly addressSpace: 'dsh-durable' | 'pi-projection' | 'synthetic-test';
}
export interface EvidenceOrigin {
    readonly kind?: string;
    readonly sourceFile?: string;
    readonly sourceFileSha256?: string;
    readonly sourceLine?: number;
    readonly eventId?: string;
    readonly parentId?: string;
}
export interface EvidenceNode {
    readonly seq: number;
    readonly id?: string;
    readonly message: Record<string, unknown>;
    readonly origin?: EvidenceOrigin;
}
export interface EvidenceRef extends EvidenceIdentity {
    readonly snapshotSha256: string;
    readonly eventSha256: string;
    readonly seq: number;
    readonly field: readonly (string | number)[];
    readonly encoding: 'text' | 'canonical-json';
    readonly start: number;
    readonly end: number;
    readonly textSha256: string;
    readonly origin?: EvidenceOrigin;
}
export interface EvidenceLink {
    readonly callSeq: number;
    readonly callBlock: number;
    readonly resultSeq: number;
    readonly resultBlock: number | null;
    readonly callId: string;
    readonly tool?: string;
}
export interface EvidenceLedger {
    readonly identity: EvidenceIdentity;
    readonly snapshotSha256: string;
    readonly events: readonly EvidenceNode[];
    readonly links: readonly EvidenceLink[];
    readonly cite: (seq: number, field: readonly (string | number)[], start?: number, end?: number) => EvidenceRef;
    readonly resolve: (ref: EvidenceRef) => string;
    readonly read: (ref: EvidenceRef, offset?: number, limit?: number) => EvidencePage;
    readonly payloads: (seq: number) => readonly EvidenceRef[];
    readonly related: (seq: number) => {
        readonly links: readonly EvidenceLink[];
        readonly payloads: readonly EvidenceRef[];
    };
}
export interface EvidencePage {
    readonly source: EvidenceRef;
    readonly text: string;
    readonly offsetBytes: number;
    readonly bytes: number;
    readonly totalBytes: number;
    readonly nextOffsetBytes: number | null;
    readonly eof: boolean;
    readonly payloadSha256: string;
}
/** Stable JSON used for fingerprints and references. It is deliberately not a security authenticator. */
export declare const canonicalJson: (value: unknown) => string;
export declare function createEvidenceLedger(inputIdentity: EvidenceIdentity, input: readonly EvidenceNode[]): EvidenceLedger;
