// The source of hand-made packages with code, for the tests of the loader and of the program.

/** A class of model made from the one of the host. `answer`: what it gives as its structured answer. */
export const modelSource = (answer = {}) => `
  class Scripted extends xsidian.Model {
    config = { modelId: 'scripted' }
    updateConfig(config) { Object.assign(this.config, config) }
    getConfig() { return this.config }
    async *stream() {
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name: 'strands_structured_output', toolUseId: 'call-1' } }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: ${JSON.stringify(JSON.stringify(answer))} } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
      yield { type: 'modelMetadataEvent', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } }
    }
  }
`

export const modelEntry = (id: string, name = `Model ${id}`, contextWindow = 100_000) => ({ id, name, contextWindow, maxTokens: 8_000 })

/** An entry that registers one provider of the models given. */
export const providerSource = (id: string, models = [modelEntry('one')]) => `export default (xsidian) => {
  ${modelSource()}
  xsidian.provider({ id: ${JSON.stringify(id)}, models: ${JSON.stringify(models)}, create: () => new Scripted() })
}
`
