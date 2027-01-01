#!/usr/bin/env bun
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import { parseCommand, type Command } from './adapters/arguments.ts'
import { holdsKey, KEY_NOT_TAKEN } from './adapters/bedrock-auth.ts'
import { compactAtOf, CONFIG_FILE, defaultConfig, followed, loadConfig, namesProvider, PHASES, readCompactAt, resolveModel, type Config, type ModelFlags, type Phase } from './adapters/config.ts'
import { loadKey, type SavedKey } from './adapters/credentials.ts'
import { GitHistory } from './adapters/git-history.ts'
import { GitProject } from './adapters/git-project.ts'
import { GitWorkspace } from './adapters/git-workspace.ts'
import { loadExtensions, modelOptions, modelsOf, sentEffort, type Loaded } from './adapters/extensions.ts'
import { createJobs } from './adapters/jobs.ts'
import { createAwsLogin } from './adapters/aws-login.ts'
import { credentialInUse, login, logout, type LoginDependencies } from './adapters/login.ts'
import { checkKey, chooseModel, listModels, readiness } from './adapters/models.ts'
import { createOpenFiles } from './adapters/open-files.ts'
import { installDependencies, installPackage, listPackages, newerVersions, removePackage, updatePackages, type Code, type InstalledPackage } from './adapters/packages.ts'
import { createMeter, createSpending, estimateCost } from './adapters/pricing.ts'
import { profileActions, withoutGone } from './adapters/profile-session.ts'
import { loadProfiles } from './adapters/profiles.ts'
import { clean, cleanLines, formatBaseline, formatChange, formatCodeWarning, formatCommit, formatCompactAt, formatContext, formatError, formatExtensions, formatExtensionsSection, formatFinal, formatGoingOn, formatHeader, formatInstalled, formatJudgment, judgedLines, formatJobEnded, formatNotes, formatLarge, formatOffered, formatPackages, formatReply, formatReport, formatSaving, formatSkillsSection, formatStep, formatTask, formatTokens, formatUpdate, formatUpdatesSection, outputTail, visible } from './adapters/report.ts'
import { openProbe } from './adapters/probe.ts'
import { createEnding, createSavedSession, openSaved, type Ending } from './adapters/saved-session.ts'
import { createStrandsConversation, createStrandsRunner, logWarningsTo } from './adapters/strands/agent.ts'
import type { Writer } from './adapters/strands/tools.ts'
import type { Delegating } from './adapters/strands/coding-tools/delegate.ts'
import { createCodingTools } from './adapters/strands/coding-tools/index.ts'
import { createTodoList } from './adapters/strands/coding-tools/todo.ts'
import { createShell } from './adapters/shell.ts'
import { changeSettings, loadSettings } from './adapters/settings.ts'
import { offered, type Skill } from './adapters/skills.ts'
import { TaskDocuments } from './adapters/task-documents.ts'
import { saveFindings } from './adapters/task-store.ts'
import { consoleFront, createApprove, createAsk, createBlocked, createConfirm, createCorrect, createLeftovers, createNewCommand, createNext, createOffer, createPlanOffer, createQuestions, createRetry, createReview, type Front } from './adapters/terminal.ts'
import { shownJobs } from './adapters/tui/jobs.ts'
import { createProfilesView } from './adapters/tui/profiles.ts'
import { createScreen, type Screen } from './adapters/tui/screen.ts'
import { completions, runSession } from './adapters/tui/session.ts'
import { countRuns, formatStatus } from './adapters/tui/status.ts'
import { createBackground } from './core/background.ts'
import { XsidianError } from './core/errors.ts'
import { LENSES, REVIEW_PHASES, type Lens } from './core/schemas.ts'
import { createChat, type ChatRun } from './core/chat.ts'
import { commitSmall } from './core/commit.ts'
import { projectContext, projectNotes } from './core/context.ts'
import { runDoctor } from './core/doctor.ts'
import { judge } from './core/phases/judgment.ts'
import { runFlow } from './core/flow.ts'
import { addTokens, type Actions, type AgentRunner, type Tokens } from './core/agent-runner.ts'
import type { Project, Shell } from './core/project.ts'
import { resumeLarge, startLarge, type LargeResult } from './core/large.ts'
import pkg from '../package.json'

