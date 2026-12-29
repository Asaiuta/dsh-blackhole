/** Settings bridge for the shared official/local compaction selection. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BlackholeModeController, CompactionMode, CompactionSettings, SummaryModelSettings } from './runtime-mode.ts';
import type { ModePreview } from './preview.ts';
import type { MemorySettings } from './om/settings.ts';
import type { MemoryModel } from './om/types.ts';
import type { MemoryRunReceipt, MemorySessionsResponse, MemoryView } from './om/view-types.ts';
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
    settings: CompactionSettings;
    settingsInherited: boolean;
    memory: MemorySettings;
    memoryInherited: boolean;
}
export interface SummaryModelCatalog {
    providers: Array<{
        id: string;
        name: string;
    }>;
    models: Array<{
        provider: string;
        id: string;
        name: string;
    }>;
}
export interface ModeRouteOptions {
    defaults?: () => CompactionSettings;
    memoryDefaults?: () => MemorySettings;
    listModels?: (provider?: string) => Promise<SummaryModelCatalog>;
    validateSummaryModel?: (model: SummaryModelSettings) => Promise<void>;
    validateMemoryModel?: (model: MemoryModel) => Promise<void>;
    onMemoryDashboardError?: (error: unknown) => void;
    memoryDashboard?: {
        sessions(signal: AbortSignal): Promise<MemorySessionsResponse>;
        view(session: string, offset: number, limit: number, signal: AbortSignal): Promise<MemoryView>;
        run(session: string, signal: AbortSignal): Promise<MemoryRunReceipt>;
    };
}
export declare function readModeState(controller: BlackholeModeController, defaults?: CompactionSettings, memoryDefaults?: MemorySettings): ModeState;
export declare function createModeRoutes(controller: BlackholeModeController, preview: () => ModePreview, options?: ModeRouteOptions): ModeRoute[];
export declare function registerModeRoutes(webServer: WebServerService, controller: BlackholeModeController, preview: () => ModePreview, options?: ModeRouteOptions): () => void;
