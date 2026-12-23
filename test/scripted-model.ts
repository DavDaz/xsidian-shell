import { Model, type BaseModelConfig, type Message, type ModelStreamEvent } from '@strands-agents/sdk'

export interface Call {
  name: string
  input: object
}

/** A Strands model that asks for the tool calls of `next` on each turn and spends no tokens. */
export class ScriptedModel extends Model {
  turns = 0
  /** The text of every tool result the model has been given, in order. */
  results: string[] = []

  constructor(private readonly next: (model: ScriptedModel) => Call) {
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

    const { name, input } = this.next(this)
    const events = [
      { type: 'modelMessageStartEvent', role: 'assistant' },
      { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: `call-${this.turns}` } },
      { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } },
      { type: 'modelContentBlockStopEvent' },
      { type: 'modelMessageStopEvent', stopReason: 'toolUse' },
      { type: 'modelMetadataEvent', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } },
    ]
    yield* events as ModelStreamEvent[]
  }
}
