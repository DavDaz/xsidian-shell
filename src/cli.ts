#!/usr/bin/env bun
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import { parseCommand, type Command } from './adapters/arguments.ts'
import { CONFIG_FILE, loadConfig, namesProvider, PHASES, resolveModel, type Config, type ModelFlags, type Phase } from './adapters/config.ts'
import { GitHistory } from './adapters/git-history.ts'
import { GitProject } from './adapters/git-project.ts'
import { GitWorkspace } from './adapters/git-workspace.ts'
import { chooseModel, listModels } from './adapters/models.ts'
import { createOpenFiles } from './adapters/open-files.ts'
import { installDependencies, installPackage, listPackages, removePackage, type Code } from './adapters/packages.ts'
import { createMeter, estimateCost } from './adapters/pricing.ts'
import { clean, cleanLines, formatBaseline, formatCall, formatChange, formatCodeWarning, formatCommit, formatContext, formatError, formatExtensions, formatFinal, formatHeader, formatInstalled, formatLarge, formatOffered, formatPackages, formatReply, formatReport, formatStep, formatTask, formatTokens, outputTail, visible } from './adapters/report.ts'
import { openProbe } from './adapters/probe.ts'
import { createStrandsConversation, createStrandsRunner, logWarningsTo, type SwitchableConversation } from './adapters/strands/agent.ts'
import type { Writer } from './adapters/strands/tools.ts'
import type { ModelEntry } from './adapters/catalog.ts'
import type { PiConversation } from './adapters/pi/conversation.ts'
import { createCodingTools } from './adapters/strands/coding-tools/index.ts'
import { createTodoList } from './adapters/strands/coding-tools/todo.ts'
import { createShell } from './adapters/shell.ts'
import { loadSettings, saveSettings } from './adapters/settings.ts'
import { offered, type Skill } from './adapters/skills.ts'
import { TaskDocuments } from './adapters/task-documents.ts'
import { saveFindings } from './adapters/task-store.ts'
import { consoleFront, createApprove, createAsk, createBlocked, createConfirm, createCorrect, createLeftovers, createNewCommand, createNext, createOffer, createPlanOffer, createQuestions, createRetry, createReview, type Front } from './adapters/terminal.ts'
import { createScreen, type Screen } from './adapters/tui/screen.ts'
import { completions, runSession } from './adapters/tui/session.ts'
import { createChat } from './core/chat.ts'
import { commitSmall } from './core/commit.ts'
import { runDoctor } from './core/doctor.ts'
import { runFlow } from './core/flow.ts'
import type { Actions, AgentRunner, ToolCall } from './core/agent-runner.ts'
import { XsidianError } from './core/errors.ts'
import type { Project, Shell } from './core/project.ts'
import { resumeLarge, startLarge, type LargeResult } from './core/large.ts'
import pkg from '../package.json'

const HELP = `xsidian-shell ${pkg.version}

Usage:
  xsidian-shell [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell "<request>" [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell resume [feature] [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell add npm:<package>[@version]
  xsidian-shell packages
  xsidian-shell remove <package>
  xsidian-shell doctor
  xsidian-shell --version

With no request it opens a screen with an agent that remembers the conversation: it
reads any file that holds no secrets, edits the project and runs commands. What it
changes is checked, and committed only when you write /commit. A task it could not
finish from your message and the diff alone is offered as a plan in tasks, as a
large change below. Esc stops it.
doctor checks Git, the configuration and the visible files. It does not call a model.
A request calls Bedrock: xsidian-shell sizes it, asks what only you can decide,
explores the code when needed and answers questions. Changes need a clean Git tree:
files are edited without asking. Commands run without asking too, but one that
deletes a folder or data, or publishes, asks first, and a destructive one, a Git
command that changes the repository or one that shows a file of secrets is blocked.
A small change is made directly and committed only if you say so, on a new branch
if you choose one. A large one is planned in
odd/tasks/<feature>.md, which you approve, then done task by task with one commit
each, on a new branch when you are on the default one. Commit hooks are not run.
When the last task of a feature with a risk is done, a separate agent reviews all it
changed against every requirement, and what it blocks gets a correction, if you
agree, and a second one if the same problem is still there, in a commit of its own.
A change with a high risk is also checked by a separate agent, which runs its own
probes in a temporary copy of the project. What it blocks gets a correction, if you
agree, and a second one if the same problem is still there; a change still blocked
is never committed by xsidian-shell. The tests it wrote are added to the project by
the worker.
resume continues the feature of the current branch, and can take the changes a
task left uncommitted. Between tasks and on resume you can change something: the
plan is rewritten and only the tasks it affects are done again. resume <feature>
also takes a change to a finished feature, on its branch. xsidian-shell never pushes.
What it explored is saved in .xsidian-shell/.
add installs the skills of a Pi package (pi.dev/packages) for all your projects, in
~/.xsidian-shell/packages: guides the agent of the screen, the planner and the
worker read when one fits; a screen already open does not see them. When a package
brings extensions, add asks before it saves its code and dependencies; no script of
theirs is run to install them. The screen runs the extensions, on the engine of Pi,
with all your permissions.
/model on the screen chooses the model of every agent, from those of Bedrock your
account offers and those the extensions add, and saves it in
~/.xsidian-shell/settings.json for every project, commands included. --model and
the configuration of a project come before it. With a model of an extension, as
claude-bridge/claude-opus-5-6, that extension runs inside every agent, the
reviewer included.
With skills installed, a command that would download a program and run it asks
first.
It sends data to your AWS account and spends its tokens.`

