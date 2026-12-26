/** Forge requests are edit programs, not snapshots of the resulting file. */
export declare const isForgeFileTool: (name: string) => boolean;
export declare function forgeFileRequests(name: string, args: Record<string, unknown>): Array<{
    path: string;
    tool: string;
    content: string;
}>;
/** Hide bodies only when the corresponding file drill-down actually exists. */
export declare function forgeRecallArguments(name: string, args: Record<string, unknown>): string;
