import { Model, type BaseModelConfig, type Message, type ModelStreamEvent } from '@strands-agents/sdk'

export interface Call {
  name: string
  input: object
  /** The answer is cut at the output limit, so its tool calls must not run. */
  cut?: boolean
}

/** A Strands model that asks for the tool calls of `next` on each turn and spends no tokens. */
export class ScriptedModel extends Model {
  turns = 0
  /** The text of every tool result the model has been given, in order. */
  results: string[] = []

  constructor(
    private readonly next: (model: ScriptedModel) => Call,
    /** How many times each tool call is asked in one turn. */
    private readonly copies = 1,
  ) {
    super()
  }

  override updateConfig(): void {}

  override getConfig(): BaseModelConfig {
    return { modelId: 'scripted' }
  }

  override async *stream(messages: Message[]): AsyncIterable<ModelStreamEvent> {
    this.turns++
    for (const block of messages.at(-1)?.content ?? []) {
      if (block.type !== 'toolResultBlock') continue
      this.results.push(block.content.map((part) => (part.type === 'textBlock' ? part.text : '')).join(''))
    }

    const { name, input, cut } = this.next(this)
    const copies = name === 'strands_structured_output' ? 1 : this.copies
    const events = [
      { type: 'modelMessageStartEvent', role: 'assistant' },
      ...Array.from({ length: copies }, (_, index) => [
        { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: `call-${this.turns}-${index}` } },
        { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } },
        { type: 'modelContentBlockStopEvent' },
      ]).flat(),
      { type: 'modelMessageStopEvent', stopReason: cut ? 'maxTokens' : 'toolUse' },
      { type: 'modelMetadataEvent', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } },
    ]
    yield* events as ModelStreamEvent[]
  }
}