const loadExclusions = async (root: string) => (await loadConfig(root)).config.exclude

function openProject() {
  return GitProject.open(process.cwd(), loadExclusions)
}

async function doctor({ print }: Front): Promise<boolean> {
  const checks = await runDoctor({
    openProject,
    findConfig: async (root) => (await loadConfig(root)).path,
  })

  print(checks.map(({ name, ok, detail }) => `${ok ? '✓' : '✗'} ${name.padEnd(7)} ${detail}`).join('\n'))
  return checks.every((check) => check.ok)
}

const isInteractive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

/** What the installed packages give an agent, said as it is read. */
async function loadPackages(print: Front['print']) {
  const { packages, broken } = await listPackages(homedir())
  const skills = offered(packages.flatMap((one) => one.skills)).offered
  if (skills.length > 0 || broken.length > 0) print(formatOffered(skills, broken))
  const extensions = packages.flatMap(({ name, extensions }) => (extensions ? [{ name, folder: extensions }] : []))
  return { skills, extensions }
}

type Packages = Awaited<ReturnType<typeof loadPackages>>

/** Whether some step runs on what was chosen with /model. */
const usesSaved = (config: Config, flags: ModelFlags) => flags.saved !== undefined && PHASES.some((phase) => resolveModel(config, flags, phase).model === flags.saved)

/** A choice made with /model counts for the commands too, and it is said, as it may cost more than the usual one. */
function noteSaved(config: Config, flags: ModelFlags, print: Front['print']): void {
  if (usesSaved(config, flags)) print(`Model: ${clean(flags.saved!)}, chosen with /model.\n`)
}

const noPackage = (model: string) => `No installed package gives the model ${visible(model)}`

/** Whether what runs on Pi may have left something open, so the program has to be ended. */
let leftRunning = false

/** A saved model of a package that is gone is dropped, as the screen does. */
async function dropGoneModel(root: string, config: Config, flags: ModelFlags, front: Front, extensions: string[]) {
  const { saved } = flags
  if (!saved || !namesProvider(saved) || !usesSaved(config, flags)) return
  const { findPiModel } = await import('./adapters/pi/runner.ts')
  leftRunning = true
  await findPiModel({ ...resolveModel(config, { ...flags, picked: saved }, 'chat'), root, home: homedir(), extensions, ui: front }).catch((error: unknown) => {
    flags.saved = undefined
    front.print(`${formatError(error)}\nUsing ${clean(resolveModel(config, flags, 'chat').model)}.\n`)
  })
}

const putBack = (command: string) => `\nPut back ${CONFIG_FILE}, which this command changed: ${visible(command)}`

/** What an agent of a step is given, besides its model and the project. */
interface Given {
  writer?: Writer
  onToolCall?: (call: ToolCall) => void
  skills?: Skill[]
}

