#!/usr/bin/env bun
import { parseArgs } from 'node:util'
import { parseCommand } from './adapters/arguments.ts'
import { loadConfig, resolveModel, type ModelFlags } from './adapters/config.ts'
import { GitProject } from './adapters/git-project.ts'
import { GitWorkspace } from './adapters/git-workspace.ts'
import { formatReport, formatStep, formatTokens } from './adapters/report.ts'
import { createStrandsRunner } from './adapters/strands/agent.ts'
import { createShell } from './adapters/shell.ts'
import { saveFindings } from './adapters/task-store.ts'
import { createApprove, createAsk } from './adapters/terminal.ts'
import { runDoctor } from './core/doctor.ts'
import { AgentError, XsidianError } from './core/errors.ts'
import { runFlow } from './core/flow.ts'
import pkg from '../package.json'

const HELP = `xsidian ${pkg.version}

Usage:
  xsidian "<request>" [--model <id>] [--region <region>] [--profile <profile>]
  xsidian doctor
  xsidian --version

doctor checks Git, the configuration and the visible files. It does not call a model.
A request calls Bedrock: xsidian sizes it, asks what only you can decide, explores
the code when needed and answers questions. A small change is made directly, on a
clean Git tree: files are edited without asking, every command asks for your
approval, and nothing is committed. What it explored is saved in .xsidian/.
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

async function request(text: string, flags: ModelFlags) {
  const project = await openProject()
  const { config } = await loadConfig(project.root)

  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)
  // Said before spending tokens. The flow checks again before it writes.
  if (interactive && (await new GitWorkspace(project.root, loadExclusions).changes()).length > 0) {
    console.log('Note: there are uncommitted changes, so this run will not change files.\n')
  }

  const workspace = new GitWorkspace(project.root, loadExclusions)
  const shell = createShell(project.root, createApprove(interactive))
  const result = await runFlow(
    {
      project,
      triager: createStrandsRunner(resolveModel(config, flags, 'triage'), project),
      explorer: createStrandsRunner(resolveModel(config, flags, 'explore'), project),
      limits: config.limits,
      writer: {
        worker: createStrandsRunner(resolveModel(config, flags, 'work'), project, undefined, { workspace, shell }),
        workspace,
        shell,
        verify: config.verify,
        interactive,
      },
      ask: createAsk(),
      saveFindings: (findings) => saveFindings(project.root, findings),
      onStep: (step) => console.log(formatStep(step)),
    },
    text,
  )

  console.log(`\n${formatReport(result)}`)
  console.log(`\nTokens:   ${formatTokens(result.tokens)}`)
  if (result.findingsPath) console.log(`Findings: ${result.findingsPath}`)

  const status = result.work?.status
  if (result.blocked || status === 'failed' || status === 'incomplete') process.exitCode = 1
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

  console.error(`Unknown command: ${command.input}\nA request goes in quotes: xsidian "add a budgets screen"\n\n${HELP}`)
  process.exitCode = 1
}

main().catch((error: unknown) => {
  if (error instanceof XsidianError) {
    console.error(error.message)
    if (error instanceof AgentError) console.error(`Spent by the failed step: ${formatTokens(error.tokens)}`)
  } else {
    const { name, message } = error instanceof Error ? error : new Error(String(error))
    console.error(`Error (${name}): ${message}`)
  }
  process.exitCode = 1
})
