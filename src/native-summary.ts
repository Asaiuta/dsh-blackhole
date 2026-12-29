/** Explicit runtime summary routing over the installed official summarizer. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import { estimateContent, ROLE_OVERHEAD } from '@deepseek-ai/dsh-token-meter/estimate'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import { answeredRouteProjectionDefinition } from '@deepseek-ai/dsh-compaction-basic/src/answered-route.ts'
import type { AnsweredRoute } from '@deepseek-ai/dsh-compaction-basic/src/answered-route.ts'
import { resolveTargetPolicy } from '@deepseek-ai/dsh-compaction-basic/src/config.ts'
import { summarizeWithLlm } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'
import type { SummaryRoute } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'
import type { SummarizationInput, SummaryResult } from './engine-shared.ts'

/** A non-empty runtime choice overrides every static summary model policy. */
export interface SummaryModelOverride {
  readonly provider: string
  readonly model: string
  readonly maxTokens: number
}

/** The official directive is private; reserve headroom without copying its text. */
export const SUMMARY_INSTRUCTION_TOKEN_RESERVE = 1024
export const SUMMARY_MODEL_LOOKUP_TIMEOUT_MS = 10_000

function completeRoute(route: { provider?: string; model?: string } | null | undefined): SummaryRoute | undefined {
  if (!route?.provider || !route.model) return undefined
  return { provider: route.provider, model: route.model }
}

/** Cancellation releases this wait even when registration is still becoming ready. */
function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return operation
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => {
      signal.removeEventListener('abort', aborted)
      reject(signal.reason)
    }
    signal.addEventListener('abort', aborted, { once: true })
    operation.then(value => {
      signal.removeEventListener('abort', aborted)
      resolve(value)
    }, error => {
      signal.removeEventListener('abort', aborted)
      reject(error)
    })
  })
}

function toolsTokens(tools: readonly ToolSchema[] | undefined): number {
  return tools === undefined || tools.length === 0 ? 0 : Math.ceil(JSON.stringify(tools).length / 4) + 4
}

/** No state mutation, checkpoint writes, model fallback, or region splitting. */
export class NativeSummaryRouter {
  private readonly answeredRoute: Promise<ProjectionHandle<AnsweredRoute>>

  constructor(private readonly ctx: Context, private readonly config: ResolvedConfig) {
    // The official registry shares same-key, same-version registrations by reference count.
    this.answeredRoute = ctx.sessionProjections.register(answeredRouteProjectionDefinition)
  }

  async summarize(
    input: SummarizationInput,
    agent: Agent,
    override: SummaryModelOverride,
    signal?: AbortSignal,
  ): Promise<SummaryResult> {
    signal?.throwIfAborted()
    // Capture before any await: a settings change cannot retarget an in-flight summary.
    const selected = Object.freeze({
      provider: override.provider.trim(),
      model: override.model.trim(),
      maxTokens: override.maxTokens,
    })
    if (!selected.provider || !selected.model) {
      throw new Error('summary override must contain a non-empty provider and model')
    }
    if (!Number.isSafeInteger(selected.maxTokens) || selected.maxTokens <= 0) {
      throw new Error('summary override maxTokens must be a positive safe integer')
    }

    const projection = await abortable(this.answeredRoute, signal)
    signal?.throwIfAborted()
    const conversation = completeRoute(projection.stateOf(agent.session))
      ?? completeRoute(agent.session.requestHeader()?.config)
      ?? completeRoute(agent.options)
    const policy = conversation === undefined ? this.config : resolveTargetPolicy(this.config, conversation)
    const timeout = AbortSignal.timeout(SUMMARY_MODEL_LOOKUP_TIMEOUT_MS)
    const lookupSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let model: Awaited<ReturnType<Context['llm']['resolveModelInfo']>>
    try {
      model = await abortable(this.ctx.llm.resolveModelInfo(selected.provider, selected.model, lookupSignal), lookupSignal)
    } catch (error) {
      signal?.throwIfAborted()
      if (timeout.aborted) {
        throw new Error(`summary model lookup timed out after ${SUMMARY_MODEL_LOOKUP_TIMEOUT_MS} ms`, { cause: error })
      }
      throw error
    }
    signal?.throwIfAborted()
    const window = model.context?.contextWindow
    // This is the official fixed-density heuristic, not adapter acceptance or exact image pricing.
    // Missing capacity metadata preserves the official call path without claiming it was checked.
    if (window !== undefined) {
      if (!Number.isSafeInteger(window) || window <= 0) {
        throw new Error(`summary model ${selected.provider}/${selected.model} has an invalid contextWindow`)
      }
      let inputTokens = SUMMARY_INSTRUCTION_TOKEN_RESERVE + toolsTokens(input.tools)
      for (const message of input.messages) {
        const estimate = typeof message.id === 'string'
          ? this.ctx.tokenMeter.estimateMessage(message as Message)
          : estimateContent(message.content) + ROLE_OVERHEAD
        if (!Number.isSafeInteger(estimate) || estimate < 0) throw new Error('summary input token estimate is invalid')
        inputTokens += estimate
      }
      const total = inputTokens + selected.maxTokens
      if (!Number.isSafeInteger(total) || total > window) {
        throw new Error(
          `summary model ${selected.provider}/${selected.model} context budget exceeded: `
          + `${inputTokens} estimated input tokens (including tools and instruction reserve) + `
          + `${selected.maxTokens} output tokens > ${window} contextWindow; select a larger summary model or reduce its output budget`,
        )
      }
    }
    signal?.throwIfAborted()
    return summarizeWithLlm(this.ctx, {
      ...policy,
      summarizationProvider: selected.provider,
      summarizationModel: selected.model,
      maxTokens: selected.maxTokens,
    }, input, agent, conversation, signal)
  }
}
