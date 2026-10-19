/** Deterministic stateful extraction of user goals, constraints, and revocations. */
export type RequirementStatus = 'active' | 'superseded' | 'revoked';
export type RequirementKind = 'goal' | 'constraint' | 'preference' | 'revocation';
export interface Requirement {
    readonly id: string;
    readonly kind: RequirementKind;
    readonly text: string;
    readonly sourceSeq: number;
    readonly status: RequirementStatus;
    readonly supersededBy?: number;
    readonly evidence: readonly number[];
}
export declare function splitRequirementSentences(text: string): string[];
/** Extract every independently actionable sentence while preserving its wording. */
export declare function parseRequirementText(text: string, sourceSeq?: number): Requirement[];
/** Collect requirements from caller-owned user messages only. */
export declare function collectRequirementStates(nodes: readonly {
    seq?: number;
    message: {
        role?: string;
        source?: {
            kind?: string;
            form?: string;
        };
        content?: readonly {
            type?: string;
            text?: string;
        }[];
    };
}[]): Requirement[];
/** Apply later revocations and replacements to earlier active requirements. */
export declare function foldRequirements(input: readonly Requirement[]): Requirement[];
/** Compatibility projection used by the verbatim ledger and older callers. */
export declare function collectRequirementMessages(nodes: readonly {
    seq?: number;
    message: Parameters<typeof collectRequirementStates>[0][number]['message'];
}[]): string[];
