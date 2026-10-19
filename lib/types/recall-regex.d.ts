/** Bounded, conservative regular-expression support for recall queries. */
/** Extract natural-language terms for the BM25-like fallback. */
export declare function recallQueryTerms(query: string): string[];
/**
 * Only explicitly delimited /pattern/flags queries are regexes. Model names,
 * paths and ordinary prose contain punctuation too; guessing from a dot or
 * backslash silently turns a multi-term search into a single regex pattern.
 * Unsafe/invalid patterns fall back to ordinary token queries.
 */
export declare function recallRegexFromQuery(query: string): RegExp | undefined;
