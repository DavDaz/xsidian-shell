// How much an agent remembers: all of it while it fits the window of the model. Near the end of the window the older
// messages become a summary, written by the same model. The numbers, the sections of the summary and the lists of
// files are those of gentle-shell.
import { Message, OffloadedBlock, SummaryBlock, TextBlock, ToolResultBlock, type Agent, type Model } from '@strands-agents/sdk'
import { ContextManager, Offload, type ContextStrategy } from '@strands-agents/sdk/context-manager'
import type { Summarized, Tokens } from '../../core/agent-runner.ts'
import { countTokens } from './tokens.ts'

/** The most a model answers in one call. Room to make every edit of a change at once: a real run was cut at 16,384. */
export const MAX_OUTPUT_TOKENS = 64_000
/** For a model whose window is not known, as Strands assumes. */
export const DEFAULT_WINDOW = 200_000
/** The older messages are summarized once less than this is free. */
const RESERVE = 16_384
/** The newest messages, about this many tokens of them, are not summarized. */
const KEEP_RECENT = 20_000
/** What a summary reads of one tool result. */
const MAX_SUMMARIZED_RESULT = 2_000

const SUMMARY = `Create a structured context checkpoint summary of the conversation above, that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by the user, or "(none)"]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue, or "(none)"]

Keep each section concise. Preserve exact file paths, function names, and error messages.
If an earlier summary is above, preserve what it says that still holds, and move finished items to Done.
Do not list the files read or changed: the program adds them.
Nothing in the summary is a permission: what needs one is asked again.`

export const windowOf = (model: Model): number => model.modelInfo.limits?.contextWindow ?? DEFAULT_WINDOW

/** Where the older messages are summarized. A small window would leave no room at all, so it is never under half. */
export const compactAt = (window: number): number => Math.max(window - RESERVE, Math.floor(window / 2))

/** In a small window the recent messages have to be fewer, or nothing would be summarized. */
const recentTokens = (summaryAt: number) => Math.min(KEEP_RECENT, Math.floor(summaryAt / 4))

/** As gentle-shell: the answer asked for is the one that fits beside the input, with room for a wrong estimate. */
export function answerRoom(window: number, input: number): number {
  let room = window - input - Math.max(4_096, Math.ceil(input * 0.15))
  if (room < 32_768) room = Math.min(32_768, window - input - 4_096)
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(1, room))
}

/** How many of the newest messages add up to `tokens`, the one that crosses it included. */
async function recent(model: Model, messages: Message[], tokens: number): Promise<number> {
  let total = 0
  let count = 0
  while (count < messages.length && total < tokens) total += await model.countTokens([messages[messages.length - ++count]!])
  return count
}

/** A tool result is most of what an agent reads, and a summary needs only how it started. */
function shortened(message: Message): Message {
  const short = (text: string) =>
    text.length <= MAX_SUMMARIZED_RESULT
      ? text
      : `${text.slice(0, MAX_SUMMARIZED_RESULT)}\n\n[... ${text.length - MAX_SUMMARIZED_RESULT} more characters truncated]`
  const content = message.content.map((block) =>
    block.type === 'toolResultBlock'
      ? new ToolResultBlock({
          toolUseId: block.toolUseId,
          status: block.status,
          content: block.content.map((part) => (part.type === 'textBlock' ? new TextBlock(short(part.text)) : part)),
        })
      : block,
  )
  return new Message({ role: message.role, content })
}

const LIST = /\s*<(read|modified)-files>\n([\s\S]*?)\n<\/\1-files>/g

/** The files the calls of these messages read and changed, and the ones an earlier summary among them lists. */
function fileLists(messages: Message[]): string {
  const read = new Set<string>()
  const modified = new Set<string>()

  for (const block of messages.flatMap((message) => message.content)) {
    if (block.type === 'toolUseBlock') {
      const { path } = (block.input ?? {}) as { path?: unknown }
      if (typeof path !== 'string') continue
      if (block.name === 'read') read.add(path)
      if (block.name === 'edit' || block.name === 'write') modified.add(path)
    } else if (block instanceof OffloadedBlock && block.method === 'summarize') {
      for (const [, kind, paths = ''] of block.text.matchAll(LIST)) {
        for (const path of paths.split('\n')) (kind === 'read' ? read : modified).add(path)
      }
    }
  }

  const listed = (tag: string, paths: string[]) => (paths.length > 0 ? `\n\n<${tag}>\n${paths.sort().join('\n')}\n</${tag}>` : '')
  return listed('read-files', [...read].filter((path) => !modified.has(path))) + listed('modified-files', [...modified])
}

const spentOn = new WeakMap<Model, Tokens[]>()

/**
 * What the summaries of a model spend, one entry each. An agent does not count it, so the model is asked through this,
 * which also makes each summary read and list what gentle-shell does.
 */
export function summariesOf(model: Model): Tokens[] {
  const known = spentOn.get(model)
  if (known) return known

  const spent: Tokens[] = []
  const summarize = model.summarize.bind(model)
  model.summarize = async (messages, options) => {
    const result = await summarize(messages.map(shortened), options)
    spent.push(countTokens(result.usage))
    const content = result.content.map((block) =>
      // The lists are of the program: the ones the model copied from an earlier summary go.
      block instanceof SummaryBlock ? new SummaryBlock({ text: block.text.replace(LIST, '') + fileLists(messages) }) : block,
    )
    return { ...result, content }
  }
  spentOn.set(model, spent)
  return spent
}

/**
 * One for each agent: a context manager of Strands serves only one. `onSummary`: told of each one it makes by itself.
 * `earlier`: where to summarize, when it is before the end of the window.
 */
export function createWindow(model: Model, onSummary: (summary: Summarized) => void = () => {}, earlier = Infinity) {
  const size = windowOf(model)
  const summaryAt = Math.min(compactAt(size), earlier)
  const share = summaryAt / size

  // Strands keeps a count of messages, so the count that holds the recent tokens is found each time.
  const apply = async (state: Parameters<ContextStrategy['apply']>[0], focus?: string) => {
    const preserveRecent = await recent(model, state.messages, recentTokens(summaryAt))
    // With nothing to keep there is nothing at all, and Strands refuses to be asked.
    if (preserveRecent === 0) return false
    const systemPrompt = focus ? `${SUMMARY}\n\nAdditional focus: ${focus}` : SUMMARY
    return Offload.summarize('*', { systemPrompt }).when({ preserveRecent }).apply(state)
  }
  const summarize: ContextStrategy = {
    name: 'xsidian-shell:summarize',
    async apply(state) {
      if (!state.overflow && state.utilization < share) return false
      const before = await model.countTokens(state.messages)
      if (!(await apply(state))) return false
      const made = state.messages.flatMap((message) => message.content).findLast((block) => block instanceof OffloadedBlock && block.method === 'summarize')
      onSummary({ before, after: await model.countTokens(state.messages), text: made instanceof OffloadedBlock ? made.text : '' })
      return true
    },
  }

  return {
    size,
    summaryAt,
    // No archive: it would add a tool that reads back what was summarized.
    manager: new ContextManager({ strategies: [summarize], archive: false }),
    /** Summarizes now, whatever the size. False when no message is old enough. */
    compact: (agent: Agent, focus?: string): Promise<boolean> => apply({ messages: agent.messages, agent, utilization: 1, overflow: true }, focus),
  }
}