const HELP = `xsidian-shell ${pkg.version}

Usage:
  xsidian-shell [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell --continue [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell "<request>" [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell resume [feature] [--model <id>] [--region <region>] [--profile <profile>]
  xsidian-shell add npm:<package>[@version] | ./<folder>
  xsidian-shell packages
  xsidian-shell update --extensions | <package>
  xsidian-shell remove <package>
  xsidian-shell login [bedrock]
  xsidian-shell logout [bedrock]
  xsidian-shell doctor
  xsidian-shell --version

With no request it opens a screen with an agent that remembers the conversation: it
reads any file that holds no secrets, edits the project and runs commands. What it
changes is checked, and committed only when you write /commit. A task it could not
finish from your message and the diff alone is offered as a plan in tasks, as a
large change below. It may delegate to explorers, which only read, or to one worker.
It may leave explorers in the background while you converse: each report starts a turn
by itself, which spends tokens, once nothing is written or asked.
Esc stops it, not them: Alt+A and s stops one, and /new or leaving stops all.
The conversation is saved after each message, in ~/.xsidian-shell/conversations: in
clear, with what the agent read and what commands printed. --continue opens the last
one of this project, /continue lists them to open or delete one, and /new starts another.
Each is kept 30 days, and at most 20 for each project. /autosave off stops saving.
doctor checks Git, the configuration, the visible files and which credential would be
used. It does not call a model.
A message or an argument that holds what looks like a key of Amazon Bedrock is not
sent, shown or kept.
login signs in to your AWS account with the browser, by running aws login of the AWS
CLI, or asks for an API key of Amazon Bedrock in a field that hides it, checks it by
listing the models, which spends no tokens, and saves it in
~/.xsidian-shell/credentials.json, which only your user can read. No argument takes a
key. While it is saved it is used instead of AWS_BEARER_TOKEN_BEDROCK and the profile of
a project, though not over --profile. logout removes it. After either, it says whether
the model can be used or what is missing. /login and /logout do the same on the screen,
where /login also says whether you are logged in to Claude, or what it needs.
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
probes in a temporary copy of the project. It then chooses which lenses read it too:
risk, resilience, readability or reliability. What blocks is given to a refuter,
which tries to disprove it. What still blocks gets a correction, if you agree,
checked by a validator, and a second one if the same problem is still there; a
change still blocked is never committed by xsidian-shell. The tests the first agent
wrote are added to the project by the worker.
resume continues the feature of the current branch, and can take the changes a
task left uncommitted. Between tasks and on resume you can change something: the
plan is rewritten and only the tasks it affects are done again. resume <feature>
also takes a change to a finished feature, on its branch. xsidian-shell never pushes.
What it explored is saved in .xsidian-shell/.
add installs a package from npm, or from a folder while you write one, for all your
projects, in ~/.xsidian-shell/packages; packages lists them and remove deletes one.
The README says how to make one. A package can bring skills, those of a Pi package
(pi.dev/packages) included: guides the agent of the screen, the planner and the
worker read when one fits. It can also bring code that adds models, which it
declares in xsidian.extensions. add asks before it saves code: it runs with all your
permissions, past the checks of xsidian-shell. Without a terminal no code is saved.
A request, resume and the screen load it. No installation script is run, and a
screen already open does not see what is added.
As the screen opens it asks npm, without waiting, for newer versions of your packages,
and names them. update --extensions installs those of all, and update <package> of one:
it asks again before it saves code, and if you refuse, the version you had stays. One
added from a folder or at a fixed version is not updated.
/model on the screen chooses the model of the conversation, for this session, from
those of Bedrock your account offers and those of your packages, named
<provider>/<model>. What was said stays, the other agents keep theirs and nothing is
saved. /model default goes back.
/commands on the screen opens a menu with Models and profiles: the model and the effort
of each agent, kept as profiles in ~/.xsidian-shell/profiles.json for every project. s
saves a profile, u uses it in this session without saving, d makes it the default.
The default profile counts for requests and resume too. What /model picked, a profile
used in the session, --model and the configuration of a project come before it, in this
order. Effort is how much a model is asked to think: more of it spends more tokens, and
the default model, Ergo, takes none.
/autocompact 150k on the screen summarizes the conversation from that size, and saves
it in ~/.xsidian-shell/settings.json. off goes back to near the end of the window of
the model. From the next time you open it, compactAt in the configuration of a project
comes before both.
With skills installed, a command that would download a program and run it asks
first.
It sends data to your AWS account and spends its tokens. The model of a package
sends it wherever that package does.`

const takesNoKey = (name: string) => `${name} takes no key, as it would stay in the history of your shell: run xsidian-shell ${name} alone.`

const loadExclusions = async (root: string) => (await loadConfig(root)).config.exclude

function openProject() {
  return GitProject.open(process.cwd(), loadExclusions)
}

/** `used`: what says which credential a call would be made with. */
async function doctor({ print }: Front, used: () => Promise<ModelFlags>): Promise<boolean> {
  const checks = await runDoctor({
    openProject,
    findConfig: async (root) => (await loadConfig(root)).path,
    // A broken configuration is already a failed check of its own.
    findCredential: async (root) => credentialInUse(await used(), await loadConfig(root).then(({ config }) => config, defaultConfig)),
  })

  print(checks.map(({ name, ok, detail }) => `${ok ? '✓' : '✗'} ${name.padEnd(7)} ${detail}`).join('\n'))
  return checks.every((check) => check.ok)
}

const isInteractive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

/** Whether code of a package was run, which may have left something open, so the program has to be ended. */
let leftRunning = false

/** What a package left running may fail with nobody to handle it, which would end the program in the middle of a run. */
function sayUnhandled(print: Front['print']): void {
  const say = (error: unknown) => print(`\nAn error nobody handled, probably of a package: ${clean(error instanceof Error ? error.message : String(error))}`)
  process.on('unhandledRejection', say)
  process.on('uncaughtException', say)
}

