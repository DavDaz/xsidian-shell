#!/usr/bin/env bun
import { parseArgs } from 'node:util'
import { parseCommand } from './adapters/arguments.ts'
import { loadConfig, resolveModel, type Config, type ModelFlags } from './adapters/config.ts'
import { GitHistory } from './adapters/git-history.ts'
import { GitProject } from './adapters/git-project.ts'
import { GitWorkspace } from './adapters/git-workspace.ts'
import { createMeter } from './adapters/pricing.ts'
import { formatBaseline, formatCall, formatCommit, formatLarge, formatReport, formatSpent, formatStep, formatTask, formatTokens, visible } from './adapters/report.ts'
import { createStrandsRunner } from './adapters/strands/agent.ts'
import { createShell } from './adapters/shell.ts'
import { TaskDocuments } from './adapters/task-documents.ts'
import { saveFindings } from './adapters/task-store.ts'
import { createApprove, createAsk, createBlocked, createConfirm, createCorrect, createLeftovers, createNewCommand, createOffer, createRetry, createReview } from './adapters/terminal.ts'
import { commitSmall } from './core/commit.ts'
import { runDoctor } from './core/doctor.ts'
import { AgentError, XsidianError } from './core/errors.ts'
import { runFlow } from './core/flow.ts'
import { resumeLarge, startLarge, type LargeResult } from './core/large.ts'
import pkg from '../package.json'

const HELP = `xsidian ${pkg.version}

Usage:
  xsidian "<request>" [--model <id>] [--region <region>] [--profile <profile>]
  xsidian resume [feature] [--model <id>] [--region <region>] [--profile <profile>]
  xsidian doctor
  xsidian --version

doctor checks Git, the configuration and the visible files. It does not call a model.
A request calls Bedrock: xsidian sizes it, asks what only you can decide, explores
the code when needed and answers questions. Changes need a clean Git tree: files
are edited without asking. Commands run without asking too, but one that deletes a
folder or data, or publishes, asks first, and a destructive one, a Git command that
changes the repository or one that shows a file of secrets is blocked.
A small change is made directly and committed only if you say so, on a new branch
if you choose one. A large one is planned in
odd/tasks/<feature>.md, which you approve, then done task by task with one commit
each, on a new branch when you are on the default one. Commit hooks are not run.
A change with a high risk is also checked by a separate agent that only reads. What
it blocks gets one correction, if you agree, and is never committed by xsidian.
resume continues the feature of the current branch, and can take the changes a
task left uncommitted. xsidian never pushes.
What it explored is saved in .xsidian/.
It sends data to your AWS account and spends its tokens.`

const loadExclusions = async (root: string) => (await loadConfig(root)).config.exclude

function openProject() {
  return GitProject.open(process.cwd(), loadExclusions)
}

async function doctor() {
  const checks = await runDoctor({
    openProject,
    findConfig: async (root) => (await loadConfig(root)).path,
  })

  for (const { name, ok, detail } of checks) console.log(`${ok ? '✓' : '✗'} ${name.padEnd(7)} ${detail}`)
  if (checks.some((check) => !check.ok)) process.exitCode = 1
}

const isInteractive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

