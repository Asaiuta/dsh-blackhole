export const PROTOCOL = Object.freeze({
  id: 'index-candidates-2026-10-18.v1',
  purpose: 'research-only; exposed development corpus; no behavioral acceptance or production promotion',
  candidates: ['C0', 'C1', 'C5-C0', 'C5-C1'],
  stateBudget: 768,
  checkpointFloor: 8192,
  checkpointScale: 0.1,
  checkpointCeiling: 65536,
  payloadPageBytes: 4096,
  networkCalls: 0,
  stopRules: ['source or baseline fingerprint mismatch', 'unresolved emitted source reference',
    'payload reconstruction differs from source bytes', 'required record exceeds budget'],
  behavioralMetricsPending: ['task completion', 'constraint violations', 'repeated failed actions',
    'claim-to-evidence correctness', 'total input tokens including recall and retransmission'],
})

export const SESSIONS = Object.freeze([
  ['typescript', '--D--AI-云服务器--', '2026-08-14T16-16-11-598Z'],
  ['rust', '--D--AI-audio-engine-core--', '2026-07-26T10-41-20-258Z'],
  ['cargo-test', '--D--AI-AudioPlayer--', '2026-08-12T07-20-01-690Z'],
  ['refactor', '--D--AI-new-api--', '2026-07-16T14-01-08-555Z'],
  ['install', '--D--AI-云服务器--', '2026-07-27T10-03-29-901Z'],
])