/** What a run that may write is made of. `known`: the packages, when the screen already read them. */
async function openRun(flags: ModelFlags, front: Front, known?: Packages) {
  const { print, prompts, interactive } = front
  const project = await openProject()
  const { config } = await loadConfig(project.root)
  const workspace = new GitWorkspace(project.root, loadExclusions)
  const packages = known ?? (await loadPackages(print))
  const { skills } = packages
  const extensions = packages.extensions.map((one) => one.folder)
  // The screen has checked it as it opened.
  if (!known) await dropGoneModel(project.root, config, flags, front, extensions)
  const shell = createShell(project.root, createApprove(project.root, interactive, prompts), {
    askDownloads: skills.length > 0,
    onRun: (command) => print(`\nRunning: ${visible(command)}`),
    onBlocked: (command, reason) => print(`\nBlocked, not run (${reason}): ${visible(command)}`),
    onRestored: (command) => print(putBack(command)),
  })
  /** The agent of a step: on Strands, or on Pi when its model is one that a package adds. */
  const agent = (phase: Phase, read: Project, { writer, onToolCall, skills }: Given = {}): AgentRunner => {
    const options = resolveModel(config, flags, phase)
    if (!namesProvider(options.model)) return createStrandsRunner(options, read, undefined, writer, onToolCall, skills)
    return {
      // Loaded only when it is used, as it is large.
      run: async (request) => {
        const { createPiRunner } = await import('./adapters/pi/runner.ts')
        leftRunning = true
        return createPiRunner({ ...options, project: read, writer, onToolCall, skills, home: homedir(), extensions, ui: front }).run(request)
      },
    }
  }
  const runner = (phase: Phase) => agent(phase, project)
  // The planner and the worker may read skills. The reviewer may not, so no skill has a say in its judgment.
  const planner = agent('plan', project, { skills, onToolCall: (call) => call.name === 'read_skill' && print(formatCall(call)) })
  const worker = agent('work', project, { writer: { workspace, shell }, skills, onToolCall: (call) => print(formatCall(call)) })
  const reviewer = (read: Project, shell?: Shell) => agent('verify', read, { writer: shell && { shell }, onToolCall: (call) => print(formatCall(call)) })
  const onBlocked = (command: string, reason: string) => print(`\nBlocked, not run (${reason}): ${visible(command)}`)
  const verifier = {
    runner: reviewer(project),
    maxTurns: config.limits.verifyTurns,
    probeTurns: config.limits.probeTurns,
    probing: (from?: string) =>
      openProbe(project.root, {
        from,
        loadExclusions,
        approve: (root) => createApprove(root, interactive, prompts),
        onBlocked,
        onRun: (command) => print(`\nRunning in the copy: ${visible(command)}`),
        runner: reviewer,
      }),
  }
  const correct = createCorrect(interactive, prompts, print)
  const meter = createMeter((phase) => resolveModel(config, flags, phase).model)
  const onStep = (step: Parameters<typeof formatStep>[0]) => print(formatStep(step, meter.add(step.name, step.tokens)))

  const retry = createRetry(interactive, prompts, print)
  const newCommand = createNewCommand(interactive, prompts, print)
  const onBaseline = (checks: Parameters<typeof formatBaseline>[0]) => print(`\n${formatBaseline(checks)}\n`)

  const large = {
    project,
    planner,
    worker,
    workspace,
    shell,
    verifier,
    correct,
    history: new GitHistory(project.root),
    documents: new TaskDocuments(project.root),
    verify: config.verify,
    format: config.format,
    limits: config.limits,
    interactive,
    // The local date, as year-month-day.
    today: new Intl.DateTimeFormat('en-CA').format(new Date()),
    review: createReview(interactive, prompts, print),
    confirm: createConfirm(interactive, prompts),
    next: createNext(interactive, prompts),
    onChange: (lines: string[]) => print(`\n${formatChange(lines)}\n`),
    retry,
    leftovers: createLeftovers(interactive, prompts),
    blocked: createBlocked(interactive, prompts),
    newCommand,
    onBaseline,
    onStep,
    onTask: (...done: Parameters<typeof formatTask>) => print(`\n${formatTask(...done)}\n`),
    onFinal: (review: Parameters<typeof formatFinal>[0]) => print(`\n${formatFinal(review)}\n`),
  }

  return { project, config, interactive, workspace, shell, worker, runner, retry, newCommand, verifier, correct, meter, onStep, onBaseline, large }
}

const stopped = (large: LargeResult | undefined) => large?.status === 'failed' || large?.status === 'blocked'

