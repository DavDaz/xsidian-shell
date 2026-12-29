// The loop of the screen: read a message, do what it asks, show what came of it, and again.
import { parseInput, SCREEN_COMMANDS, type Input } from '../arguments.ts'
import { clean, formatError } from '../report.ts'
import type { Completion } from './complete.ts'
import type { Screen } from './screen.ts'

/** What a message can set off. Each one shows its own result. */
export interface Actions {
  /** A message of the conversation. */
  say(text: string): Promise<unknown>
  /** Commits what the conversation changed. */
  commit(): Promise<unknown>
  /** Summarizes the older messages, minding `focus`. */
  compact(focus: string | undefined): Promise<unknown>
  /** Forgets the conversation. */
  reset(): void
  /** Chooses the model, with what was written after the command. */
  model(query: string | undefined): Promise<unknown>
  resume(feature: string | undefined): Promise<unknown>
  doctor(): Promise<unknown>
  /** The commands that extensions add. */
  commands(): { name: string; description?: string }[]
  /** Runs one of them. */
  command(name: string, args: string): Promise<unknown>
  /** The keys that extensions add. */
  shortcuts(): { key: string; description?: string }[]
}

/** Said before a message an extension sends, so it is not taken for something the person wrote. */
const SENT_BY_EXTENSION = '[Sent by an extension]'

/** Each command of the screen, in the order it is listed. */
const COMMANDS: Record<(typeof SCREEN_COMMANDS)[number], { argument?: string; description: string }> = {
  help: { description: 'shows this' },
  new: { description: 'forgets the conversation' },
  compact: { argument: '[focus]', description: 'summarizes the older messages now, so each one sends less' },
  model: { argument: '[text]', description: 'chooses the model of every agent, from a list to search' },
  commit: { description: 'commits what xsidian-shell changed' },
  doctor: { description: 'checks Git, the configuration and the visible files; calls no model' },
  resume: { argument: '[name]', description: 'continues the large change of this branch, or changes it' },
  exit: { description: 'leaves' },
}

const LISTED = Object.entries(COMMANDS)
  .map(([name, { argument, description }]) => `${`/${name} ${argument ?? ''}`.padEnd(18)}${description}`)
  .join('\n')

/** What can be completed: our commands, and those extensions add that ours do not hide. */
export function completions(added: ReturnType<Actions['commands']>): Completion[] {
  const ours = Object.entries(COMMANDS).map(([name, { argument, description }]) => ({
    name,
    description: argument ? `${argument} ${description}` : description,
  }))
  return [...ours, ...added.filter(({ name }) => !(name.toLowerCase() in COMMANDS))]
}

const HELP = `
${LISTED}

Enter sends, Alt+Enter adds a line and the up arrow brings back an earlier message.
A slash lists the commands, and Tab completes the one pointed at.
Anything else is a message: it calls Bedrock and spends tokens. It is remembered until
/new or leaving. A large task is offered as a plan in tasks before anything is changed.
Esc stops it, or cancels a question. Ctrl-C closes a window of an extension, clears the
text, leaves when there is none, and quits while xsidian-shell works.`

function help(actions: Actions): string {
  const added: [string, string | undefined][] = [
    ...actions.commands().map(({ name, description }): [string, string | undefined] => [`/${name}`, description]),
    ...actions.shortcuts().map(({ key, description }): [string, string | undefined] => [key, description]),
  ]
  const width = Math.max(0, ...added.map(([name]) => name.length))
  const lines = added.map(([name, description]) => `${clean(name).padEnd(width)}  ${clean(description ?? '')}`.trimEnd())
  return lines.length > 0 ? `${HELP}\n\nAdded by extensions:\n${lines.join('\n')}` : HELP
}

/** One word that names a command is more likely a forgotten slash than a message. */
async function oneWord(word: string, print: Screen['print'], actions: Actions): Promise<void> {
  const name = word.toLowerCase()
  if ((SCREEN_COMMANDS as readonly string[]).includes(name)) print(`To run a command, write /${name}.`)
  else await actions.say(word)
}

async function answer(input: Input, print: Screen['print'], actions: Actions): Promise<void> {
  if (input.name === 'request') await actions.say(input.request)
  else if (input.name === 'short') await oneWord(input.input, print, actions)
  else if (input.name === 'commit') await actions.commit()
  else if (input.name === 'compact') await actions.compact(input.focus)
  else if (input.name === 'model') await actions.model(input.query)
  else if (input.name === 'extension') await actions.command(input.command, input.args)
  else if (input.name === 'new') {
    actions.reset()
    print('The conversation is forgotten.')
  } else if (input.name === 'resume') await actions.resume(input.feature)
  else if (input.name === 'doctor') await actions.doctor()
  else if (input.name === 'help') print(help(actions))
  else if (input.name === 'unknown') print(`Unknown command: ${input.input}. /help shows the commands.`)
}

/** Ends when the person leaves. A message that fails does not end it. */
export async function runSession({ read, print }: Pick<Screen, 'read' | 'print'>, actions: Actions): Promise<void> {
  for (;;) {
    const message = await read()
    if (message === undefined) return
    const sent = typeof message === 'object' ? message.sent : undefined
    // What an extension sends is a message for the agent, never a command of the screen.
    const input = typeof message === 'string' ? parseInput(message, actions.commands().map((command) => command.name)) : undefined
    if (input?.name === 'exit') return
    if (input?.name === 'empty') continue

    print(sent === undefined ? `\n> ${(message as string).trim()}` : `\n[extension] > ${sent.trim()}`)
    try {
      if (input) await answer(input, print, actions)
      else await actions.say(`${SENT_BY_EXTENSION}\n${sent}`)
    } catch (error) {
      print(`\n${formatError(error)}`)
    }
  }
}