/** What a run that may write is made of. */
async function openRun(flags: ModelFlags) {
  const project = await openProject()
  const { config } = await loadConfig(project.root)
  const interactive = isInteractive()
  const workspace = new GitWorkspace(project.root, loadExclusions)
  const shell = createShell(project.root, createApprove(project.root, interactive), {
    onRun: (command) => console.log(`\nRunning: ${visible(command)}`),
    onBlocked: (command, reason) => console.log(`\nBlocked, not run (${reason}): ${visible(command)}`),
  })
  const runner = (phase: keyof Config['models']) => createStrandsRunner(resolveModel(config, flags, phase), project)
  const worker = createStrandsRunner(resolveModel(config, flags, 'work'), project, undefined, { workspace, shell }, (call) =>
    console.log(formatCall(call)),
  )
  const reviewer = createStrandsRunner(resolveModel(config, flags, 'verify'), project, undefined, undefined, (call) =>
    console.log(formatCall(call)),
  )
  const verifier = { runner: reviewer, maxTurns: config.limits.verifyTurns }
  const correct = createCorrect(interactive)
  const meter = createMeter((phase) => resolveModel(config, flags, phase).model)
  const onStep = (step: Parameters<typeof formatStep>[0]) => console.log(formatStep(step, meter.add(step.name, step.tokens)))

  const retry = createRetry(interactive)
  const newCommand = createNewCommand(interactive)
  const onBaseline = (checks: Parameters<typeof formatBaseline>[0]) => console.log(`\n${formatBaseline(checks)}\n`)

  const large = {
    project,
    planner: runner('plan'),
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
    review: createReview(interactive),
    confirm: createConfirm(interactive),
    retry,
    leftovers: createLeftovers(interactive),
    blocked: createBlocked(interactive),
    newCommand,
    onBaseline,
    onStep,
    onTask: (...done: Parameters<typeof formatTask>) => console.log(`\n${formatTask(...done)}\n`),
  }

  return { project, config, interactive, workspace, shell, worker, runner, retry, newCommand, verifier, correct, meter, onStep, onBaseline, large }
}

const stopped = (large: LargeResult | undefined) => large?.status === 'failed' || large?.status === 'blocked'

async function request(text: string, flags: ModelFlags) {
  const { project, config, interactive, workspace, shell, worker, runner, retry, newCommand, verifier, correct, meter, onStep, onBaseline, large } =
    await openRun(flags)

  // Said before spending tokens. The flow checks again before it writes.
  if (interactive && (await new GitWorkspace(project.root, loadExclusions).changes()).length > 0) {
    console.log('Note: there are uncommitted changes, so this run will not change files.\n')
  }

  const result = await runFlow(
    {
      project,
      triager: runner('triage'),
      explorer: runner('explore'),
      limits: config.limits,
      writer: { worker, workspace, shell, verify: config.verify, format: config.format, retry, verifier, correct, interactive, newCommand, onBaseline },
      ask: createAsk(),
      saveFindings: (findings) => saveFindings(project.root, findings),
      onStep,
      large: (input) => startLarge(large, input),
    },
    text,
  )

  console.log(`\n${formatReport(result)}`)
  console.log(`\nTokens:   ${formatTokens(result.tokens, meter.total())}`)
  if (result.findingsPath) console.log(`Findings: ${result.findingsPath}`)

  const committed =
    result.work && (await commitSmall({ history: large.history, offer: createOffer(interactive), confirm: large.confirm }, result.work, text))
  if (committed) console.log(`\n${formatCommit(committed)}`)
  if (committed?.status === 'failed') process.exitCode = 1

  const status = result.work?.status
  if (result.blocked || status === 'failed' || status === 'incomplete' || status === 'rejected' || stopped(result.large)) process.exitCode = 1
}

async function resume(feature: string | undefined, flags: ModelFlags) {
  const { large, meter } = await openRun(flags)
  const result = await resumeLarge(large, feature)

  console.log(`\n${formatLarge(result)}`)
  console.log(`\nTokens:   ${formatTokens(result.tokens, meter.total())}`)
  if (stopped(result)) process.exitCode = 1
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
  if (values.help || command.name === 'help') return console.log(HELP)
  if (command.name === 'doctor') return doctor()
  if (command.name === 'request') return request(command.request, values)
  if (command.name === 'resume') return resume(command.feature, values)

  console.error(`Unknown command: ${command.input}\nA request goes in quotes: xsidian "add a budgets screen"\n\n${HELP}`)
  process.exitCode = 1
}

main().catch((error: unknown) => {
  if (error instanceof XsidianError) {
    console.error(error.message)
    if (error instanceof AgentError) console.error(formatSpent(error))
  } else {
    const { name, message } = error instanceof Error ? error : new Error(String(error))
    console.error(`Error (${name}): ${message}`)
  }
  process.exitCode = 1
})