/** How what the packages give is said: in lines by a request, under titles by the screen. */
const IN_LINES = { skills: formatOffered, extensions: formatExtensions }
const UNDER_TITLES = { skills: formatSkillsSection, extensions: formatExtensionsSection }

/**
 * What the installed packages give a run, said as it is read. Their code is run here, so only once. `printLater`: where
 * what they fail at afterwards is said.
 */
async function readPackages(print: Front['print'], printLater = print, format = IN_LINES): Promise<{ skills: Skill[]; loaded: Loaded; installed: InstalledPackage[] }> {
  const { packages, broken } = await listPackages(homedir())
  const skills = offered(packages.flatMap((one) => one.skills)).offered
  if (skills.length > 0 || broken.length > 0) print(format.skills(skills, broken))
  if (packages.some((one) => one.extensions)) {
    leftRunning = true
    sayUnhandled(printLater)
  }
  const loaded = await loadExtensions(homedir(), packages)
  if (loaded.names.length > 0 || loaded.problems.length > 0) print(format.extensions(loaded.names, loaded.problems))
  return { skills, loaded, installed: packages }
}

type Packages = Awaited<ReturnType<typeof readPackages>>

function dropGone(flags: ModelFlags, loaded: Loaded, print: Front['print']): void {
  if (flags.defaults) flags.defaults = withoutGone(flags.defaults, loaded, print)
  if (flags.used) flags.used = withoutGone(flags.used, loaded, print)
}

/** The default profile counts for the commands too, and what it changes is said, as it may cost more than the usual. */
function noteProfile(config: Config, flags: ModelFlags, loaded: Loaded, phases: readonly Phase[], print: Front['print']): void {
  const used = (given: ModelFlags, phase: Phase) => {
    const resolved = resolveModel(config, given, phase)
    const effort = sentEffort(loaded, resolved)
    return effort ? `${clean(resolved.model)} · ${effort}` : clean(resolved.model)
  }
  const changed = new Map<string, Phase[]>()
  for (const phase of phases) {
    const model = used(flags, phase)
    // One that runs as the one it follows is not worth a word.
    const other = followed(phase)
    if (other && model === used(flags, other)) continue
    if (model !== used({ ...flags, defaults: undefined }, phase)) changed.set(model, [...(changed.get(model) ?? []), phase])
  }
  if (!flags.defaults || changed.size === 0) return
  const each = [...changed].map(([model, of]) => `${model} for ${of.join(', ')}`)
  print(`Profile ${clean(flags.defaults.name)}, the default: ${each.join('; ')}.\n`)
}

const putBack = (command: string) => `\nPut back ${CONFIG_FILE}, which this command changed: ${visible(command)}`

/** What an agent of a step is given, besides its model and the project. */
interface Given {
  writer?: Writer
  skills?: Skill[]
}

/** What a run that may write is made of. `known`: the packages, when the screen already read them. */
async function openRun(flags: ModelFlags, front: Front, known?: Packages) {
  const { print, prompts, interactive } = front
  const project = await openProject()
  const { config } = await loadConfig(project.root)
  const workspace = new GitWorkspace(project.root, loadExclusions)
  const { skills, loaded } = known ?? (await readPackages(print))
  // The screen has done it as it opened.
  if (!known) dropGone(flags, loaded, print)
  const shell = createShell(project.root, createApprove(project.root, interactive, prompts), {
    askDownloads: skills.length > 0,
    onRun: (command) => print(`\nRunning: ${visible(command)}`),
    onBlocked: (command, reason) => print(`\nBlocked, not run (${reason}): ${visible(command)}`),
    onRestored: (command) => print(putBack(command)),
  })
  const agent = (phase: Phase, read: Project, { writer, skills }: Given = {}) => {
    const resolved = resolveModel(config, flags, phase)
    const watch = (request: { about?: string }) => front.watch(phase, resolved.model, request.about)
    return createStrandsRunner(modelOptions(loaded, resolved), read, undefined, writer, watch, skills)
  }
  const runner = (phase: Phase) => agent(phase, project)
  // The planner and the worker may read skills. The reviewer may not, so no skill has a say in its judgment.
  const planner = agent('plan', project, { skills })
  const worker = agent('work', project, { writer: { workspace, shell }, skills })
  const reviewer = (read: Project, shell?: Shell, phase: Phase = 'verify') => agent(phase, read, { writer: shell && { shell } })
  const onBlocked = (command: string, reason: string) => print(`\nBlocked, not run (${reason}): ${visible(command)}`)
  const verifier = {
    runner: reviewer(project),
    lenses: Object.fromEntries(LENSES.map((lens) => [lens, runner(`review-${lens}`)])) as Record<Lens, AgentRunner>,
    refuter: runner('review-refuter'),
    validator: runner('review-validator'),
    maxTurns: config.limits.verifyTurns,
    probeTurns: config.limits.probeTurns,
    probing: (from?: string, role?: 'validation') =>
      openProbe(project.root, {
        from,
        loadExclusions,
        approve: (root) => createApprove(root, interactive, prompts),
        onBlocked,
        onRun: (command) => print(`\nRunning in the copy: ${visible(command)}`),
        runner: (copy, shell) => reviewer(copy, shell, role === 'validation' ? 'review-validator' : 'verify'),
      }),
  }
  const judging = {
    judges: [runner('judge-a'), runner('judge-b')] as [AgentRunner, AgentRunner],
    fixer: agent('judge-fix', project, { writer: { workspace, shell }, skills }),
    judgeTurns: config.limits.verifyTurns,
  }
  const correct = createCorrect(interactive, prompts, print)
  const meter = createMeter((phase) => resolveModel(config, flags, phase).model)
  const onStep = (step: Parameters<typeof formatStep>[0]) => {
    // Added up also when no line says it.
    const cost = meter.add(step.name, step.tokens)
    if (!front.windowed || step.name === 'chat') print(formatStep(step, cost))
  }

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

  return { project, config, loaded, interactive, workspace, shell, worker, runner, judging, retry, newCommand, verifier, correct, meter, onStep, onBaseline, large }
}