async function request(text: string, flags: ModelFlags, front: Front): Promise<boolean> {
  const { print, prompts } = front
  const { project, config, interactive, workspace, shell, worker, runner, retry, newCommand, verifier, correct, meter, onStep, onBaseline, large } =
    await openRun(flags, front)
  noteSaved(config, flags, print)

  // Said before spending tokens. The flow checks again before it writes.
  if (interactive && (await new GitWorkspace(project.root, loadExclusions).changes()).length > 0) {
    print('Note: there are uncommitted changes, so this run will not change files.\n')
  }

  const result = await runFlow(
    {
      project,
      triager: runner('triage'),
      explorer: runner('explore'),
      limits: config.limits,
      writer: { worker, workspace, shell, verify: config.verify, format: config.format, retry, verifier, correct, interactive, newCommand, onBaseline },
      ask: createAsk(interactive, prompts),
      saveFindings: (findings) => saveFindings(project.root, findings),
      onStep,
      large: (input) => startLarge(large, input),
    },
    text,
  )

  print(`\n${formatReport(result)}`)
  print(`\nTokens:   ${formatTokens(result.tokens, meter.total())}`)
  if (result.findingsPath) print(`Findings: ${result.findingsPath}`)

  const committed =
    result.work && (await commitSmall({ history: large.history, offer: createOffer(interactive, prompts), confirm: large.confirm }, result.work, text))
  if (committed) print(`\n${formatCommit(committed)}`)

  const status = result.work?.status
  const bad = result.blocked || status === 'failed' || status === 'incomplete' || status === 'rejected' || stopped(result.large)
  return !bad && committed?.status !== 'failed'
}

/** `signal`: given by the screen, where Esc stops it. */
async function resume(feature: string | undefined, flags: ModelFlags, front: Front, signal?: AbortSignal, packages?: Packages): Promise<LargeResult> {
  const { config, large, meter } = await openRun(flags, front, packages)
  // The screen says it as it opens.
  if (!signal) noteSaved(config, flags, front.print)
  const result = await resumeLarge({ ...large, signal }, feature)

  front.print(`\n${formatLarge(result, signal !== undefined)}`)
  front.print(`\nTokens:   ${formatTokens(result.tokens, meter.total())}`)
  return result
}

/** The commands about packages. They need no project and call no model. */
async function packagesCommand(command: Extract<Command, { name: 'add' | 'packages' | 'remove' }>, { print, prompts, interactive }: Front) {
  const code: Code = {
    accept: async (found) => {
      print(formatCodeWarning(found))
      return createConfirm(interactive, prompts)('Save its code?', false)
    },
    dependencies: async (folder) => {
      print('Installing its dependencies…')
      await installDependencies(folder)
    },
  }

  if (command.name === 'add') print(formatInstalled(await installPackage(homedir(), command.source, fetch, code)))
  else if (command.name === 'remove') print(`Removed ${await removePackage(homedir(), command.source)}`)
  else print(formatPackages(await listPackages(homedir())))
}

/**
 * The agent that converses on the screen, with its tools. It lasts as long as the screen. It runs on Strands, or on Pi
 * when a package with extensions is installed, as they are written for it.
 */
