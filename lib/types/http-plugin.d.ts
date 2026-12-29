/** The settings bridge waits for the owning engine and the host web server. */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "blackhole-http";
export declare const inject: readonly ["webServer", "compaction", "llm"];
/**
 * Publish `/blackhole-mode/{state,mode,preview}` on the host web server.
 *
 * Every preset and conditional recall registry shares the same controller.
 */
export declare function apply(ctx: Context): void;