const stopped = (large: LargeResult | undefined) => large?.status === 'failed' || large?.status === 'blocked'

async function request(text: string, flags: ModelFlags, front: Front): Promise<boolean> {
  const { print, prompts } = front
  const { project, config, loaded, interactive, workspace, shell, worker, runner, retry, newCommand, verifier, correct, meter, onStep, onBaseline, large } =
    await openRun(flags, front)
  noteProfile(config, flags, loaded, ['triage', 'explore', 'plan', 'work', 'verify', ...REVIEW_PHASES], print)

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
    result.work && (await commitSmall({ history: large.history, offer: createOffer(interactive, prompts), confirm: large.confirm }, result.work))
  if (committed) print(`\n${formatCommit(committed)}`)

  const status = result.work?.status
  const bad = result.blocked || status === 'failed' || status === 'incomplete' || status === 'rejected' || stopped(result.large)
  return !bad && committed?.status !== 'failed'
}

/** `signal`: given by the screen, where Esc stops it. */
async function resume(feature: string | undefined, flags: ModelFlags, front: Front, signal?: AbortSignal, packages?: Packages): Promise<LargeResult> {
  const { config, loaded, large, meter } = await openRun(flags, front, packages)
  // On the screen the models in use are those of its header and of the steps.
  if (!signal) noteProfile(config, flags, loaded, ['plan', 'work', 'verify', ...REVIEW_PHASES], front.print)
  const result = await resumeLarge({ ...large, signal }, feature)

  front.print(`\n${formatLarge(result, signal !== undefined)}`)
  front.print(`\nTokens:   ${formatTokens(result.tokens, meter.total())}`)
  return result
}

/** The commands about packages. They need no project and call no model. */
async function packagesCommand(command: Extract<Command, { name: 'add' | 'packages' | 'remove' | 'update' }>, { print, prompts, interactive }: Front) {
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

  if (command.name === 'add') print(formatInstalled(await installPackage(homedir(), command.source, undefined, code)))
  else if (command.name === 'remove') print(`Removed ${await removePackage(homedir(), command.source)}`)
  else if (command.name === 'update') {
    await updatePackages(homedir(), command.source, code, (update) => {
      if (update.status === 'failed') process.exitCode = 1
      print(formatUpdate(update))
    })
  } else print(formatPackages(await listPackages(homedir())))
}

/** A file of keys that cannot be read is said, and does not keep the program from going on. */
async function savedKey(print: Front['print']): Promise<SavedKey | undefined> {
  try {
    return await loadKey(homedir())
  } catch (error) {
    if (!(error instanceof XsidianError)) throw error
    print(`${error.message}\nGoing on without a saved key.\n`)
  }
}

const loginWith = (flags: ModelFlags, config: Config, front: Pick<Front, 'lend'>): LoginDependencies => ({
  home: homedir(),
  flags,
  config,
  // The local date, as year-month-day.
  today: new Intl.DateTimeFormat('en-CA').format(new Date()),
  check: checkKey,
  ready: readiness,
  aws: createAwsLogin(front),
})

/** `login` and `logout`. They need no project: its configuration only says the region and the profile. */
async function account(command: Extract<Command, { name: 'login' | 'logout' }>, options: ModelFlags, front: Front): Promise<boolean> {
  if (command.extra) throw new XsidianError(takesNoKey(command.name))
  if (!front.interactive) {
    const why = command.name === 'login' ? ': the key is asked for in a field that hides it. It cannot be piped in or given as an argument, which would leave it in the history of your shell' : ''
    throw new XsidianError(`xsidian-shell ${command.name} needs a terminal${why}.`)
  }

  const root = await openProject().then(
    (project) => project.root,
    () => undefined,
  )
  const config = root === undefined ? defaultConfig() : await loadConfig(root).then(({ config }) => config, (error) => (front.print(formatError(error)), defaultConfig()))
  const deps = loginWith({ ...options, login: await savedKey(front.print) }, config, front)
  if (command.name === 'login') return login(command.to, front, deps)
  await logout(front, deps)
  return true
}