async function openConversation(project: GitProject, config: Config, flags: ModelFlags, front: Screen, packages: Packages) {
  const { skills, extensions } = packages
  const { print, prompts } = front
  // Started on the usual model, and then moved to the saved one, which may be gone.
  const usual = resolveModel(config, { ...flags, saved: undefined }, 'chat')
  const options = usual
  const files = createOpenFiles(project.root, loadExclusions)
  const workspace = new GitWorkspace(project.root, loadExclusions)
  const shell = createShell(project.root, createApprove(project.root, true, prompts), {
    askDownloads: skills.length > 0,
    onBlocked: (command, reason) => print(`\nBlocked, not run (${reason}): ${visible(command)}`),
  })
  const ask = createQuestions(prompts, (question, answer) => chat.answered(question, answer))
  let todo = createTodoList()
  // Called again when the conversation is forgotten, so the list of tasks goes with it.
  const tools = (actions: Actions) => {
    todo = createTodoList((list) => print(`\nTasks:\n${cleanLines(list)}`))
    return createCodingTools({ files, workspace, shell, ask, todo, skills }, actions)
  }
  const onToolCall = (call: ToolCall) => print(formatCall(call))

  let conversation: SwitchableConversation
  let close = async () => {}
  let offered = async (): Promise<ModelEntry[]> => []
  let added: Pick<PiConversation, 'commands' | 'runCommand' | 'shortcuts'> = { commands: () => [], runCommand: async () => {}, shortcuts: () => [] }
  if (extensions.length === 0) conversation = createStrandsConversation(options, tools, undefined, onToolCall, skills)
  else {
    // Loaded only when there is an extension, as it is large.
    const { createPiConversation } = await import('./adapters/pi/conversation.ts')
    const pi = await createPiConversation({
      ...options,
      root: project.root,
      home: homedir(),
      extensions: extensions.map((one) => one.folder),
      tools,
      ui: front,
      stage: front,
      onToolCall,
      onSend: (text) => front.send(text),
      skills,
    })
    print(formatExtensions(extensions.map((one) => one.name), pi.problems))
    conversation = pi
    close = () => pi.close()
    offered = () => pi.offered()
    added = pi
  }
  const goToSaved = async () => {
    const saved = resolveModel(config, flags, 'chat')
    if (saved.model === usual.model) return
    // Strands would take any name, and fail only at the first message.
    if (extensions.length === 0 && namesProvider(saved.model)) throw new XsidianError(noPackage(saved.model))
    await conversation.use(saved)
  }
  await goToSaved().catch((error: unknown) => {
    flags.saved = undefined
    print(`\n${formatError(error)}\nUsing ${clean(usual.model)}.`)
  })
  const chat = createChat({ conversation, project, workspace, history: new GitHistory(project.root), tasks: () => todo.open() })

  return { chat, conversation, packages, offered, added, close }
}

type Open = Awaited<ReturnType<typeof openConversation>>

/** A command of an extension. Esc stops waiting for it: nothing can stop its code. */
async function runExtensionCommand(added: Open['added'], name: string, args: string, front: Screen): Promise<void> {
  await front.interruptible((signal) => {
    const stopped = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => {
        front.print(`\nNo longer waiting for /${clean(name)}, which may go on by itself.`)
        resolve()
      })
    })
    return Promise.race([added.runCommand(name, args), stopped])
  })
}

/** `/model`: chooses one, moves the conversation to it and saves it for next time. */
async function changeModel(query: string | undefined, { conversation, offered }: Open, config: Config, flags: ModelFlags, { print, prompts }: Screen) {
  const current = () => resolveModel(config, flags, 'chat')
  const picked = await chooseModel(query, current().model, {
    list: async () => listModels(current(), await offered(), print),
    pick: prompts.pick,
    isCancel: prompts.isCancel,
    print,
  })
  if (picked === undefined) return print('\nThe model stays.')

  const chosen = picked === 'default' ? undefined : picked
  await conversation.use(resolveModel(config, { ...flags, picked: chosen, saved: chosen }, 'chat'))
  Object.assign(flags, { picked: chosen, saved: chosen })
  await saveSettings(homedir(), chosen ? { model: chosen } : {})

  if (!chosen) return print(`\nModel: ${clean(current().model)}, as without /model.`)
  print(`\nModel: ${clean(chosen)}. Every agent uses it.`)
  if (namesProvider(chosen)) print('Its extension runs inside every one of them, the reviewer included.')
  if (PHASES.some((phase) => config.models[phase])) print('The configuration of this project names models: they are used again the next time you open it.')
}

/** Extensions write to the console, which would break the screen. Gives back what puts it as it was. */
function consoleTo(print: Front['print']): () => void {
  const real = { ...console }
  const line = (...parts: unknown[]) => print(clean(parts.map(String).join(' ')))
  Object.assign(console, { log: line, info: line, warn: line, error: line, debug: () => {} })
  return () => void Object.assign(console, real)
}

