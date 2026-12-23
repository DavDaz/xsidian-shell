#!/usr/bin/env bun
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { loadConfig, resolveModel, type ModelFlags } from './adapters/config.ts'
import { GitProject } from './adapters/git-project.ts'
import { runAgent } from './adapters/strands/agent.ts'
import { createAddTool } from './adapters/strands/example-tool.ts'
import { runDoctor } from './core/doctor.ts'
import { XsidianError } from './core/errors.ts'
import pkg from '../package.json'

const HELP = `xsidian ${pkg.version}

Usage:
  xsidian doctor
  xsidian ping [--model <id>] [--region <region>] [--profile <profile>]
  xsidian --version

doctor checks Git, the configuration and the visible files. It does not call a model.
ping calls Bedrock once and spends tokens from your account.`

async function doctor() {
  const checks = await runDoctor({
    openProject: () => GitProject.open(process.cwd(), async (root) => (await loadConfig(root)).config.exclude),
    findConfig: async (root) => (await loadConfig(root)).path,
  })

  for (const { name, ok, detail } of checks) console.log(`${ok ? '✓' : '✗'} ${name.padEnd(7)} ${detail}`)
  if (checks.some((check) => !check.ok)) process.exitCode = 1
}

/** The repository root, or the current directory outside a repository. */
async function configRoot(): Promise<string> {
  try {
    return (await GitProject.open(process.cwd())).root
  } catch (error) {
    if (error instanceof XsidianError) return process.cwd()
    throw error
  }
}

async function ping(flags: ModelFlags) {
  const { config } = await loadConfig(await configRoot())
  let toolCalls = 0

  const { data, tokens } = await runAgent({
    ...resolveModel(config, flags),
    instructions: 'Always use the available tools for arithmetic.',
    prompt: 'Use the add tool to add 17 and 25, then report the result.',
    schema: z.object({ sum: z.number() }),
    tools: [createAddTool(() => toolCalls++)],
    maxTurns: 5,
  })

  console.log(`Structured output: ${data.sum === 42 ? 'ok' : `unexpected value (${data.sum})`}`)
  console.log(`Tool used:         ${toolCalls > 0 ? 'yes' : 'no'}`)
  console.log(`Tokens:            ${tokens.input} input, ${tokens.output} output, ${tokens.total} total`)

  if (data.sum !== 42 || toolCalls === 0) process.exitCode = 1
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
  const [command] = positionals

  if (values.version) return console.log(pkg.version)
  if (values.help || command === undefined) return console.log(HELP)
  if (command === 'doctor') return doctor()
  if (command === 'ping') return ping(values)

  console.error(`Unknown command: ${command}\n\n${HELP}`)
  process.exitCode = 1
}

main().catch((error: unknown) => {
  if (error instanceof XsidianError) {
    console.error(error.message)
  } else {
    const { name, message } = error instanceof Error ? error : new Error(String(error))
    console.error(`Error (${name}): ${message}`)
  }
  process.exitCode = 1
})
