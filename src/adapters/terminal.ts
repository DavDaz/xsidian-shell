// Questions to the person at the terminal.
import * as clack from '@clack/prompts'
import type { RunWatch } from '../core/agent-runner.ts'
import type { ChatRun, PlanChoice } from '../core/chat.ts'
import type { Choice, CommitDependencies } from '../core/commit.ts'
import type { BlockedChoice, Decision, LargeDependencies, Next } from '../core/large.ts'
import type { Question } from '../core/schemas.ts'
import { followed, type Phase } from './config.ts'
import type { Answer, Ask } from './strands/coding-tools/ask.ts'
import { holdsKey, KEY_NOT_TAKEN } from './bedrock-auth.ts'
import { blockers, clean, cleanLines, formatCall, outputTail, visible } from './report.ts'
import { outsidePaths, type Approval } from './shell.ts'

export type Prompts = Pick<typeof clack, 'select' | 'text' | 'isCancel'>
export type ApprovePrompts = Pick<typeof clack, 'confirm' | 'isCancel'>
export type CommandPrompts = Pick<typeof clack, 'confirm' | 'select' | 'isCancel'>
export type ReviewPrompts = Pick<typeof clack, 'select' | 'text' | 'isCancel'>

/** Where a run is shown and where the person answers. */
export interface Front {
  print(text: string): void
  prompts: Pick<typeof clack, 'select' | 'text' | 'password' | 'confirm' | 'isCancel'>
  /** Whether the person can be asked. */
  interactive: boolean
  /** Whether what each agent spent is shown with what it did, so no line of its own says it. */
  windowed?: boolean
  /** Shows what one run of an agent does, as it does it. `about`: what it works on. */
  watch(phase: Phase, model: string, about?: string): RunWatch
  /** Leaves the terminal to another program, which the person uses, until `use` ends. */
  lend<T>(use: () => Promise<T>): Promise<T>
}

/** The ordinary text field shows what is in it, so it does not take a key. */
function textField(prompts: Pick<typeof clack, 'text'>, { validate, ...question }: Parameters<typeof clack.text>[0]) {
  return prompts.text({
    ...question,
    validate: (value) => (holdsKey(value ?? '') ? KEY_NOT_TAKEN : typeof validate === 'function' ? validate(value) : undefined),
  })
}

/** On the plain terminal a run shows the tools it uses: all of them for who writes, reviews or judges, its skills for the planner. */
export function consoleWatch(print: Front['print'], phase: Phase): RunWatch {
  return {
    text: () => {},
    call: (call) => {
      if (phase === 'work' || phase === 'verify' || followed(phase) || (phase === 'plan' && call.name === 'read_skill')) print(formatCall(call))
    },
    result: () => {},
    end: () => {},
  }
}

/** The plain terminal, where each question is asked on its own. */
export function consoleFront(): Front {
  const print = (text: string) => console.log(text)
  return { print, prompts: clack, interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY), watch: (phase) => consoleWatch(print, phase), lend: (use) => use() }
}

/** Gives no answer, instead of waiting forever, when nobody can be asked. */
export function createAsk(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: Prompts = clack,
): (question: Question) => Promise<string | undefined> {
  return async ({ question, options, recommended }) => {
    if (!interactive) return undefined

    const message = clean(question)
    const answer =
      options.length > 0
        ? await prompts.select<string>({
            message,
            options: options.map((value, index) => ({
              value,
              label: clean(value),
              ...(index + 1 === (recommended ?? 1) ? { hint: 'recommended' } : {}),
            })),
            initialValue: options[(recommended ?? 1) - 1],
          })
        : await textField(prompts, { message, validate: (value) => (value?.trim() ? undefined : 'Write an answer') })

    return prompts.isCancel(answer) ? undefined : String(answer).trim()
  }
}

export type QuestionPrompts = Pick<typeof clack, 'select' | 'multiselect' | 'text' | 'isCancel'>

/** The choice that lets the person answer in their own words. No option can have its value. */
const TYPED = -1

