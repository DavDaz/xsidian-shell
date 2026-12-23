// The only module that creates Strands agents and Bedrock models.
import { Agent, BedrockModel, type ToolList } from '@strands-agents/sdk'
import type { z } from 'zod'

export interface ModelOptions {
  model: string
  region?: string
  profile?: string
}

export interface AgentRequest<T extends z.ZodType> extends ModelOptions {
  instructions: string
  prompt: string
  schema: T
  tools?: ToolList
  maxTurns: number
}

export interface AgentResponse<T> {
  data: T
  tokens: { input: number; output: number; total: number }
}

/** Runs one phase on a fresh agent and returns schema-validated data. */
export async function runAgent<T extends z.ZodType>(request: AgentRequest<T>): Promise<AgentResponse<z.infer<T>>> {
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

  const usage = result.metrics?.accumulatedUsage

  return {
    data: request.schema.parse(result.structuredOutput),
    tokens: {
      input: usage?.inputTokens ?? 0,
      output: usage?.outputTokens ?? 0,
      total: usage?.totalTokens ?? 0,
    },
  }
}