/** The agent that converses on the screen, with its tools. It lasts as long as the screen. */
function openConversation(project: GitProject, config: Config, flags: ModelFlags, front: Screen, packages: Packages, ending: Ending) {
  const { print, prompts } = front
  const { skills, loaded } = packages
  const files = createOpenFiles(project.root, loadExclusions)
  const workspace = new GitWorkspace(project.root, loadExclusions)
  const shell = createShell(project.root, createApprove(project.root, true, prompts), {
    askDownloads: skills.length > 0,
    onBlocked: (command, reason) => print(`\nBlocked, not run (${reason}): ${visible(command)}`),
  })
  const ask = createQuestions(prompts, (question, answer) => chat.answered(question, answer))
  // Outside the conversation: /new forgets it and not them.
  const jobs = createJobs(shell, { onEnd: (job) => front.later(`\n${formatJobEnded(job)}`), exit: ending.end })
  // Outside it too: /new stops them all, and /model and /compact leave them be.
  const background = createBackground({ onEnd: () => front.rouse() })
  let todo = createTodoList()
  // What the message being answered is run with, and who is told of what its delegates spend.
  let message: { config: Config; spent: (phase: 'explore' | 'work', tokens: Tokens) => void } = { config, spent: () => {} }
  const delegates: Delegating = {
    project,
    background,
    agent: (phase, writer, skills, stop) => {
      const resolved = resolveModel(message.config, flags, phase)
      const shown = stop ? front.watchAside(stop) : front.watch
      const watch = (request: { about?: string }) => shown(phase, resolved.model, request.about)
      return createStrandsRunner(modelOptions(loaded, resolved), project, undefined, writer, watch, skills)
    },
    settings: () => ({ limits: message.config.limits, format: message.config.format }),
    spent: (phase, tokens) => message.spent(phase, tokens),
  }
  // Called again when the conversation is forgotten, so the list of tasks goes with it.
  const tools = (actions: Actions) => {
    todo = createTodoList((list) => print(`\nTasks:\n${cleanLines(list)}`))
    return createCodingTools({ files, workspace, shell, jobs, ask, todo, skills, delegates }, actions)
  }
  // The model is looked up each time, as /model and a profile change it.
  const watch = () => front.watch('chat', resolveModel(config, flags, 'chat').model)

  const start = () => createStrandsConversation(modelOptions(loaded, resolveModel(config, flags, 'chat')), tools, undefined, watch, skills)
  let conversation: ReturnType<typeof start>
  try {
    conversation = start()
  } catch (error) {
    // A model of the default profile that cannot be opened must not keep the screen from opening, where another is chosen.
    const broken = flags.defaults?.rows.chat?.model
    if (!broken || resolveModel(config, flags, 'chat').model !== broken) throw error
    flags.defaults = { ...flags.defaults!, rows: Object.fromEntries(Object.entries(flags.defaults!.rows).filter(([, row]) => row.model !== broken)) }
    print(`\n${formatError(error)}\nUsing ${clean(resolveModel(config, flags, 'chat').model)}.`)
    conversation = start()
  }
  const chat = createChat({
    conversation,
    project,
    workspace,
    history: new GitHistory(project.root),
    tasks: () => todo.open(),
    jobs: jobs.news,
    reports: background,
  })

  return { chat, conversation, jobs, background, packages, todo: () => todo, answering: (next: typeof message) => void (message = next) }
}

type Open = ReturnType<typeof openConversation>

/**
 * Gives the session other models: what `/model` picked, or the profiles in use. The conversation moves to its own at
 * once, keeping what was said. When that one cannot be opened, this throws and everything stays as it was.
 */
async function applyModels(
  { conversation, packages: { loaded } }: Open,
  config: Config,
  flags: ModelFlags,
  changes: Pick<ModelFlags, 'picked' | 'used' | 'defaults'>,
  print: Front['print'],
): Promise<void> {
  const next = { ...flags, ...changes }
  dropGone(next, loaded, print)
  await conversation.use(modelOptions(loaded, resolveModel(config, next, 'chat')))
  Object.assign(flags, { picked: next.picked, used: next.used, defaults: next.defaults })
}

/** `/model`: chooses one for the conversation, for this session. Nothing is saved. */
async function changeModel(query: string | undefined, open: Open, config: Config, flags: ModelFlags, { print, prompts }: Screen) {
  const current = () => resolveModel(config, flags, 'chat')
  const picked = await chooseModel(query, current().model, {
    list: () => listModels(current(), modelsOf(open.packages.loaded), print),
    pick: prompts.pick,
    isCancel: prompts.isCancel,
    print,
  })
  if (picked === undefined) return print('\nThe model stays.')

  const chosen = picked === 'default' ? undefined : picked
  await applyModels(open, config, flags, { picked: chosen }, print)
  if (!chosen) return print(`\nModel: ${clean(current().model)}, as without /model.`)
  print(`\nModel: ${clean(chosen)}, for the conversation, until you leave. Nothing was saved.`)
}

