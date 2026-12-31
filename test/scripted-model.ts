import { Model, type BaseModelConfig, type Message, type ModelStreamEvent, type StreamOptions } from '@strands-agents/sdk'

export interface Call {
  name: string
  input: object
  /** Answers with this text and asks for no tool. */
  text?: string
  /** Says this before asking for the tool. */
  say?: string
  /** Reasons with this before anything else. */
  think?: string
  /** Thinks without letting it be read, as a provider that hides it. */
  hides?: boolean
  /** The answer is cut at the output limit, so its tool calls must not run. */
  cut?: boolean
  /** What the model says it was given, 100 by default. Strands measures the context from it. */
  inputTokens?: number
}

const usage = (inputTokens = 100) => ({ inputTokens, outputTokens: 10, totalTokens: inputTokens + 10 })

/** A Strands model that asks for the tool calls of `next` on each turn and spends no tokens. */
export class ScriptedModel extends Model {
  turns = 0
  /** The text of every tool result the model has been given, in order. */
  results: string[] = []
  /** The tool each turn was forced to call, if any. */
  forced: (string | undefined)[] = []
  /** The messages of each turn, as they were sent. */
  sent: Message[][] = []
  /** The system prompt of each turn. */
  prompts: unknown[] = []

  constructor(
    private readonly next: (model: ScriptedModel) => Call,
    /** How many times each tool call is asked in one turn. */
    private readonly copies = 1,
    /** The context window, far from what a test sends unless it says otherwise. */
    private readonly window = 1_000_000,
  ) {
    super()
  }

  override updateConfig(): void {}

  override getConfig(): BaseModelConfig {
    return { modelId: 'scripted', contextWindowLimit: this.window }
  }

  override async *stream(messages: Message[], options?: StreamOptions): AsyncIterable<ModelStreamEvent> {
    this.turns++
    this.sent.push([...messages])
    this.prompts.push(options?.systemPrompt)
    const choice = options?.toolChoice
    this.forced.push(choice && 'tool' in choice ? choice.tool.name : undefined)
    for (const block of messages.at(-1)?.content ?? []) {
      if (block.type !== 'toolResultBlock') continue
      this.results.push(block.content.map((part) => (part.type === 'textBlock' ? part.text : '')).join(''))
    }

    const { name, input, cut, text, say, think, hides, inputTokens } = this.next(this)
    const thinking = think === undefined && !hides
      ? []
      : [
          { type: 'modelContentBlockStartEvent' },
          { type: 'modelContentBlockDeltaEvent', delta: { type: 'reasoningContentDelta', ...(hides ? { redactedContent: new Uint8Array([1, 2]) } : { text: think }) } },
          { type: 'modelContentBlockStopEvent' },
        ]
    if (text !== undefined) {
      yield* [
        { type: 'modelMessageStartEvent', role: 'assistant' },
        ...thinking,
        { type: 'modelContentBlockStartEvent' },
        { type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text } },
        { type: 'modelContentBlockStopEvent' },
        { type: 'modelMessageStopEvent', stopReason: 'endTurn' },
        { type: 'modelMetadataEvent', usage: usage(inputTokens) },
      ] as ModelStreamEvent[]
      return
    }
    const copies = name === 'strands_structured_output' ? 1 : this.copies
    const events = [
      { type: 'modelMessageStartEvent', role: 'assistant' },
      ...thinking,
      ...(say === undefined
        ? []
        : [
            { type: 'modelContentBlockStartEvent' },
            { type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text: say } },
            { type: 'modelContentBlockStopEvent' },
          ]),
      ...Array.from({ length: copies }, (_, index) => [
        { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name, toolUseId: `call-${this.turns}-${index}` } },
        { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(input) } },
        { type: 'modelContentBlockStopEvent' },
      ]).flat(),
      { type: 'modelMessageStopEvent', stopReason: cut ? 'maxTokens' : 'toolUse' },
      { type: 'modelMetadataEvent', usage: usage(inputTokens) },
    ]
    yield* events as ModelStreamEvent[]
  }
}
