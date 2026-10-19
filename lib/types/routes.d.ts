/**
 * Host-side HTTP routes bridging the settings page to the live engine.
 *
 * The checkpoint format is **runtime state**, not plugin config: it must be
 * switchable without restarting the engine, and a per-session override has to
 * be addressable by session id. DSH publishes no client→host RPC for plugin
 * state, but `webServer.register()` is the documented bridge every shipped
 * bundle uses (`dsh-market`'s whole UI is `fetch(api('/dsh-market/...'))`), so
 * this module is the smallest honest thing: five JSON endpoints over the same
 * `BlackholeModeController` seam `/blackhole-mode` already drives.
 *
 * Deliberate limits:
 *
 * - The page can switch the **global** format, the fallback chain, and the
 *   remote gate — the three settings that are not session-scoped. A
 *   per-session override is *set* from the command (`/blackhole-mode format
 *   ledger session`), because only a turn knows which session it is in; the
 *   page can list those overrides and clear them.
 * - Every handler is pure with respect to the request/response objects, so the
 *   whole surface is unit-testable without a host (see `tests/routes.mjs`).
 * - No shell, no filesystem, no network: state in, state out.
 *
 * @module dsh-blackhole/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CheckpointFormat, CompactionFallbackMode } from './config.ts';
import type { BlackholeModeController } from './mode-command.ts';
import type { ModePreview } from './preview.ts';
/** Structural shape of the host's `webServer` service. */
export interface WebServerService {
    register(route: {
        kind: 'exact' | 'prefix';
        path: string;
        handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
    }): () => void;
}
/** Path prefix owned by this plugin. */
export declare const ROUTE_PREFIX = "/blackhole-mode";
/** What the page renders. Everything here is read from the live controller. */
export interface ModeState {
    format: CheckpointFormat;
    formatDefault: CheckpointFormat;
    fallbackMode: CompactionFallbackMode;
    fallbackModeDefault: CompactionFallbackMode;
    remoteEnabled: boolean;
    remoteEnabledDefault: boolean;
    /** Sessions carrying an explicit format override. */
    sessionFormats: Record<string, CheckpointFormat>;
    endpoints: string;
}
/** Read the live state through the controller seam. */
export declare function readModeState(controller: BlackholeModeController): ModeState;
/** A route as the host's `webServer` expects it. */
export interface ModeRoute {
    kind: 'exact';
    path: string;
    handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
}
/**
 * Build the five handlers. Returned as plain data so a test can drive them
 * with fake request/response objects.
 */
export declare function createModeRoutes(controller: BlackholeModeController, 
/** Renders both compression modes over the built-in sample. */
preview: () => ModePreview): ModeRoute[];
/**
 * Register every route on the host's web server. Returns one disposer.
 *
 * A host without `webServer` (headless / SDK profiles) never reaches this
 * function: the plugin unit that calls it declares `webServer` in `inject`, so
 * cordis simply does not apply it.
 */
export declare function registerModeRoutes(webServer: WebServerService, controller: BlackholeModeController, preview: () => ModePreview): () => void;