/** One message of the conversation, checked with the configuration as it is now. */
async function converse({ chat, conversation, packages }: Open, text: string, flags: ModelFlags, front: Screen) {
  const { print } = front
  const { config, large, verifier, correct, newCommand, onBaseline, onStep, meter } = await openRun(flags, front, packages)

  const reply = await front.interruptible((signal) =>
    chat.say(
      text,
      {
        shell: large.shell,
        verify: config.verify,
        format: config.format,
        maxTurns: config.limits.chatTurns,
        // Not asked: the person stops it with Esc.
        retry: async ({ command, output }) => {
          print(`\nFailed: ${clean(command)}\n${outputTail(output ?? '')}\nTrying to fix it. Esc stops.`)
          return true
        },
        verifier,
        correct,
        newCommand,
        onBaseline,
        onStep,
        offerPlan: createPlanOffer(front.prompts, print, front.say),
        large: (input, signal) => startLarge({ ...large, signal }, input),
      },
      signal,
    ),
  )

  if (reply.large) print(`\n${formatLarge(reply.large, true)}`)
  else if (reply.left) print('\nLeft as it is. Nothing was changed.')
  else {
    if (reply.summary.trim()) front.say(reply.summary)
    const checked = formatReply(reply)
    if (checked) print(`\n${checked}`)
  }
  print(`\nTokens:   ${formatTokens(reply.tokens, meter.total())}`)
  print(formatContext(conversation.context()))
}

/** Stays open for one message after another. */
async function screen(flags: ModelFlags) {
  // Before the screen opens: outside a repository, or with a broken configuration, there is nothing to do in it.
  const project = await openProject()
  const { config } = await loadConfig(project.root)
  const front = createScreen()
  logWarningsTo(front.print)
  const restoreConsole = consoleTo(front.print)
  let close = async () => {}

  try {
    front.print(formatHeader(pkg.version, project.root, homedir(), PHASES.map((phase) => resolveModel(config, flags, phase).model)))
    // Read once: a package added while the screen is open counts from the next time.
    const packages = await loadPackages(front.print)
    // What an extension starts may keep the program from ending on its own.
    leftRunning ||= packages.extensions.length > 0
    const open = await openConversation(project, config, flags, front, packages)
    close = open.close
    const { chat, conversation } = open
    const { print, prompts } = front
    front.complete(() => completions(open.added.commands()))
    front.shortcuts(() => open.added.shortcuts())

    await runSession(front, {
      say: (text) => converse(open, text, flags, front),
      commit: async () => {
        const committed = await chat.commit({ offer: createOffer(true, prompts), confirm: createConfirm(true, prompts) })
        print(`\n${formatCommit(committed)}`)
      },
      compact: async (focus) => {
        const spent = await conversation.compact(focus)
        if (!spent) return print('\nNothing old enough to summarize.')
        const cost = estimateCost(spent, resolveModel(config, flags, 'chat').model)
        print(`\nSummarized.\nTokens:   ${formatTokens(spent, cost)}\n${formatContext(conversation.context())}`)
      },
      reset: () => {
        chat.reset()
        front.drop()
      },
      model: (query) => changeModel(query, open, config, flags, front),
      resume: (feature) => chat.large(() => front.interruptible((signal) => resume(feature, flags, front, signal, open.packages))),
      doctor: () => doctor(front),
      commands: () => open.added.commands(),
      command: (name, args) => runExtensionCommand(open.added, name, args, front),
      shortcuts: () => front.usableShortcuts(),
    })
  } finally {
    await close()
    await front.close()
    restoreConsole()
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: 'string' },
      region: { type: 'string' },
      profile: { type: 'string' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const command = parseCommand(positionals)

  if (values.version) return console.log(pkg.version)
  // Without a terminal there is no screen to open.
  if (values.help || (command.name === 'screen' && !isInteractive())) return console.log(HELP)
  // With what was chosen with /model, which only the commands that call a model need.
  const flags = async (): Promise<ModelFlags> => ({ ...values, saved: (await loadSettings(homedir())).model })
  if (command.name === 'screen') return screen(await flags())
  if (command.name === 'add' || command.name === 'packages' || command.name === 'remove') return packagesCommand(command, consoleFront())
  if (command.name !== 'unknown') {
    const front = consoleFront()
    const ok =
      command.name === 'doctor'
        ? await doctor(front)
        : command.name === 'request'
          ? await request(command.request, await flags(), front)
          : !stopped(await resume(command.feature, await flags(), front))
    if (!ok) process.exitCode = 1
    return
  }

  console.error(`Unknown command: ${command.input}\nA request goes in quotes: xsidian-shell "add a budgets screen"\n\n${HELP}`)
  process.exitCode = 1
}

main()
  .catch((error: unknown) => {
    console.error(formatError(error))
    process.exitCode = 1
  })
  .finally(() => {
    if (leftRunning) process.exit()
  })