/**
 * The questions of the agent of the screen. What it wrote is cleaned to be shown, and what it is told keeps its own
 * words. `answered` is given each answer as it was shown.
 */
export function createQuestions(prompts: QuestionPrompts, answered: (question: string, answer: string) => void): Ask {
  const write = async (message: string): Promise<string | undefined> => {
    const typed = await textField(prompts, { message, validate: (value) => (value?.trim() ? undefined : 'Write an answer') })
    return prompts.isCancel(typed) ? undefined : String(typed).trim()
  }

  return async (questions) => {
    const answers: Answer[] = []
    for (const { question, options, multiSelect } of questions) {
      const message = clean(question)
      const choices = [
        ...options.map(({ label, description }, value) => ({ value, label: clean(label), hint: clean(description) })),
        { value: TYPED, label: 'Type something.' },
      ]

      const picked = multiSelect
        ? await prompts.multiselect<number>({ message, options: choices })
        : await prompts.select<number>({ message, options: choices })
      if (prompts.isCancel(picked)) return undefined

      const indexes = ([] as number[]).concat(picked as number | number[])
      const selected = indexes.filter((index) => index !== TYPED).map((index) => options[index]!.label)
      const typed = indexes.includes(TYPED) ? await write(message) : undefined
      if (indexes.includes(TYPED) && typed === undefined) return undefined

      answers.push({ selected, ...(typed === undefined ? {} : { typed }) })
      answered(message, [...selected.map(clean), ...(typed === undefined ? [] : [typed])].join(', '))
    }
    return answers
  }
}

/** Says no when nobody can be asked. The default answer is always no. */
export function createApprove(
  root: string,
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ApprovePrompts & Partial<CommandPrompts> = clack,
): (command: string, remembered?: boolean) => Promise<Approval> {
  return async (command, remembered = false) => {
    if (!interactive) return 'no'

    const outside = outsidePaths(root, command)
    const warning = outside.length > 0 ? `\nWarning: it names paths outside the project: ${visible(outside.join(', '))}` : ''
    const message = `Run this command?\n${visible(command)}${warning}`

    // One that leaves the project is asked about every time.
    if (remembered && outside.length === 0) {
      const choice = await prompts.select!<Approval>({
        message,
        options: [
          { value: 'no', label: 'No' },
          { value: 'once', label: 'Yes' },
          { value: 'run', label: 'Yes, for the whole run', hint: 'not asked again until this request ends' },
        ],
        initialValue: 'no',
      })
      return prompts.isCancel(choice) ? 'no' : choice
    }

    const answer = await prompts.confirm({ message, initialValue: false })
    return !prompts.isCancel(answer) && answer === true ? 'once' : 'no'
  }
}

/** A yes or no about the work itself. Says no when nobody can be asked. */
export function createConfirm(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ApprovePrompts = clack,
): LargeDependencies['confirm'] {
  return async (question, defaultYes) => {
    if (!interactive) return false

    const answer = await prompts.confirm({ message: clean(question), initialValue: defaultYes })
    return !prompts.isCancel(answer) && answer === true
  }
}

/** What should change, in the words of the person. Undefined when they cancel. */
async function askChange(prompts: Pick<ReviewPrompts, 'text' | 'isCancel'>): Promise<string | undefined> {
  const comment = await textField(prompts, { message: 'What should change?', validate: (value) => (value?.trim() ? undefined : 'Write what to change') })
  return prompts.isCancel(comment) ? undefined : String(comment).trim()
}

