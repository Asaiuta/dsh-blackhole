/** Official-by-default compaction with opt-in local compilers and conditional recall. */
export { RoutingCompactionEngine, resolveRegionSeqs } from './hybrid.ts'
export { RoutingCompactionEngine as default } from './hybrid.ts'
// Config surface (both schemas + the shared endpoint resolver).
export {
  HybridCompactionConfigSchema,
  responsesEndpointUrl,
  resolveEndpoints,
} from './config.ts'
export type {
  CompactionFallbackMode,
  CompilerCompactionConfig,
  HybridCompactionConfig,
  ResponsesEndpointConfig,
  ResolvedResponsesEndpoint,
} from './config.ts'
// State store.
export { RemoteCompactionStateStore } from './remote-state.ts'
export type { RemoteCompactionStateEntry, ResponsesCompactionReplay } from './remote-state.ts'
// Shared seam contracts.
export type { SummarizationInput, SummaryResult } from './engine-shared.ts'
export { selectRoundCompactionRange } from './round-compaction.ts'
export type { RoundCompactionOptions, RoundCompactionRange } from './round-compaction.ts'
export type { SummaryModelOverride } from './native-summary.ts'
export { MemoryConfigSchema, resolveMemoryConfig } from './om/config.ts'
export { DEFAULT_MEMORY_SETTINGS, normalizeMemorySettings, memorySettingsFromConfig, resolveMemorySettings } from './om/settings.ts'
export type { MemorySettings } from './om/settings.ts'
export { MemoryCheckpoint } from './om/checkpoint.ts'
export type {
  MemoryTruth, MemoryRunRejection, MemorySessionSummary, MemoryRecordSummary, MemoryView,
  MemoryRunReceipt, MemorySessionsResponse, MemoryViewResponse, MemoryRunResponse, MemoryErrorResponse,
} from './om/view-types.ts'
export { collectMemorySources, canSupersedeProtected, memorySourcesForRegion } from './om/sources.ts'
export { OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS, memoryId, isMemoryId, isProtectedObservation, foldMemoryLedger, MemoryLedgerFold } from './om/ledger.ts'
export { renderMemoryProjection, stripMemoryProjection } from './om/projection.ts'
export { runMemoryWorker, memoryWorkerSessionId, MemoryScopeOverflowError } from './om/workers.ts'
export { recallMemory, relatedMemory } from './om/recall.ts'
export type { MemoryWorkerInput, MemoryWorkerResult } from './om/workers.ts'
export type {
  MemoryRelevance, MemoryStage, MemoryEvent, MemorySource, MemoryObservation,
  MemoryReflection, MemoryWorkerUsage, ObservationBatch, ReflectionBatch, DropBatch,
  MemoryLedger, MemoryProjection, MemoryModel, MemoryModelConfig, MemoryConfig, ResolvedMemoryConfig, MemoryConstraintEvidence,
} from './om/types.ts'
// The deterministic local compiler (exported for tests and replay tooling).
export {
  compileInstantRegion,
  compileNoisePatterns,
  countTokens,
  collapseSkillText,
  compressBash,
  DEFAULT_ARG_TOOLS,
  DEFAULT_INSTANT_OPTIONS,
  DEFAULT_NOISE_PATTERNS,
  DEFAULT_TOOL_KEY_FIELDS,
  estimateEntryTokens,
  estimateMessagesTokens,
  firstLineOf,
  joinInstantEntries,
  parseToolArguments,
  PATH_KEYS,
  pickToolKeyArg,
  projectToolResultText,
  sanitize,
  stripNoiseXml,
  stripSelfTalkPrefix,
  tokenize,
  truncateTextTokens,
  truncateTokens,
} from './instant.ts'
export type {
  CompilerNode,
  InstantCompileOptions,
  InstantCompiledRegion,
  InstantEntry,
  InstantEntryKind,
  InstantStats,
  RawBlock,
  RawMessage,
  RawSource,
} from './instant.ts'
export { selectBudget, BudgetSelectionError } from './budget.ts'
export type { BudgetCandidate, BudgetCandidateKind, BudgetPlan, BudgetSelectionOptions } from './budget.ts'
export { collectRequirementStates, foldRequirements, parseRequirementText, splitRequirementSentences } from './requirements.ts'
export type { Requirement, RequirementKind, RequirementStatus } from './requirements.ts'
// Verbatim atom ledger: the deterministic `format: ledger` checkpoint body.
export {
  collectAtoms,
  collectRequirements,
  collectTimeline,
  selectTimelineNewestFirst,
  DEFAULT_LEDGER_OPTIONS,
  isRealPath,
  parseLedger,
  renderLedger,
} from './ledger.ts'
export type {
  LedgerOptions,
  LedgerResult,
  LedgerStats,
  LedgerTimelineEntry,
  ResolvedLedgerOptions,
} from './ledger.ts'
// Address index: the deterministic `format: index` checkpoint body.
export {
  collectIndexRequirements,
  DEFAULT_INDEX_OPTIONS,
  INDEX_HARD_FAIL,
  autoIndexOptions,
  renderIndexCheckpoint,
} from './index-format.ts'
export type {
  IndexFormatOptions,
  IndexFormatResult,
  IndexFormatStats,
  ResolvedIndexOptions,
} from './index-format.ts'
// Structured pi-blackhole/VCC summary compiler and its DSH-neutral seam.
export {
  BLACKHOLE_RECALL_NOTE,
  compileBlackholeSummary,
  filterBlackholeNoise,
  normalizeBlackholeMessages,
  previousCheckpointSummary,
} from './blackhole-summary.ts'
export type {
  BlackholeBlock,
  BlackholeMessage,
  BlackholeSummaryInput,
  NormalizedBlackholeBlock,
} from './blackhole-summary.ts'
// Runtime-independent recall/search core and dsh-tools-compatible registry seam.
export {
  adaptRecallSession,
  createRecallTool,
  indexRecallSession,
  isOmMemoryId,
  OM_RECALL_TODO,
  rankRecallEntries,
  recallSession,
} from './recall.ts'
export { registerRecallTool } from './recall-tool.ts'
export type { RecallToolRegistry } from './recall-tool.ts'
export type {
  RecallDrillDown,
  RecallEntry,
  RecallEvent,
  RecallFileMatch,
  RecallFileOperation,
  RecallMode,
  RecallQuery,
  RecallResult,
  RecallScope,
  RecallSession,
  RecallToolDefinition,
} from './recall.ts'
export {
  extractRecallFileOperations,
  findRecallFileMatches,
  parseRecallDrillDown,
  recallFileSearchText,
  renderRecallFileDrillDown,
} from './recall-files.ts'
export {
  createRecallCommand,
  parseRecallCommandInput,
  RECALL_COMMAND_NAME,
  registerRecallCommand,
} from './recall-command.ts'
export type {
  RecallCommandDefinition,
  RecallCommandInvocation,
  RecallCommandRegistry,
  RecallCommandResult,
} from './recall-command.ts'
export {
  COMPACTION_MODES,
  DEFAULT_COMPACTION_SETTINGS,
  RUNTIME_MODE_FILE,
  RUNTIME_SETTINGS_FILE,
  RUNTIME_MEMORY_SETTINGS_FILE,
  getModeController,
  isCompactionMode,
  normalizeCompactionSettings,
  resolveModeDirectory,
} from './runtime-mode.ts'
export type { BlackholeModeController, CompactionMode, CompactionSettings, SummaryModelSettings } from './runtime-mode.ts'
// Settings-page bridge: JSON routes over the same modeController seam.
export {
  createModeRoutes,
  readModeState,
  registerModeRoutes,
  ROUTE_PREFIX,
} from './routes.ts'
export type {
  ModeRoute,
  ModeRouteOptions,
  ModeState,
  SummaryModelCatalog,
  WebServerService,
} from './routes.ts'
// Settings-page result demo (pure renderers over a built-in sample).
export { PREVIEW_SAMPLE, renderPreview } from './preview.ts'
export type { ModePreview, ModePreviewOptions, PreviewSide } from './preview.ts'
export { parseCheckpointState } from './checkpoint-state.ts'
export type { CheckpointState, CheckpointFact, CheckpointRow } from './checkpoint-state.ts'
// Compatible session event-log access (runtime Session vs. test fakes).
export {
  deriveSessionMessage,
  readSessionEvents,
} from './session-access.ts'
export type {
  SessionEventLike,
  SessionEventSource,
} from './session-access.ts'
// Protocol layer, re-exported for downstream consumers (replay tooling, tests).
export {
  buildCompactionRequestBody,
  buildRemoteCompactionDetails,
  buildReplacementHistory,
  callResponsesCompactionV2,
  dshMessageToResponseItems,
  dshMessagesToResponseItems,
  mapCompactionUsage,
  parseCompactionV2Events,
  parseRemoteCompactionDetails,
  parseSseData,
  reconstructRemoteCompactionHistory,
  remoteCompactionModelKey,
  toolSchemasToResponseTools,
} from './responses-v2.ts'
export type {
  RemoteCompactionV2Result,
  RemoteCompactionDetails,
  ResponseContentItem,
} from './responses-v2.ts'
