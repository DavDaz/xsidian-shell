// The only module that creates Strands agents and Bedrock models.
import {
  Agent,
  BedrockModel,
  BeforeModelCallEvent,
  BeforeToolCallEvent,
  type InvokableTool,
  type Model,
} from '@strands-agents/sdk'
import type { z } from 'zod'
import { toolTurns, type AgentRequest, type AgentResponse, type AgentRunner, type Tokens } from '../../core/agent-runner.ts'
import { AgentError } from '../../core/errors.ts'
import type { Project } from '../../core/project.ts'
import { createTools, type Writer } from './tools.ts'

export interface ModelOptions {
  model: string
  region?: string
  profile?: string
}

type StrandsRequest<T extends z.ZodType> = AgentRequest<T> & ModelOptions & { tools?: InvokableTool<never, unknown>[] }

/** The AgentRunner that phases use, bound to one Bedrock model. */
export function createStrandsRunner(options: ModelOptions, project: Project, model?: Model, writer?: Writer): AgentRunner {
  return {
    run: (request) => {
      const tools = createTools(request.access ?? 'none', project, request.readBudget, writer)
      return runAgent({ ...request, ...options, tools }, model)
    },
  }
}

/** Input is derived from the total, because some models report cached tokens outside inputTokens. */
export function countTokens(
  usage: { outputTokens: number; totalTokens: number; cacheReadInputTokens?: number } | undefined,
): Tokens {
  const output = usage?.outputTokens ?? 0
  const total = usage?.totalTokens ?? 0

  return { input: total - output, output, total, cached: usage?.cacheReadInputTokens ?? 0 }
}

function bedrock({ model, region, profile }: ModelOptions): Model {
  return new BedrockModel({
    modelId: model,
    maxTokens: 16_384,
    ...(region ? { region } : {}),
    ...(profile ? { clientConfig: { profile } } : {}),
  })
}

/**
 * Refuses the tools in the last two turns, so the agent answers with what it has
 * instead of hitting the limit and losing its work. The first turn is never refused.
 */
function reserveLastTurns(agent: Agent, tools: InvokableTool<never, unknown>[], maxTurns: number): void {
  const names = new Set(tools.map((tool) => tool.name))
  const lastToolTurn = toolTurns(maxTurns)
  let turn = 0

  agent.addHook(BeforeModelCallEvent, () => {
    turn++
  })
  agent.addHook(BeforeToolCallEvent, (event) => {
    if (turn > lastToolTurn && names.has(event.toolUse.name)) event.cancel = 'No turns left for tools: report now.'
  })
}

/** Runs one phase on a fresh agent and returns schema-validated data. Tests pass their own model. */
export async function runAgent<T extends z.ZodType>(
  request: StrandsRequest<T>,
  model: Model = bedrock(request),
): Promise<AgentResponse<z.infer<T>>> {
  const tools = request.tools ?? []
  const agent = new Agent({
    model,
    systemPrompt: request.instructions,
    tools,
    printer: false,
    // Edits and approvals must not overlap.
    ...(request.access === 'write' ? { toolExecutor: 'sequential' as const } : {}),
  })
  reserveLastTurns(agent, tools, request.maxTurns)

  const fail = (message: string) => new AgentError(message, countTokens(agent.metrics.accumulatedUsage))

  const result = await agent
    .invoke(request.prompt, {
      structuredOutputSchema: request.schema,
      limits: { turns: request.maxTurns, structuredOutputAttempts: 3 },
    })
    .catch((error: unknown) => {
      const { name, message } = error instanceof Error ? error : new Error(String(error))
      throw fail(`${name}: ${message}`)
    })

  // A valid structured response can end with stopReason 'toolUse', so check the data itself.
  if (result.structuredOutput === undefined) {
    throw fail(`The model returned no structured output (stopReason: ${result.stopReason})`)
  }

  return {
    data: request.schema.parse(result.structuredOutput),
    tokens: countTokens(agent.metrics.accumulatedUsage),
    turns: agent.metrics.cycleCount,
  }
}
