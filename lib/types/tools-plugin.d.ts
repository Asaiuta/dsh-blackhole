/** Recall is registered only while the shared controller selects a local compiler. */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "blackhole-tools";
export declare const inject: readonly ["tools", "compaction"];
/**
 * Register the `recall` tool on the host tool registry. The definition comes
 * from `createRecallTool()` in the dependency-free compiler module; the
 * official `defineTool()` wrapper compiles the author-DSL parameters into
 * enforced JSON Schema and wires argument validation plus the UI rendering.
 */
export declare function apply(ctx: Context): void;
