// Our tools, as Pi takes them: the same ones the agent of the screen has on Strands, so what they allow is the same.
import type { InvokableTool, ToolContext } from '@strands-agents/sdk'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'

type Schema = { properties?: Record<string, { type?: string }> }

/** Some models send a list as a JSON text, which the schema would refuse before the tool could read it. */
function parsed(args: unknown, schema: Schema): Record<string, unknown> {
  const given = { ...(args as Record<string, unknown>) }
  for (const [name, value] of Object.entries(given)) {
    const wanted = schema.properties?.[name]?.type
    if (typeof value !== 'string' || (wanted !== 'array' && wanted !== 'object')) continue
    try {
      given[name] = JSON.parse(value)
    } catch {
      // Left as it is, for the schema to say what is wrong.
    }
  }
  return given
}

export function toPiTool(tool: InvokableTool<never, unknown>): ToolDefinition {
  const { description, inputSchema } = tool.toolSpec
  return {
    name: tool.name,
    label: tool.name,
    description,
    parameters: inputSchema as ToolDefinition['parameters'],
    // Edits and approvals must not overlap.
    executionMode: 'sequential',
    prepareArguments: (args) => parsed(args, inputSchema as Schema),
    async execute(toolUseId, input, signal) {
      const context = { cancelSignal: signal, toolUse: { name: tool.name, toolUseId, input } } as unknown as ToolContext
      const result = await tool.invoke(input as never, context)
      return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }], details: {} }
    },
  }
}
