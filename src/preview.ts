/**
 * The settings page's "result demo": one fixed sample conversation, rendered by
 * **the real renderers**, so the page can show what each compression mode
 * actually produces instead of describing it.
 *
 * Why the sample lives in the host half rather than in the browser bundle:
 *
 * 1. The two panes must come from `compileInstantRegion` + `compileBlackholeSummary`
 *    and `renderLedger` — the same functions that run on a real compaction. A
 *    hand-written sample in the bundle would be a mock, and mocks drift: the page
 *    would keep advertising a format the engine no longer emits.
 * 2. The numbers next to each pane (`2,140 → 612`) are measured on the sample
 *    with the engine's own tokenizer (`countTokens`), not estimated.
 *
 * The sample is a ten-minute incident triage: tool output dominates, because
 * that is what makes a checkpoint worth writing — the ledger and the compiler
 * both exist to throw away log noise and keep the few facts that matter. A
 * sample made of chat text would compress to roughly nothing and the demo would
 * show the checkpoint *growing* (its framing headers alone are ~70 tokens).
 *
 * @module dsh-blackhole/preview
 */

import { countTokens, estimateMessagesTokens } from './instant.ts'
import type { CompilerNode, InstantCompileOptions, RawMessage } from './instant.ts'
import { compileInstantRegion, joinInstantEntries } from './instant.ts'
import { compileBlackholeSummary } from './blackhole-summary.ts'
import type { BlackholeMessage } from './blackhole-summary.ts'
import { renderLedger } from './ledger.ts'
import type { ResolvedLedgerOptions } from './ledger.ts'
import { autoIndexOptions, renderIndexCheckpoint } from './index-format.ts'
import type { IndexFormatOptions } from './index-format.ts'

const call = (name: string, args: Record<string, unknown>): { type: 'tool-call'; name: string; arguments: string } => ({
  type: 'tool-call',
  name,
  arguments: JSON.stringify(args),
})

/** Files named in the sample; a neutral project, not this repository. */
const SAMPLE_ROOT = 'D:\\work\\api'

const MODULES = [
  'src/app.ts', 'src/config.ts', 'src/db/pool.ts', 'src/http/server.ts', 'src/http/router.ts',
  'src/http/middleware/auth.ts', 'src/http/middleware/logger.ts', 'src/http/middleware/timeout.ts',
  'src/http/routes/health.ts', 'src/http/routes/orders.ts', 'src/http/routes/users.ts',
  'src/jobs/warmup.ts', 'src/jobs/cleanup.ts', 'src/lib/clock.ts', 'src/lib/errors.ts',
  'src/lib/metrics.ts', 'src/lib/retry.ts', 'src/lib/warmup-plan.ts', 'src/lib/logger.ts',
  'src/store/orders.ts', 'src/store/users.ts', 'src/store/schema.ts', 'src/types/api.ts',
  'src/types/domain.ts', 'src/types/env.ts',
]

const LOG_HANDLERS = ['orders.create', 'orders.list', 'users.list', 'health.check', 'checkout.submit']

const LOG_LINES = Array.from({ length: 26 }, (_, index) => {
  const handler = LOG_HANDLERS[index % LOG_HANDLERS.length]
  const status = index % 6 === 5 ? '502' : '200'
  const elapsed = index % 6 === 5 ? 30_002 + index : 8 + index * 3
  const minute = String(41 + Math.floor(index / 9)).padStart(2, '0')
  const second = String((index * 7) % 60).padStart(2, '0')
  return `2026-10-17T02:${minute}:${second}Z api-gateway[812] handler="${handler}" status=${status} elapsed=${elapsed}ms pool=idle`
})

const TEST_CASES = [
  'routes/orders > creates an order with a warmup plan',
  'routes/orders > rejects a missing handler',
  'routes/orders > times out after warmup budget',
  'routes/users > lists users with pagination cursor',
  'routes/users > returns 404 for a deleted user',
  'routes/health > reports pool saturation',
  'jobs/warmup > skips routes without a plan',
  'jobs/warmup > records plan duration',
  'lib/retry > gives up after three attempts',
  'lib/warmup-plan > clamps a negative budget',
  'lib/warmup-plan > keeps an explicit zero budget',
]

/**
 * A realistic region: a request, a decision, a failing build with noise around
 * the failure, a file read, a green test run, a grep, two writes, a disk error
 * and a wrap-up.
 *
 * Every element exists to make one difference visible: the build log carries
 * thirty innocuous `[emit]` lines around one `Error:`, the test log carries
 * eleven passing cases around none, and the decision sentence exists only so the
 * compiled side can keep it (as `(seq 13)` on its own line) and the ledger can
 * drop it entirely.
 */
