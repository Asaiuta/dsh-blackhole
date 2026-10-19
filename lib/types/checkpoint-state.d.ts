import type { Requirement } from './requirements.ts';
export interface CheckpointRow {
    seq: number;
    tool: string;
    callSeq?: number;
    arg: string;
    flagged: boolean;
}
export interface CheckpointFact {
    kind: 'P' | 'F' | 'C' | 'K';
    seq: number;
    text: string;
}
export interface CheckpointState {
    rows: CheckpointRow[];
    diagnostics: {
        seq: number;
        line: string;
    }[];
    facts: CheckpointFact[];
    requirements: Requirement[];
    omissions: string[];
}
/** Root compression only applies to path arguments, never shell commands. */
export declare const isCheckpointPath: (value: string) => boolean;
/** Unknown tool labels stay literal: a slash alone does not make a command a file argument. */
export declare const isCheckpointPathArgument: (tool: string, value: string) => boolean;
export declare function parseCheckpointState(text?: string): CheckpointState;
export declare function mergeCheckpointRequirements(previous: readonly Requirement[], fresh: readonly Requirement[]): Requirement[];
/** Count/character limits apply to optional goals; an active rule is kept whole. */
export declare function selectCheckpointRequirements(items: readonly Requirement[], goalCount: number, goalChars: number): Requirement[];
export declare const renderCheckpointRequirement: (item: Requirement) => string;