/** The view of the profiles, over the profiles of the file as they are now, until the person closes it. */
async function showProfiles(open: Open, config: Config, flags: ModelFlags, front: Screen): Promise<void> {
  const saved = await loadProfiles(homedir())
  const actions = profileActions({
    home: homedir(),
    config,
    flags,
    loaded: open.packages.loaded,
    apply: (changes) => applyModels(open, config, flags, changes, front.print),
  })
  await front.cover(({ close, redraw }) => createProfilesView({ saved, actions, close, redraw }))
}

/** `/commands`: a menu of commands of xsidian-shell. Cancelled, nothing is done. */
async function commandMenu(open: Open, config: Config, flags: ModelFlags, front: Screen): Promise<void> {
  const commands = [{ value: 'profiles', label: 'Models and profiles', run: showProfiles }]
  const picked = await front.prompts.select({ message: 'Commands', options: commands.map(({ value, label }) => ({ value, label })) })
  await commands.find((command) => command.value === picked)?.run(open, config, flags, front)
}

/** `/autocompact`: where the conversation is summarized, from now on and for next time. */
async function changeCompactAt(text: string | undefined, { conversation }: Open, config: Config, flags: ModelFlags, print: Front['print']) {
  const say = () => print(`\n${formatCompactAt(conversation.context(), compactAtOf(config, flags))}`)
  if (text === undefined) return say()

  const picked = readCompactAt(text)
  const saved = picked === 'off' ? undefined : picked
  // Saved first: when that fails nothing has changed.
  await changeSettings(homedir(), { compactAt: saved })
  Object.assign(flags, { pickedCompactAt: picked, savedCompactAt: saved })
  conversation.summarizeAt(saved)
  say()
  if (config.compactAt) print(`${CONFIG_FILE} says ${config.compactAt}: it is used again the next time you open this project.`)
}

/** The agents made from now on follow `flags`, and the conversation moves to it at once, keeping what was said. */
async function changeCredential({ conversation }: Open, config: Config, flags: ModelFlags) {
  const options = resolveModel(config, flags, 'chat')
  // The model of a package has a key of its own.
  if (!namesProvider(options.model)) await conversation.use(options)
}

/** A library may write to the console, which would break the screen. Gives back what puts it as it was. */
function consoleTo(print: Front['print']): () => void {
  const real = { ...console }
  const line = (...parts: unknown[]) => print(clean(parts.map(String).join(' ')))
  Object.assign(console, { log: line, info: line, warn: line, error: line, debug: () => {} })
  return () => void Object.assign(console, real)
}

/**
 * One message of the conversation, checked with the configuration as it is now. Without `text`, the turn that starts by
 * itself for the reports of the background.
 */
async function converse({ chat, conversation, jobs, background, packages, answering }: Open, text: string | undefined, flags: ModelFlags, front: Screen) {
  const { print } = front
  // Said first, so what fails from here on is known to be of this turn.
  if (text === undefined) {
    const labels = background.waiting().flatMap((report) => (report.stopped ? [] : [report.label]))
    print(`\n${formatGoingOn(labels)}`)
  }
  const { config, large, verifier, correct, newCommand, onBaseline, onStep, meter } = await openRun(flags, front, packages)
  /** Apart from the tokens of the reply, and each at the price of its own model. */
  let delegated = addTokens()
  answering({
    config,
    spent: (phase, tokens) => {
      meter.add(phase, tokens)
      delegated = addTokens(delegated, tokens)
    },
  })

  const reply = await front.interruptible((signal) => {
    const run: ChatRun = {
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
    }
    return text === undefined ? chat.report(run, signal) : chat.say(text, run, signal)
  })
  if (!reply) return
  // A run that fails is told in its reply, and not thrown.
  if (reply.error || (reply.large && reply.large.status !== 'finished')) front.giveBack()

  if (reply.large) print(`\n${formatLarge(reply.large, true)}`)
  else if (reply.left) print('\nLeft as it is. Nothing was changed.')
  else {
    if (reply.summary.trim()) front.say(reply.summary)
    const checked = formatReply(reply, jobs.running())
    if (checked) print(`\n${checked}`)
  }
  print(`\nTokens:   ${formatTokens(addTokens(reply.tokens, delegated), meter.total())}`)
  print(formatContext(conversation.context()))
}

/** `/judge`: two judges look at a change, and what blocks it is corrected when the person says so. */
async function judgeChange({ chat, packages }: Open, ref: string | undefined, flags: ModelFlags, front: Screen): Promise<void> {
  const { print, prompts } = front
  const { project, config, workspace, shell, judging, retry, verifier, onStep, meter } = await openRun(flags, front, packages)

  const result = await chat.judge(ref, (from) =>
    front.interruptible(async (signal) =>
      judge(
        {
          ...judging,
          project,
          workspace,
          shell,
          verify: config.verify,
          format: config.format,
          maxTurns: config.limits.workTurns,
          retry,
          verifier,
          signal,
          correct: (blockers) => {
            print(`\nThe judges block this change:\n${judgedLines(blockers)}`)
            return createConfirm(true, prompts)('Let an agent correct it? If something still blocks, it tries once more.', true)
          },
          onRun: ({ turns, ...run }) => onStep({ ...run, turns: [turns] }),
        },
        { context: await projectContext(project), from },
      ),
    ),
  )
  print(`\n${formatJudgment(result, await chat.refusal())}`)
  if (result.status === 'not_judged') return
  if (result.status === 'escalated') front.giveBack()
  print(`\nTokens:   ${formatTokens(result.tokens, meter.total())}`)
}

