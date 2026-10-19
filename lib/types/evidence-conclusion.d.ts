import type { EvidenceLedger, EvidenceRef } from './evidence-ledger.ts';
export type EvidenceClaimKind = 'fact' | 'diagnostic' | 'constraint' | 'action' | 'outcome';
export type EvidenceClaimStatus = 'observed' | 'reported' | 'inferred' | 'unknown';
export interface EvidenceClaimInput {
    readonly id: string;
    readonly kind: EvidenceClaimKind;
    readonly status: EvidenceClaimStatus;
    readonly text: string;
    readonly sources: readonly EvidenceRef[];
    readonly asOfSeq?: number;
}
export interface EvidenceClaim extends EvidenceClaimInput {
    readonly sourceTexts: readonly string[];
    readonly sourceSeqs: readonly number[];
}
export interface EvidenceConclusionInput {
    readonly text: string;
    readonly claims: readonly string[];
    readonly status?: 'supported' | 'conditional' | 'unsupported';
}
export interface EvidenceConclusion extends EvidenceConclusionInput {
    readonly status: 'supported' | 'conditional' | 'unsupported';
    readonly claimRecords: readonly EvidenceClaim[];
}
export interface EvidenceAudit {
    readonly claims: readonly EvidenceClaim[];
    readonly conclusion?: EvidenceConclusion;
    readonly errors: readonly string[];
    readonly warnings: readonly string[];
}
export declare function buildEvidenceClaim(ledger: EvidenceLedger, input: EvidenceClaimInput): {
    claim: EvidenceClaim;
    warnings: readonly string[];
};
export declare function buildEvidenceConclusion(ledger: EvidenceLedger, input: EvidenceConclusionInput, claims: readonly EvidenceClaimInput[]): EvidenceConclusion;
export declare function auditEvidenceConclusion(ledger: EvidenceLedger, claims: readonly EvidenceClaimInput[], conclusion?: EvidenceConclusionInput): EvidenceAudit;
export declare function renderEvidenceClaims(audit: EvidenceAudit, maxChars?: number): string;
