/** Settings bridge for the shared official/local compaction selection. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BlackholeModeController, CompactionMode } from './runtime-mode.ts';
import type { ModePreview } from './preview.ts';
export interface ModeRoute {
    kind: 'exact';
    path: string;
    handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
}
export interface WebServerService {
    register(route: ModeRoute): () => void;
}
export declare const ROUTE_PREFIX = "/blackhole-mode";
export interface ModeState {
    mode: CompactionMode;
}
export declare function readModeState(controller: BlackholeModeController): ModeState;
export declare function createModeRoutes(controller: BlackholeModeController, preview: () => ModePreview): ModeRoute[];
export declare function registerModeRoutes(webServer: WebServerService, controller: BlackholeModeController, preview: () => ModePreview): () => void;
