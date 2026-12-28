// The loop of the screen: read a message, do what it asks, show what came of it, and again.
import { parseInput, type Input } from '../arguments.ts'
import { formatError } from '../report.ts'
import type { Screen } from './screen.ts'

/** What a message can set off. Each one shows its own result. */
export interface Actions {
  request(text: string): Promise<unknown>
  resume(feature: string | undefined): Promise<unknown>
  doctor(): Promise<unknown>
}

const HELP = `
/help            shows this
/doctor          checks Git, the configuration and the visible files; calls no model
/resume [name]   continues the large change of this branch, or changes it
/exit            leaves

Enter sends, Alt+Enter adds a line and the up arrow brings back an earlier message.
Anything else is a request: it calls Bedrock and spends tokens. Each one is separate.
Esc cancels a question. Ctrl-C clears the text, leaves when there is none, and quits while xsidian works.`

async function answer(input: Input, print: Screen['print'], actions: Actions): Promise<void> {
  if (input.name === 'request') await actions.request(input.request)
  else if (input.name === 'resume') await actions.resume(input.feature)
  else if (input.name === 'doctor') await actions.doctor()
  else if (input.name === 'help') print(HELP)
  else if (input.name === 'short') print('A request has at least two words. /help shows the commands.')
  else if (input.name === 'unknown') print(`Unknown command: ${input.input}. /help shows the commands.`)
}

/** Ends when the person leaves. A request that fails does not end it. */
export async function runSession({ read, print }: Pick<Screen, 'read' | 'print'>, actions: Actions): Promise<void> {
  for (;;) {
    const message = await read()
    if (message === undefined) return
    const input = parseInput(message)
    if (input.name === 'exit') return
    if (input.name === 'empty') continue

    print(`\n> ${message.trim()}`)
    try {
      await answer(input, print, actions)
    } catch (error) {
      print(`\n${formatError(error)}`)
    }
  }
}
