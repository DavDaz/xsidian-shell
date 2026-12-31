// The conversation of the screen kept between two runs of the program: what goes into its file, when it is written, and
// how one is gone on with. The files are those of `conversations.ts`.
import { createHash } from 'node:crypto'
import { constants } from 'node:os'
import { z } from 'zod'
import type { Background } from '../core/background.ts'
import type { createChat } from '../core/chat.ts'
import { XsidianError } from '../core/errors.ts'
import { SavedChat } from '../core/saved-chat.ts'
import { openConversations, type Conversations } from './conversations.ts'
import type { Jobs } from './jobs.ts'
import { clean, cleanLines, formatContext, formatError, formatReopened, formatSaving, formatWaiting, formatWhen, upright, visible } from './report.ts'
import { changeSettings } from './settings.ts'
import { SavedMessages, type StrandsConversation } from './strands/agent.ts'
import { createTodoList, SavedTodo, type TodoList } from './strands/coding-tools/todo.ts'
import type { Front } from './terminal.ts'
import type { ScreenPrompts } from './tui/prompts.ts'

const names = z.array(z.string())

export const SavedSession = z.strictObject({
  chat: SavedChat,
  /** Absent when no message reached the model. */
  conversation: SavedMessages.optional(),
  todo: SavedTodo,
  /** What ran apart from the messages as it was saved, and the reports nobody had been handed. None outlives the program. */
  ended: z.strictObject({ commands: names, explorers: names, unread: names }),
})
export type SavedSession = z.infer<typeof SavedSession>

/**
 * The signature and the redacted content of a thought are binary as base64, which the provider checks: what reads as a
 * key in them is not one, and taking it out would break the thought.
 */
const proofOfThought = (path: string[]) => {
  const [part, list, , content, , block, field, ...deeper] = path
  return (
    part === 'conversation' && list === 'messages' && content === 'content' && block === 'reasoning' && (field === 'signature' || field === 'redactedContent') && deeper.length === 0
  )
}

/** The saved conversations of a project. */
export const openSaved = (home: string, root: string) => openConversations({ home, root, body: SavedSession, verbatim: proofOfThought })

/** How long a program that is to end waits for a save in course. */
const ENDING_MS = 2_000
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

type Program = Pick<NodeJS.Process, 'on' | 'off' | 'exit'>

/**
 * Keeps a signal from cutting a save. Whoever ends the program on one does it through `end`, which waits for the save in
 * course, but not for one that hangs.
 */
export function createEnding(program: Program = process, ms = ENDING_MS) {
  let holding = false
  let leaving: { code: number; late: Timer } | undefined

  function end(code: number): void {
    if (!holding) return void program.exit(code)
    leaving ??= { code, late: setTimeout(() => program.exit(code), ms) }
  }
  const signalled = (signal: NodeJS.Signals) => end(128 + constants.signals[signal])

  return {
    end,
    /** Only while `work` runs: a signal that is listened to does not end the program by itself. */
    async holding(work: () => Promise<void>): Promise<void> {
      holding = true
      for (const signal of SIGNALS) program.on(signal, signalled)
      try {
        await work()
      } finally {
        holding = false
        for (const signal of SIGNALS) program.off(signal, signalled)
        if (leaving) {
          clearTimeout(leaving.late)
          program.exit(leaving.code)
        }
      }
    },
  }
}

export type Ending = ReturnType<typeof createEnding>

