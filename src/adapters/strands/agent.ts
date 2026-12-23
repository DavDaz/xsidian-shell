// The only module that creates Strands agents and Bedrock models.
import { Agent, BedrockModel, type ToolList } from '@strands-agents/sdk'
import type { z } from 'zod'
import type { AgentRequest, AgentResponse, AgentRunner, Tokens } from '../../core/agent-runner.ts'
import type { Project } from '../../core/project.ts'
import { createTools } from './tools.ts'

export interface ModelOptions {
  model: string
  region?: string
  profile?: string
}

type StrandsRequest<T extends z.ZodType> = AgentRequest<T> & ModelOptions & { tools?: ToolList }

/** The AgentRunner that phases use, bound to one Bedrock model. */
export function createStrandsRunner(options: ModelOptions, project: Project): AgentRunner {
  return { run: (request) => runAgent({ ...request, ...options, tools: createTools(request.access ?? 'none', project) }) }
}

/** Input is derived from the total, because some models report cached tokens outside inputTokens. */
export function countTokens(usage: { outputTokens: number; totalTokens: number } | undefined): Tokens {
  const output = usage?.outputTokens ?? 0
  const total = usage?.totalTokens ?? 0

  return { input: total - output, output, total }
}

/** Runs one phase on a fresh agent and returns schema-validated data. */
export async function runAgent<T extends z.ZodType>(request: StrandsRequest<T>): Promise<AgentResponse<z.infer<T>>> {
  const { model, region, profile } = request

  const agent = new Agent({
    model: new BedrockModel({
      modelId: model,
      maxTokens: 16_384,
      ...(region ? { region } : {}),
      ...(profile ? { clientConfig: { profile } } : {}),
    }),
    systemPrompt: request.instructions,
    tools: request.tools ?? [],
    printer: false,
  })

  const result = await agent.invoke(request.prompt, {
    structuredOutputSchema: request.schema,
    limits: { turns: request.maxTurns, structuredOutputAttempts: 3 },
  })

  // A valid structured response can end with stopReason 'toolUse', so check the data itself.
  if (result.structuredOutput === undefined) {
    throw new Error(`The model returned no structured output (stopReason: ${result.stopReason})`)
  }

  return {
    data: request.schema.parse(result.structuredOutput),
    tokens: countTokens(result.metrics?.accumulatedUsage),
  }
}