/** Shows the feature document and takes the decision on it. */
export function createReview(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ReviewPrompts = clack,
  print: (text: string) => void = console.log,
): LargeDependencies['review'] {
  return async ({ path, text, canChange }): Promise<Decision> => {
    if (!interactive) return { kind: 'stop' }

    print(`\n${cleanLines(text)}`)
    const choice = await prompts.select<Decision['kind']>({
      message: `Approve ${clean(path)}? You can edit the file before answering.`,
      options: [
        { value: 'approve', label: 'Approve', hint: 'commit it and start' },
        ...(canChange ? [{ value: 'change' as const, label: 'Change it', hint: 'say what, and it is planned again' }] : []),
        { value: 'stop', label: 'Not now', hint: 'keep the file and leave' },
      ],
      initialValue: 'approve',
    })
    if (prompts.isCancel(choice) || choice === 'stop') return { kind: 'stop' }
    if (choice === 'approve') return { kind: 'approve' }

    const comment = await askChange(prompts)
    return comment === undefined ? { kind: 'stop' } : { kind: 'change', comment }
  }
}

/** Shows what the agent found too large to do in one go and asks how to go on. A plan needs a clean tree. */
export function createPlanOffer(
  prompts: Pick<ReviewPrompts, 'select' | 'isCancel'>,
  print: (text: string) => void,
  /** Shows what the agent answered. */
  say: (text: string) => void,
): ChatRun['offerPlan'] {
  return async (reply, uncommitted) => {
    const blocked = uncommitted.length > 0
    say(reply)
    if (blocked) {
      print(`\nThere are uncommitted changes (${uncommitted.map(clean).join(', ')}), so no plan can start. For one, commit them (/commit for what xsidian-shell changed) or discard them, and ask again.`)
    }

    const choice = await prompts.select<PlanChoice>({
      message: 'This is a large task. How should it be done?',
      options: [
        ...(blocked ? [] : [{ value: 'plan' as const, label: 'Plan it in tasks', hint: 'you approve the plan; one commit each' }]),
        { value: 'here', label: 'Do it here, without a plan' },
        { value: 'leave', label: 'Leave it', hint: 'nothing is changed' },
      ],
      initialValue: blocked ? 'leave' : 'plan',
    })
    return prompts.isCancel(choice) ? 'leave' : choice
  }
}

/** Asks how to go on with a feature: to the next task, or with a change. Stops when nobody can be asked. */
export function createNext(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ReviewPrompts = clack,
): LargeDependencies['next'] {
  return async (feature, task) => {
    if (!interactive) return { kind: 'stop' }

    const change = { value: 'change' as const, label: 'Change something', hint: 'say what; the plan is rewritten, which spends tokens' }
    const choice = await prompts.select<Next['kind']>({
      message: task ? `Continue with ${task.id}: ${clean(task.title)}?` : `${clean(feature)} is finished.`,
      options: task
        ? [{ value: 'continue', label: 'Continue' }, change, { value: 'stop', label: 'Stop here', hint: 'resume later' }]
        : [{ value: 'stop', label: 'Leave it as it is' }, change],
      initialValue: task ? 'continue' : 'stop',
    })
    if (prompts.isCancel(choice) || choice === 'stop') return { kind: 'stop' }
    if (choice === 'continue') return { kind: 'continue' }

    const comment = await askChange(prompts)
    return comment === undefined ? { kind: 'stop' } : { kind: 'change', comment }
  }
}

/** Asks what to do with the changes resume found. Stops, touching nothing, when nobody can be asked. */
export function createLeftovers(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: Pick<ReviewPrompts, 'select' | 'isCancel'> = clack,
): LargeDependencies['leftovers'] {
  return async (task, files, reviewed, checks) => {
    if (!interactive) return 'stop'

    const listed = files.map((file) => `- ${clean(file)}`).join('\n')
    const choice = await prompts.select<'check' | 'continue' | 'stop'>({
      message: `These files are not committed:\n${listed}\nAre they the work of ${task.id}: ${clean(task.title)}?`,
      options: [
        { value: 'check', label: checks ? 'Yes, check and commit them' : 'Yes, commit them unchecked', hint: reviewed ? 'then a review, which spends tokens' : 'no model' },
        { value: 'continue', label: 'Yes, let the worker finish', hint: 'spends tokens' },
        { value: 'stop', label: 'No, stop here', hint: 'touches nothing' },
      ],
      initialValue: 'stop',
    })
    return prompts.isCancel(choice) ? 'stop' : choice
  }
}