/** How long the explorers of the background have to end as the screen closes, so their models are closed. */
const BACKGROUND_END_MS = 1_000

/** Stops them. A model that does not heed the stop is not waited for, and the program is ended. */
async function stopBackground(background: Open['background']): Promise<void> {
  if (background.running().length > 0) leftRunning = true
  let timer: Timer | undefined
  const late = new Promise<void>((done) => (timer = setTimeout(done, BACKGROUND_END_MS)))
  await Promise.race([background.reset(), late])
  clearTimeout(timer)
}

/** How long npm has to say which packages have a new version. */
const UPDATES_MS = 3_000

/** Names the packages with a new version once npm answers, which the screen does not wait for. */
async function sayUpdates(installed: InstalledPackage[], closing: AbortSignal, say: (text: string) => void): Promise<void> {
  const found = await newerVersions(installed, undefined, AbortSignal.any([closing, AbortSignal.timeout(UPDATES_MS)]))
  if (found.length > 0 && !closing.aborted) say(formatUpdatesSection(found))
}

/** Stays open for one message after another. `warnings`: what was found before it opened. */
async function screen(flags: ModelFlags, warnings: string[], goOn: boolean) {
  // Before the screen opens: outside a repository, or with a broken configuration, there is nothing to do in it.
  const project = await openProject()
  const { config } = await loadConfig(project.root)
  const saving = (await loadSettings(homedir())).saveConversations !== false
  const opened = createScreen()
  const spending = createSpending()
  // Every agent passes through here, so what the session spends is added up in one place.
  const front: Screen = {
    ...opened,
    watch: countRuns(opened.watch, spending.add),
    watchAside: (stop) => countRuns(opened.watchAside(stop), spending.add),
  }
  logWarningsTo(front.print)
  const restoreConsole = consoleTo(front.print)
  let close = async () => {}
  let opening = Promise.resolve()
  const closing = new AbortController()

  try {
    // Read once: a package added while the screen is open counts from the next time. What it says goes below the
    // header, which names the models there are once it is read.
    const said: string[] = []
    const packages = await readPackages((text) => said.push(text), front.print, UNDER_TITLES)
    dropGone(flags, packages.loaded, (text) => warnings.push(text))
    front.print(formatHeader(pkg.version, project.root, homedir(), PHASES.map((phase) => resolveModel(config, flags, phase).model)))
    // They are read again with each message, so one that cannot be read does not keep the screen from opening.
    front.print(await projectNotes(project).then((notes) => formatNotes(notes, project.root, homedir()), formatError))
    said.forEach((text) => front.print(text))
    warnings.forEach((text) => front.print(`\n${text.trimEnd()}`))
    front.print(`\n${formatSaving(saving)}`)
    void sayUpdates(packages.installed, closing.signal, front.later)
    const ending = createEnding()
    const open = openConversation(project, config, flags, front, packages, ending)
    const { chat, conversation, jobs, background } = open
    const sessions = createSavedSession({
      home: homedir(),
      store: openSaved(homedir(), project.root),
      chat,
      conversation,
      todo: open.todo,
      jobs,
      background,
      model: () => resolveModel(config, flags, 'chat').model,
      saving,
      ending,
      front,
    })
    close = async () => {
      // As it closes, what they end with is not said.
      front.forgetAgents()
      await stopBackground(background)
      await jobs.close()
      await conversation.close()
    }
    const { print, prompts } = front
    front.complete(completions)
    front.listJobs(shownJobs(jobs))
    front.status(() => {
      const resolved = resolveModel(config, flags, 'chat')
      return formatStatus({
        context: conversation.context(),
        spent: spending.total(),
        model: resolved.model,
        effort: sentEffort(packages.loaded, resolved),
        agents: background.running().length,
        jobs: jobs.running().length,
      })
    })

    sessions.tidy(front.later)
    // Read from at once, as what is typed before the first read is lost: what was sent waits for it instead.
    opening = sessions.open(goOn)
    const read: Screen['read'] = async (due) => {
      const message = await front.read(due)
      await opening
      return message
    }

    await runSession({ ...front, read }, {
      say: (text) => sessions.during(() => converse(open, text, flags, front)),
      reports: {
        due: background.due,
        go: () =>
          sessions.during(async () => {
            const waiting = background.waiting()
            // Also when it fails before the chat is reached, or it would start again at once, and so on.
            try {
              await converse(open, undefined, flags, front)
            } finally {
              background.hold(waiting)
            }
          }),
      },
      commit: () =>
        sessions.during(async () => {
          const committed = await chat.commit({ offer: createOffer(true, prompts), confirm: createConfirm(true, prompts) })
          print(`\n${formatCommit(committed)}`)
        }),
      judge: (from) => sessions.during(() => judgeChange(open, from, flags, front)),
      compact: (focus) =>
        sessions.during(async () => {
          const spent = await conversation.compact(focus)
          if (!spent) return print('\nNothing old enough to summarize.')
          const { model } = resolveModel(config, flags, 'chat')
          spending.add(spent, model)
          const cost = estimateCost(spent, model)
          print(`\nSummarized.\nTokens:   ${formatTokens(spent, cost)}\n${formatContext(conversation.context())}`)
        }),
      autocompact: (at) => changeCompactAt(at, open, config, flags, print),
      reset: () => {
        chat.reset()
        sessions.startNew()
        front.forgetAgents()
      },
      continue: sessions.continueMenu,
      autosave: sessions.autosave,
      agents: () => front.agents(),
      commands: () => commandMenu(open, config, flags, front),
      jobs: () => front.jobs(),
      model: (query) => changeModel(query, open, config, flags, front),
      login: async (to) => {
        if (await login(to, front, { ...loginWith(flags, config, front), packages: packages.loaded.providers, problems: packages.loaded.problems })) await changeCredential(open, config, flags)
      },
      logout: async () => {
        if (await logout(front, loginWith(flags, config, front))) await changeCredential(open, config, flags)
      },
      resume: (feature) =>
        sessions.during(async () => {
          const { status } = await chat.large(() => front.interruptible((signal) => resume(feature, flags, front, signal, open.packages)))
          if (status !== 'finished') front.giveBack()
        }),
      doctor: () => doctor(front, async () => flags),
    })
  } finally {
    closing.abort()
    await opening
    await close()
    await front.close()
    restoreConsole()
  }
}

