// What a run is given, so that one signal stops all of it: the agents, the commands and the reviewer.
import type { AgentRunner } from './agent-runner.ts'
import type { Verifier } from './phases/verify.ts'
import type { Shell } from './project.ts'

export const STOPPED = 'Stopped.'

export const stoppableRunner = (runner: AgentRunner, signal: AbortSignal): AgentRunner => ({
  run: (request) => runner.run({ ...request, signal }),
})

export const stoppableShell = (shell: Shell, signal: AbortSignal): Shell => ({
  run: (command, options) => shell.run(command, { ...options, signal }),
})

export function stoppableVerifier(verifier: Verifier, signal: AbortSignal): Verifier {
  const { probing } = verifier
  return {
    ...verifier,
    runner: stoppableRunner(verifier.runner, signal),
    ...(probing
      ? {
          probing: async (from?: string) => {
            const copy = await probing(from)
            return { ...copy, runner: stoppableRunner(copy.runner, signal) }
          },
        }
      : {}),
  }
}