/** Asks what to do with a task the document marks blocked. Stops when nobody can be asked. */
export function createBlocked(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: Pick<ReviewPrompts, 'select' | 'isCancel'> = clack,
): LargeDependencies['blocked'] {
  return async (task, next) => {
    if (!interactive) return 'stop'

    const note = task.note ? `: ${clean(task.note)}` : '.'
    const choice = await prompts.select<BlockedChoice>({
      message: `${task.id}: ${clean(task.title)}\nIt is blocked${note}\nWhat now?`,
      options: [
        { value: 'start', label: 'That is settled, do it' },
        ...(next ? [{ value: 'skip' as const, label: `Leave it blocked, go on with ${next.id}`, hint: clean(next.title) }] : []),
        { value: 'stop', label: 'Stop here', hint: 'touches nothing' },
      ],
      initialValue: 'stop',
    })
    return prompts.isCancel(choice) ? 'stop' : choice
  }
}

/** Shows how a check failed and asks whether to spend another attempt on it. */
export function createRetry(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ApprovePrompts = clack,
  print: (text: string) => void = console.log,
): LargeDependencies['retry'] {
  return async ({ command, output }) => {
    if (!interactive) return false

    print(`\nFailed: ${clean(command)}\n${outputTail(output ?? '')}`)
    const answer = await prompts.confirm({ message: 'Let the worker try to fix it?', initialValue: true })
    return !prompts.isCancel(answer) && answer === true
  }
}

/** Shows why a check fails before any change and asks for the command to run instead. */
export function createNewCommand(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: Pick<ReviewPrompts, 'text' | 'isCancel'> = clack,
  print: (text: string) => void = console.log,
): LargeDependencies['newCommand'] {
  return async ({ command, output, unstartable }) => {
    if (!interactive) return undefined

    const how = unstartable ? 'Could not start' : 'Already fails, before any change'
    print(`\n${how}: ${clean(command)}\n${outputTail(output)}`)
    const answer = await textField(prompts, { message: 'Command to run instead? The same one runs it again; leave it empty to keep it.' })
    return prompts.isCancel(answer) ? undefined : String(answer ?? '').trim() || undefined
  }
}

/** Shows what the review blocks and asks whether to spend a correction on it. */
export function createCorrect(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: ApprovePrompts = clack,
  print: (text: string) => void = console.log,
): LargeDependencies['correct'] {
  return async (verdict) => {
    if (!interactive) return false

    print(`\nThe review blocks this change:\n${blockers(verdict).join('\n')}`)
    const answer = await prompts.confirm({ message: 'Let the worker correct it? If the same problem is still there, it tries once more.', initialValue: true })
    return !prompts.isCancel(answer) && answer === true
  }
}

/** Asks whether and where to commit a small change. Leaves it when nobody can be asked. */
export function createOffer(
  interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  prompts: Pick<ReviewPrompts, 'select' | 'text' | 'isCancel'> = clack,
): CommitDependencies['offer'] {
  return async ({ message, current, branch, initial, doubt }) => {
    if (!interactive) return { kind: 'leave' }

    const choice = await prompts.select<Choice['kind']>({
      message: `${doubt ? `${doubt} ` : ''}Commit this change?\n${clean(message)}`,
      options: [
        ...(branch ? [{ value: 'branch' as const, label: `Yes, on a new branch: ${branch}` }] : []),
        ...(current ? [{ value: 'here' as const, label: `Yes, on ${clean(current)}` }] : []),
        { value: 'message', label: 'Change the message' },
        { value: 'leave', label: 'No', hint: 'the changes stay in the tree' },
      ],
      initialValue: initial,
    })
    if (prompts.isCancel(choice)) return { kind: 'leave' }
    if (choice !== 'message') return { kind: choice }

    const typed = await textField(prompts, {
      message: 'Commit message',
      initialValue: message,
      validate: (value) => (value?.trim() ? undefined : 'Write a message'),
    })
    return { kind: 'message', message: prompts.isCancel(typed) ? message : String(typed).trim() }
  }
}