export const PREVIEW_SAMPLE: readonly CompilerNode[] = [
  {
    seq: 12,
    message: {
      role: 'user',
      content: [{ type: 'text', text: `生产环境偶发 502，怀疑 ${SAMPLE_ROOT}\\src\\http\\server.ts 的预热逻辑。先看构建和日志，再决定要不要回滚上一版。` }],
    } as RawMessage,
  },
  {
    seq: 13,
    message: {
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: '先跑一次构建，确认是不是类型错误导致发布产物缺文件。关于回滚：上一版也带着同样的预热改动，所以回滚解决不了根因，我倾向先修 http/server.ts 里的超时分支，把回滚留作最后手段——它的代价是丢掉这一版三个已经验证过的修复。',
        },
        call('bash', { command: 'pnpm -w run build --filter api' }),
      ],
    } as RawMessage,
  },
  {
    seq: 14,
    message: {
      role: 'tool',
      content: [{
        type: 'text',
        text: [
          '> api@1.8.2 build D:\\work\\api',
          '> tsc -p tsconfig.build.json',
          '',
          ...MODULES.map((file) => `[emit] ${file}`),
          '',
          "src/http/server.ts:214:18 - error TS2741: Property 'warmup' is missing in type",
          "  '{ path: string; method: HttpMethod; handler: Handler; }' but required in type",
          "  'RouteOptions'.",
          '',
          'src/http/server.ts:218:9 - note: declared here',
          '',
          'Found 1 error in src/http/server.ts:214',
          'ELIFECYCLE Command failed with exit code 1.',
        ].join('\n'),
      }],
    } as RawMessage,
  },
  {
    seq: 15,
    message: {
      role: 'assistant',
      content: [call('bash', { command: 'kubectl logs deploy/api --since=10m | tail -40' })],
    } as RawMessage,
  },
  {
    seq: 16,
    message: {
      role: 'tool',
      content: [{ type: 'text', text: LOG_LINES.join('\n') }],
    } as RawMessage,
  },
  {
    seq: 17,
    message: {
      role: 'assistant',
      content: [call('read', { path: `${SAMPLE_ROOT}\\src\\http\\server.ts`, offset: 190, limit: 60 })],
    } as RawMessage,
  },
  {
    seq: 18,
    message: {
      role: 'tool',
      content: [{
        type: 'text',
        text: [
          'export interface RouteOptions {',
          '  path: string',
          '  method: HttpMethod',
          '  warmup: WarmupPlan',
          '  handler: Handler',
          '}',
          '',
          'const DEFAULT_BUDGET_MS = 2_500',
          '',
          'export function defaultPlan(): WarmupPlan {',
          '  return { budgetMs: DEFAULT_BUDGET_MS, concurrency: 4, retry: 1 }',
          '}',
          '',
          'export function route(options: RouteOptions): RouteEntry {',
          '  const plan = options.warmup ?? defaultPlan()',
          '  if (plan.budgetMs <= 0) throw new RangeError(\'budgetMs must be positive\')',
          '  return { options, plan, key: `${options.method} ${options.path}` }',
          '}',
          '',
          'export function mount(router: Router, options: Omit<RouteOptions, \'warmup\'>): RouteEntry {',
          '  // Pre-warm runs before the listener opens, so a cold pool cannot 502.',
          '  const entry = route({ ...options, warmup: defaultPlan() })',
          '  router.add(entry)',
          '  return entry',
          '}',
          '',
          'export function reserve(router: Router, options: RouteOptions): RouteEntry {',
          '  const entry = route(options)',
          '  router.add(entry)',
          '  return entry',
          '}',
        ].join('\n'),
      }],
    } as RawMessage,
  },
  {
    seq: 19,
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: '报错点是 214 行：`mount()` 省略了 `warmup` 又把它塞回 `route()`，类型对不上。改成显式传 `defaultPlan()`，并补一条负值断言。' },
        call('write', { path: `${SAMPLE_ROOT}\\src\\http\\server.ts` }),
      ],
    } as RawMessage,
  },
  {
    seq: 20,
    message: {
      role: 'tool',
      content: [{
        type: 'text',
        text: [
          '> api@1.8.2 test D:\\work\\api',
          '> vitest run --reporter=verbose',
          '',
          ...TEST_CASES.map((name, index) => ` ✓ ${name} ${120 + index * 7}ms`),
          '',
          ' Test Files  3 passed (3)',
          '      Tests  11 passed (11)',
          '   Duration  1.82s',
        ].join('\n'),
      }],
    } as RawMessage,
  },
  {
    seq: 21,
    message: {
      role: 'assistant',
      content: [call('bash', { command: 'rg -n "warmup|budgetMs" src/http src/jobs' })],
    } as RawMessage,
  },
  {
    seq: 22,
    message: {
      role: 'tool',
      content: [{
        type: 'text',
        text: [
          'src/http/server.ts:14:import { defaultPlan } from \'../lib/warmup-plan.ts\'',
          'src/http/server.ts:196:  warmup: WarmupPlan',
          'src/http/server.ts:214:  const plan = options.warmup ?? defaultPlan()',
          'src/http/server.ts:222:  const entry = route({ ...options, warmup: defaultPlan() })',
          'src/http/router.ts:88:  if (entry.plan.budgetMs <= 0) throw new RangeError(...)',
          'src/jobs/warmup.ts:31:  const budget = plan.budgetMs ?? DEFAULT_BUDGET_MS',
          'src/jobs/warmup.ts:47:  await Promise.all(batch.map((r) => warm(r, budget)))',
          'src/lib/warmup-plan.ts:9:export const DEFAULT_BUDGET_MS = 2_500',
          'src/lib/warmup-plan.ts:18:  if (budgetMs <= 0) throw new RangeError(\'budgetMs must be positive\')',
        ].join('\n'),
      }],
    } as RawMessage,
  },
  {
    seq: 23,
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: '路由表已经对齐，只剩 `routes.ts` 里那三处旧调用还在用两参数形式。' },
        call('write', { path: `${SAMPLE_ROOT}\\src\\http\\routes.ts` }),
      ],
    } as RawMessage,
  },
  {
    seq: 24,
    message: {
      role: 'tool',
      content: [{ type: 'text', text: 'Error: ENOSPC no space left on device, write' }],
    } as RawMessage,
  },
  {
    seq: 25,
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: '三类改动都落地了，但磁盘写满，`dump/` 目录先清再重跑；回滚不做。' }],
    } as RawMessage,
  },
]