function readArguments(args: string[]) {
  if (args.some(holdsKey)) throw new XsidianError(`${KEY_NOT_TAKEN} It is still in the history of your shell: remove it there.`)
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        model: { type: 'string' },
        region: { type: 'string' },
        profile: { type: 'string' },
        continue: { type: 'boolean' },
        extensions: { type: 'boolean' },
        version: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    // Its message writes the option back, which next to login may be a key.
    const word = args.map((arg) => /^-*(log(?:in|out))\S*$/i.exec(arg)?.[1]).find(Boolean)
    if (word) throw new XsidianError(takesNoKey(word.toLowerCase()))
    throw error
  }
}

async function main() {
  const { values, positionals } = readArguments(process.argv.slice(2))
  const command = parseCommand(positionals)

  if (values.version) return console.log(pkg.version)
  if (values.continue && !values.help && (command.name !== 'screen' || !isInteractive())) {
    throw new XsidianError('--continue opens the screen with the last conversation of this project, so it takes no request or command and needs a terminal.')
  }
  // `update` alone is kept for the program itself.
  if (!values.help && (command.name === 'update' ? Boolean(command.source) === Boolean(values.extensions) : values.extensions)) {
    throw new XsidianError('To update all your packages: xsidian-shell update --extensions. To update one: xsidian-shell update <package>')
  }
  // Without a terminal there is no screen to open.
  if (values.help || (command.name === 'screen' && !isInteractive())) return console.log(HELP)
  // With the default profile, what was chosen with /autocompact and the key of /login, which only the commands that call a model need.
  const flags = async (print: Front['print']): Promise<ModelFlags> => {
    const { compactAt } = await loadSettings(homedir())
    const { default: name, profiles } = await loadProfiles(homedir())
    return { ...values, defaults: { name, rows: profiles[name]! }, savedCompactAt: compactAt, login: await savedKey(print) }
  }
  if (command.name === 'screen') {
    const warnings: string[] = []
    return screen(await flags((text) => warnings.push(text)), warnings, values.continue === true)
  }
  if (command.name === 'add' || command.name === 'packages' || command.name === 'remove' || command.name === 'update') return packagesCommand(command, consoleFront())
  if (command.name !== 'unknown') {
    const front = consoleFront()
    const ok =
      command.name === 'login' || command.name === 'logout'
        ? await account(command, values, front)
        : command.name === 'doctor'
          ? await doctor(front, async () => ({ ...values, login: await loadKey(homedir()) }))
          : command.name === 'request'
            ? await request(command.request, await flags(front.print), front)
            : !stopped(await resume(command.feature, await flags(front.print), front))
    if (!ok) process.exitCode = 1
    return
  }

  console.error(`Unknown command: ${command.input}\nA request goes in quotes: xsidian-shell "add a budgets screen"\n\n${HELP}`)
  process.exitCode = 1
}

/** What is written to a pipe waits there, and ending the program would cut it. An empty write does not wait in Bun. */
const written = (stream: NodeJS.WriteStream) => new Promise<void>((done) => stream.end(() => done()))

main()
  .catch((error: unknown) => {
    console.error(formatError(error))
    process.exitCode = 1
  })
  .finally(async () => {
    if (!leftRunning) return
    await Promise.all([written(process.stdout), written(process.stderr)])
    process.exit()
  })
