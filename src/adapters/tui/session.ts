// The loop of the screen: read a message, do what it asks, show what came of it, and again.
import { parseInput, SCREEN_COMMANDS, type Input } from '../arguments.ts'
import { holdsKey, KEY_NOT_TAKEN } from '../bedrock-auth.ts'
import { formatError } from '../report.ts'
import type { Completion } from './complete.ts'
import { WOKEN, type Screen } from './screen.ts'

/** What a message can set off. Each one shows its own result. */
export interface Actions {
  /** A message of the conversation. */
  say(text: string): Promise<unknown>
  /** Commits what the conversation changed. */
  commit(): Promise<unknown>
  /** Has two judges look at what changed since `from`, or at what is not committed. */
  judge(from: string | undefined): Promise<unknown>
  /** Summarizes the older messages, minding `focus`. */
  compact(focus: string | undefined): Promise<unknown>
  /** Chooses where they are summarized by themselves, or says it when nothing was written after the command. */
  autocompact(at: string | undefined): Promise<unknown>
  /** Forgets the conversation. */
  reset(): void
  /** Chooses the model, with what was written after the command. */
  model(query: string | undefined): Promise<unknown>
  /** Saves a key, of what `to` names when it was said. */
  login(to: string | undefined): Promise<unknown>
  logout(): Promise<unknown>
  /** Offers the commands of xsidian-shell in a menu. */
  commands(): Promise<unknown>
  /** Shows what each agent did. */
  agents(): void
  /** Shows the commands left running. */
  jobs(): void
  resume(feature: string | undefined): Promise<unknown>
  /** Offers the saved conversations, to open or delete one. */
  continue(): Promise<unknown>
  /** Turns saving on or off, or says which it is when nothing was written after the command. */
  autosave(to: string | undefined): Promise<unknown>
  doctor(): Promise<unknown>
  /** What starts a turn by itself: whether there is a report to go on with, and the turn that does. */
  reports?: { due(): boolean; go(): Promise<unknown> }
}

/** Each command of the screen, in the order it is listed. */
const COMMANDS: Record<(typeof SCREEN_COMMANDS)[number], { argument?: string; description: string }> = {
  help: { description: 'shows this' },
  new: { description: 'forgets the conversation and starts another' },
  compact: { argument: '[focus]', description: 'summarizes the older messages now, so each one sends less' },
  model: { argument: '[text]', description: 'chooses the model of the conversation, for this session' },
  commands: { description: 'opens a menu of commands: the models and profiles of each agent' },
  login: { argument: '[bedrock]', description: 'signs in to AWS with the browser, saves an API key of Amazon Bedrock, or says how Claude is' },
  logout: { description: 'removes the saved key' },
  agents: { description: 'shows the other agents, and what each one did' },
  autocompact: { argument: '[size]', description: 'summarizes the older messages by itself from that size, such as 150k; off goes back' },
  jobs: { description: 'shows the commands left running in the background, and stops them' },
  commit: { description: 'commits what xsidian-shell changed' },
  judge: { argument: '[from]', description: 'two judges look for what blocks a change, and what does is corrected if you say so' },
  continue: { description: 'goes on with a saved conversation of this project, or deletes one' },
  autosave: { argument: '[on|off]', description: 'saves the conversation as you go, or stops' },
  doctor: { description: 'checks Git, the configuration and the visible files; calls no model' },
  resume: { argument: '[name]', description: 'continues the large change of this branch, or changes it' },
  exit: { description: 'leaves' },
}

const LISTED = Object.entries(COMMANDS)
  .map(([name, { argument, description }]) => `${`/${name} ${argument ?? ''}`.padEnd(20)}${description}`)
  .join('\n')

/** What can be completed: the commands of the screen. */
export function completions(): Completion[] {
  return Object.entries(COMMANDS).map(([name, { argument, description }]) => ({ name, description: argument ? `${argument} ${description}` : description }))
}

