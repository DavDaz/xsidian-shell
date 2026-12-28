import type { Tokens } from './agent-runner.ts'

/** An error whose message is meant for the person running xsidian-shell. */
export class XsidianError extends Error {
  override name = 'XsidianError'
}

/** A model run that failed. It keeps what was spent, so the cost is not lost with it. */
export class AgentError extends XsidianError {
  override name = 'AgentError'

  constructor(
    message: string,
    readonly tokens: Tokens,
    readonly turns = 0,
    readonly tools?: Record<string, number>,
    readonly ms?: number,
  ) {
    super(message)
  }
}