/** One rendered side of the demo. */
export interface PreviewSide {
  /** Token count of the rendered checkpoint, by the engine's own tokenizer. */
  tokens: number
  /** The rendered checkpoint, verbatim — the page scrolls it, never trims it. */
  text: string
  /** Line count, so the page can size the pane before the text arrives. */
  totalLines: number
}

/** All three formats plus the source size they compress. */
export interface ModePreview {
  source: { tokens: number; messages: number }
  sides: { blackhole: PreviewSide; ledger: PreviewSide; index: PreviewSide }
}

/** Knobs the engine supplies so the demo matches the live configuration. */
export interface ModePreviewOptions {
  /** Compiler options in effect (the same object `instantSummarize` uses). */
  instant: InstantCompileOptions
  /** Ledger budgets in effect. */
  ledger: ResolvedLedgerOptions
  index?: Partial<IndexFormatOptions>
  /** Compiled-side checkpoint cap, computed from the sample's own size. */
  capFor: (sourceTokens: number) => number
}

const toSide = (text: string): PreviewSide => ({
  tokens: countTokens(text),
  text,
  totalLines: text.split('\n').filter((line) => line.trim().length > 0).length,
})

/**
 * Render all formats over {@link PREVIEW_SAMPLE} with the live configuration.
 *
 * Pure: no session, no storage, no network. Same input always gives the same
 * output, which is what lets the page fetch it once per view.
 */
export function renderPreview(options: ModePreviewOptions): ModePreview {
  const messages = PREVIEW_SAMPLE.map((node) => node.message)
  const seqs = PREVIEW_SAMPLE.map((node) => node.seq)
  const sourceTokens = estimateMessagesTokens(messages)
  const cap = options.capFor(sourceTokens)

  const compiled = compileInstantRegion([...PREVIEW_SAMPLE], options.instant, cap)
  const compiledText = compileBlackholeSummary({
    messages: messages as BlackholeMessage[],
    seqs,
    previousSummary: '',
    briefTranscript: joinInstantEntries(compiled.entries),
    maxTokens: cap,
  })

  const ledgerText = renderLedger([...PREVIEW_SAMPLE], { ...options.ledger, maxTokens: cap }).text
  const pending: string[] = []
  const indexNodes = PREVIEW_SAMPLE.map(({ seq, message }) => {
    const content = message.content?.map((block, index) => {
      if (block.type !== 'tool-call') return block
      const id = `preview-${seq}-${index}`
      pending.push(id)
      return { ...block, id }
    })
    return { seq, message: { ...message, content,
      ...(message.role === 'tool' ? { toolCallId: pending.shift() } : {}),
    } }
  })
  const indexText = renderIndexCheckpoint(indexNodes, {
    ...options.index, ...autoIndexOptions(indexNodes, undefined, options.index), maxTokens: cap,
  }).text

  return {
    source: { tokens: sourceTokens, messages: messages.length },
    sides: {
      blackhole: toSide(compiledText),
      ledger: toSide(ledgerText),
      index: toSide(indexText),
    },
  }
}
