/**
 * Fill gaps in the ordinary head preview with bounded, verbatim hit contexts.
 * No raw message reads or expandedText access: cached searches stay cached.
 */
export declare function recallTranscriptSnippets(transcript: string, preview: string, query: string): string[];
