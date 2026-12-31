// What a run is given, so that one signal stops all of it: the agents, the commands and the reviewer.
import type { AgentRunner } from './agent-runner.ts'
import type { Verifier } from './phases/verify.ts'
import type { Shell } from './project.ts'
import { LENSES, type Lens } from './schemas.ts'

export const STOPPED = 'Stopped.'

export const stoppableRunner = (runner: AgentRunner, signal: AbortSignal): AgentRunner => ({
  run: (request) => runner.run({ ...request, signal }),
})

export const stoppableShell = (shell: Shell, signal: AbortSignal): Shell => ({
  run: (command, options) => shell.run(command, { ...options, signal }),
})

export function stoppableVerifier(verifier: Verifier, signal: AbortSignal): Verifier {
  const { probing, lenses, refuter, validator } = verifier
  const stopped = (runner: AgentRunner) => stoppableRunner(runner, signal)
  return {
    ...verifier,
    signal,
    runner: stopped(verifier.runner),
    ...(lenses ? { lenses: Object.fromEntries(LENSES.map((lens) => [lens, stopped(lenses[lens])])) as Record<Lens, AgentRunner> } : {}),
    ...(refuter ? { refuter: stopped(refuter) } : {}),
    ...(validator ? { validator: stopped(validator) } : {}),
    ...(probing
      ? {
          probing: async (from?: string, role?: 'validation') => {
            const copy = await probing(from, role)
            return { ...copy, runner: stopped(copy.runner) }
          },
        }
      : {}),
  }
}