export interface SessionDependencies {
  home: string
  store: Conversations<SavedSession>
  chat: ReturnType<typeof createChat>
  conversation: Pick<StrandsConversation, 'save' | 'restore' | 'context'>
  /** The list in use: a conversation that is reset has a new one. */
  todo(): TodoList
  jobs: Pick<Jobs, 'running'>
  background: Pick<Background, 'running' | 'waiting'>
  /** The model the conversation is held with now. */
  model(): string
  /** What the person chose with /autosave. */
  saving: boolean
  ending: Ending
  front: Pick<Front, 'print'> & { forgetAgents(): void; prompts: Pick<ScreenPrompts, 'select' | 'confirm' | 'pick' | 'isCancel'> }
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

const TITLE = 60
/** The title of what is kept of a screen where nothing was said. */
const NOTHING_SAID = '(nothing said)'

/** The first message of the person, in a line. */
function titleOf(said: string): string {
  const line = [...clean(said).trim()]
  return line.length > TITLE ? `${line.slice(0, TITLE - 1).join('')}…` : line.join('') || '(empty)'
}

/** What the agent last answered, as the messages hold it. */
function lastAnswer(messages: SavedMessages['messages']): string | undefined {
  const Answered = z.object({ toolUse: z.object({ name: z.literal('strands_structured_output'), input: z.object({ summary: z.string().min(1) }) }) })
  return messages
    .flatMap((message) => message.content)
    .map((block) => Answered.safeParse(block))
    .findLast((found) => found.success)?.data?.toolUse.input.summary
}

/** What the agent is told of what ran and runs no more. `running`: the commands of this program, which go on. */
function endedNote({ commands, explorers, unread }: SavedSession['ended'], running: string[]): string | undefined {
  const gone = commands.filter((command) => !running.includes(command))
  const listed = (all: string[]) => all.map(clean).join(', ')
  const told = [
    gone.length > 0 && `These background commands, which ran when this conversation was left, are not running any more: ${listed(gone)}.`,
    explorers.length > 0 && `These explorers were at work and ended with no report: ${listed(explorers)}.`,
    unread.length > 0 && `The reports of these explorers were never handed to you and are lost: ${listed(unread)}.`,
  ].filter(Boolean)
  return told.length > 0 ? [...told, 'Start none of them again unless the person asks.'].join('\n') : undefined
}

/** Names the temporary file of each save, so the same failure would read as another one. */
const NAMED = /[0-9a-f]{8}-[0-9a-f-]{27}/g

export function createSavedSession({ home, store, chat, conversation, todo, jobs, background, model, saving, ending, front }: SessionDependencies) {
  const { print, prompts } = front
  let on = saving
  /** The last failure said, until a save works. */
  let failure: string | undefined

  /**
   * With nothing said there is no conversation to save, and what /commit goes by may have changed all the same: it goes
   * into the last one saved, where the next screen takes it from, and its words and messages stay. With none saved,
   * one is made only when there is something to commit. `leaving`: one that is to be deleted, which does not count.
   */
  async function carry(leaving?: string): Promise<void> {
    const last = (await store.list()).saved.find((one) => one.id !== leaving)
    if (!last) {
      const { changes } = await chat.save(hash)
      // Nothing of the words or the messages: one just deleted is not brought back.
      const { head, branch, hashes } = changes
      const words = { said: [], lastMessage: '', wanted: [], decided: [], head, branch, hashes }
      const nothing = { todo: createTodoList().save(), ended: { commands: [], explorers: [], unread: [] } }
      if (changes.pending.length === 0) return
      // Never into the one that goes.
      if (leaving !== undefined) store.startNew()
      await store.save(NOTHING_SAID, { chat: { words, changes }, ...nothing })
      return
    }
    const held = await store.read(last.id)
    const { words, changes } = held.body.chat
    // One saved since by another terminal holds what this one does not, which is taken along first.
    await chat.inherit(changes, hash)
    const now = (await chat.save(hash)).changes
    if (Bun.deepEquals({ ...now, stamp: '', seen: [] }, { ...changes, stamp: '', seen: [] })) return
    const inCourse = store.current() === last.id
    const back = store.hold()
    held.take()
    try {
      await store.save(last.title, { ...held.body, chat: { words, changes: now } })
    } finally {
      // Also when it fails, or the next save would write over that one.
      if (!inCourse) back()
    }
  }

  async function write(): Promise<void> {
    const state = await chat.save(hash)
    const [first] = state.words.said
    if (first === undefined) return carry()
    const messages = conversation.save()
    await store.save(titleOf(first), {
      chat: state,
      ...(messages ? { conversation: messages } : {}),
      todo: todo().save(),
      ended: {
        commands: jobs.running().map((job) => job.command),
        explorers: background.running().map((one) => one.label),
        unread: background.waiting().flatMap((report) => (report.stopped ? [] : [report.label])),
      },
    })
  }

  /** Writes the conversation in course, unless saving is off. False when it could not. */
  const save = async (): Promise<boolean> => !on || attempt(write)

  async function attempt(work: () => Promise<void>): Promise<boolean> {
    let saved = true
    // Also before the next message, as it takes a checkpoint of the tree.
    await ending.holding(async () => {
      try {
        await work()
        failure = undefined
      } catch (error) {
        saved = false
        const why = formatError(error)
        const same = why.replace(NAMED, '…')
        if (same !== failure) print(`\nThe conversation was not saved: ${cleanLines(why)}\nIt goes on.`)
        failure = same
      }
    })
    return saved
  }

  /** Those saved, saying which files cannot be read. */
  async function listed() {
    const found = await store.list()
    if (found.broken.length > 0) print(`\nThese files are broken or of another version, and are left as they are:\n${found.broken.map((path) => `  ${visible(path)}`).join('\n')}`)
    return found
  }

  type Listed = Awaited<ReturnType<typeof listed>>

  /** Takes a saved conversation in the place of the one in course, whole or not at all. */
  async function restore({ id, title, savedAt }: Listed['saved'][number]): Promise<void> {
    const held = await store.read(id)
    const { body } = held
    const messages = body.conversation
    try {
      createTodoList().restore(body.todo)
    } catch (error) {
      throw new XsidianError(`The saved conversation cannot be opened, as its tasks are not right: ${clean((error as Error).message)}`)
    }
    const apply = await chat.restoring(body.chat, hash)
    // Tried on the conversation in use, which is left as it was when they cannot be read.
    const before = conversation.save()
    if (messages) conversation.restore(messages)
    try {
      chat.reset()
    } catch (error) {
      if (messages) conversation.restore(before ?? { ...messages, messages: [], used: 0 })
      throw error
    }
    // Nothing from here to the lines below can fail, so it is not left half taken.
    if (messages) conversation.restore(messages)
    todo().restore(body.todo)
    const { moved, elsewhere } = apply()
    const note = endedNote(body.ended, jobs.running().map((job) => job.command))
    if (note) chat.tell(note)
    held.take()
    front.forgetAgents()

    const now = model()
    print(
      `\n${formatReopened({
        title,
        savedAt,
        said: body.chat.words.said.slice(-3),
        answer: messages && lastAnswer(messages.messages),
        tasks: todo().open(),
        moved,
        elsewhere,
        model: messages && messages.model !== now ? { saved: messages.model, now } : undefined,
        lost: body.ended.unread,
        held: await chat.held(),
      })}`,
    )
    print(formatContext(conversation.context()))
  }

  const nothing = ({ broken }: Listed, otherwise: string) =>
    broken.length > 0 ? 'None of the saved conversations of this project can be read' : otherwise

  /** Goes on with the last one. False when there is none. */
  async function continueLast(found?: Listed): Promise<boolean> {
    const listing = found ?? (await listed())
    const [last] = listing.saved
    if (!last) {
      print(`\n${nothing(listing, 'No conversation of this project is saved yet')}, so this is a new one.`)
      return false
    }
    await restore(last)
    return true
  }

  const unreadBefore = (error: unknown) => print(`\nWhat was left to commit before could not be read: ${cleanLines(formatError(error))}`)

  return {
    save,

    /** Runs what changes the conversation, and saves it, however that ends. */
    async during<T>(run: () => Promise<T>): Promise<T> {
      try {
        return await run()
      } finally {
        await save()
      }
    },

    /** The next save is of another conversation. */
    startNew(): void {
      store.startNew()
    },

    /** `/continue`: one of those saved is opened or deleted. */
    async continueMenu(): Promise<void> {
      const listing = await listed()
      const { saved } = listing
      if (saved.length === 0) return print(`\n${nothing(listing, 'No conversation of this project is saved')}.`)
      const current = store.current()

      const id = await prompts.select<string>({
        message: 'Which saved conversation?',
        options: saved.map(({ id, title, savedAt }) => ({ value: id, label: upright(clean(title)), hint: `${formatWhen(savedAt)}${id === current ? ', this one' : ''}` })),
      })
      if (prompts.isCancel(id)) return
      const picked = saved.find((one) => one.id === id)!

      const action = await prompts.select<'open' | 'delete' | 'cancel'>({
        message: upright(clean(picked.title)),
        options: [
          { value: 'open', label: 'Open it' },
          { value: 'delete', label: 'Delete it' },
          { value: 'cancel', label: 'Cancel' },
        ],
        initialValue: 'open',
      })
      if (prompts.isCancel(action) || action === 'cancel') return

      if (action === 'delete') {
        const sure = await prompts.confirm({ message: `Delete “${upright(clean(picked.title))}”? It cannot be brought back.`, initialValue: false })
        if (prompts.isCancel(sure) || sure !== true) return
        // What /commit goes by is of the project, so it does not go with the file: it is written elsewhere first, with
        // saving off too, and nothing of what was said.
        const keep = async () => {
          await chat.inherit((await store.read(picked.id)).body.chat.changes, hash)
          await carry(picked.id)
        }
        if (!(await attempt(keep))) return print('\nNot deleted, as what /commit goes by would be lost with it.')
        await store.remove(picked.id)
        return print(picked.id === current && on ? '\nDeleted. This conversation goes on, and is saved again with your next message.' : '\nDeleted.')
      }

      if (picked.id === current) return print('\nThat is the conversation you are in.')
      const left = conversation.save() !== undefined
      if (!(await save())) {
        return print('\nNot opened, as the conversation you are in could not be saved, and opening another would lose it. /new forgets it.')
      }
      await restore(picked)
      if (left && !on) print('The one you were in was not saved, as saving is off.')
    },

    /**
     * As the screen opens. What `/commit` goes by is taken from the last one saved, whether it is gone on with or not
     * (`goOn`, of `--continue`). Nothing here stops the screen from opening.
     */
    async open(goOn: boolean): Promise<void> {
      let found: Listed | undefined
      try {
        found = await listed()
        const [last] = found.saved
        if (last) await chat.inherit((await store.read(last.id)).body.chat.changes, hash)
      } catch (error) {
        unreadBefore(error)
      }
      if (goOn) {
        try {
          if (await continueLast(found)) {
            const { files, held } = await chat.waiting()
            // What it would refuse is among the lines of the conversation.
            if (files.length > 0 && held === undefined) print(`\n${formatWaiting(files, false)}`)
            return
          }
        } catch (error) {
          print(`\n${formatError(error)}`)
        }
      }
      try {
        const { files, held } = await chat.waiting()
        if (files.length > 0) print(`\n${formatWaiting(files, held !== undefined)}`)
      } catch (error) {
        unreadBefore(error)
      }
    },

    /** `--continue`: the last one of this project. */
    continueLast,

    /** `/autosave`: applies at once, and for next time. */
    async autosave(to: string | undefined): Promise<void> {
      if (to === undefined) return print(`\n${formatSaving(on)}`)
      const word = to.toLowerCase()
      if (word !== 'on' && word !== 'off') throw new XsidianError('Write /autosave on or /autosave off, or /autosave alone to see which it is.')
      // Saved first: when that fails nothing has changed.
      await changeSettings(home, { saveConversations: word === 'on' ? undefined : false })
      on = word === 'on'
      if (!on) return print('\nConversations are not saved from now on. Those saved before stay: /continue opens or deletes them.')
      print(`\n${formatSaving(on)}`)
      await save()
    },

    /** Deletes what is no longer kept, without being waited for. */
    tidy(later: (text: string) => void): void {
      void store.tidy().catch((error: unknown) => later(`\nOld conversations could not be deleted: ${clean(error instanceof Error ? error.message : String(error))}`))
    },
  }
}

export type SavedSessions = ReturnType<typeof createSavedSession>
