/**
 * Print the settings page's demo, exactly as the host would render it.
 *
 * The page's own numbers come from `GET /blackhole-mode/preview`; this script
 * calls the same function with the same defaults so the demo can be inspected
 * (and its compression ratio sanity-checked) without booting a host.
 *
 * Run: node tests/preview-dump.mjs
 */
import {
  DEFAULT_INSTANT_OPTIONS,
  DEFAULT_LEDGER_OPTIONS,
  DEFAULT_NOISE_PATTERNS,
  PREVIEW_SAMPLE,
  compileNoisePatterns,
  renderPreview,
} from '../lib/index.js'

const compiler = {
  ...DEFAULT_INSTANT_OPTIONS,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  toolKeyFields: {},
  hideTools: new Set(),
}

const preview = renderPreview({
  instant: compiler,
  ledger: { ...DEFAULT_LEDGER_OPTIONS },
  capFor: (sourceTokens) => Math.min(65536, Math.max(8192, Math.floor(sourceTokens * 0.1))),
})

const ratio = (tokens) => (tokens / preview.source.tokens).toFixed(1)

console.log(`sample: ${PREVIEW_SAMPLE.length} messages, ${preview.source.tokens} tokens`)
for (const [name, side] of Object.entries(preview.sides)) {
  console.log(`\n=== ${name}: ${side.tokens} tokens / ${side.totalLines} lines / ${ratio(side.tokens)}x ===`)
  console.log(side.text)
}