const HELP = `
${LISTED}

Enter sends, Alt+Enter adds a line and the up arrow brings back an earlier message.
While it works, Enter queues the message, which is sent when the turn ends.
A slash lists the commands, and Tab completes the one pointed at.
Ctrl+O shows everything the agents did, with what each tool gave, or only the last of it.
Alt+A opens /agents and Alt+J /jobs, also while one works.
A message that holds what looks like a key of Amazon Bedrock is not sent: use /login.
Anything else is a message: it calls Bedrock and spends tokens. It is remembered, and
/new starts another. It is saved after each message, unless /autosave off says otherwise,
and /continue opens it again. A large task is offered as a plan in tasks before anything
is changed.
/judge looks at what is not committed or, with nothing, at the whole branch; /judge main or
/judge HEAD~3 from there. It spends tokens on two agents, and commits nothing.
Esc stops it and puts the queued messages back, or cancels a question. Ctrl-C
clears the text first: with none it leaves, or quits while xsidian-shell works.
Explorers it leaves in the background go on while you converse. Each report starts a
turn by itself, which spends tokens, once nothing is written or asked. Esc stops
your message and not them: in /agents, s stops the one pointed at. /new or leaving
stops them all.`

/** One word that names a command is more likely a forgotten slash than a message. */
async function oneWord(word: string, print: Screen['print'], actions: Actions): Promise<void> {
  const name = word.toLowerCase()
  // Not this one: it is what one writes to have the agent go on.
  if (name !== 'continue' && (SCREEN_COMMANDS as readonly string[]).includes(name)) print(`To run a command, write /${name}.`)
  else await actions.say(word)
}

async function answer(input: Input, print: Screen['print'], actions: Actions): Promise<void> {
  if (input.name === 'request') await actions.say(input.request)
  else if (input.name === 'short') await oneWord(input.input, print, actions)
  else if (input.name === 'commit') await actions.commit()
  else if (input.name === 'judge') await actions.judge(input.from)
  else if (input.name === 'compact') await actions.compact(input.focus)
  else if (input.name === 'autocompact') await actions.autocompact(input.at)
  else if (input.name === 'model') await actions.model(input.query)
  else if (input.name === 'continue') await actions.continue()
  else if (input.name === 'autosave') await actions.autosave(input.to)
  else if ((input.name === 'login' || input.name === 'logout') && input.extra) {
    print(`/${input.name} takes no key, so nothing was done: write /${input.name} alone. /login asks for a key in a field that hides it.`)
  } else if (input.name === 'login') await actions.login(input.to)
  else if (input.name === 'logout') await actions.logout()
  else if (input.name === 'new') {
    actions.reset()
    print('The conversation is forgotten.')
  } else if (input.name === 'resume') await actions.resume(input.feature)
  else if (input.name === 'agents') actions.agents()
  else if (input.name === 'commands') await actions.commands()
  else if (input.name === 'jobs') actions.jobs()
  else if (input.name === 'doctor') await actions.doctor()
  else if (input.name === 'help') print(HELP)
  else if (input.name === 'unknown') print(`Unknown command: ${input.input}. /help shows the commands.`)
}

/** Ends when the person leaves. A message that fails does not end it. */
export async function runSession({ read, print, giveBack }: Pick<Screen, 'read' | 'print' | 'giveBack'>, actions: Actions): Promise<void> {
  // What was queued meanwhile was written for a turn that was to go well.
  const failed = (error: unknown) => {
    print(`\n${formatError(error)}`)
    giveBack()
  }
  for (;;) {
    const message = await read(actions.reports?.due)
    if (message === undefined) return
    if (message === WOKEN) {
      await actions.reports!.go().catch(failed)
      continue
    }
    if (holdsKey(message)) {
      print(`\n> …\n${KEY_NOT_TAKEN}`)
      continue
    }
    const input = parseInput(message)
    if (input.name === 'exit') return
    if (input.name === 'empty') continue

    print(`\n> ${'extra' in input && input.extra ? `/${input.name} …` : message.trim()}`)
    try {
      await answer(input, print, actions)
    } catch (error) {
      failed(error)
    }
  }
}
