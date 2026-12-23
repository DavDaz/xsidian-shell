import type { Tokens } from '../core/agent-runner.ts'
import type { FlowResult, Step } from '../core/flow.ts'
import type { Exploration } from '../core/phases/explore.ts'
import type { Check, Outcome } from '../core/phases/work.ts'
import type { Question, Triage } from '../core/schemas.ts'

/** Model text on one line, without control characters that could rewrite the terminal. */
export function clean(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '')
}

/** Like `clean`, for text whose lines and indentation matter. */
function cleanLines(text: string): string {
  return text.replace(/\t/g, '  ').split(/\r?\n/).map((line) => line.replace(/\p{Cc}/gu, '')).join('\n')
}

export function formatTokens({ input, output, total, cached }: Tokens): string {
  return `${input} input (${cached} cached), ${output} output, ${total} total`
}

export function formatStep({ name, tokens, turns }: Step): string {
  return `${name.padEnd(9)} ${formatTokens(tokens)}, turns: ${turns.join(' + ')}`
}

const MAX_SUMMARY = 300

function gist(text: string): string {
  const line = clean(text)
  return line.length <= MAX_SUMMARY ? line : `${line.slice(0, MAX_SUMMARY - 1)}…`
}

function explored(explorations: Exploration[]): string[] {
  return explorations.map(({ focus, finding, error }, index) => {
    const lines = finding
      ? [
          gist(finding.summary),
          ...finding.files.map((file) => `- ${clean(file.path)}: ${clean(file.reason)}${file.exists ? '' : ' (NOT FOUND)'}`),
        ]
      : [`FAILED: ${clean(error)}`]

    return [`${index + 1}. ${clean(focus)}`, ...lines.map((line) => `   ${line}`)].join('\n')
  })
}

function asked({ question, options }: Question): string {
  return options.length > 0 ? `${clean(question)} (${options.map(clean).join(' / ')})` : clean(question)
}

function risk({ risks }: Triage): string {
  return `Risk: ${risks.map(({ item, reason }) => `item ${item} (${clean(reason)})`).join(', ') || 'none'}`
}

const OUTPUT_LINES = 20

function checked({ command, status, output }: Check): string {
  const tail = output?.trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n')
  return `- ${status}: ${clean(command)}${tail ? `\n${cleanLines(tail)}` : ''}`
}

function verdict({ status, checks, error }: Outcome): string {
  switch (status) {
    case 'verified':
      return 'Verified: every check passed.'
    case 'unverified':
      return `Not verified: ${checks.length > 0 ? 'you refused a command.' : 'there is no command to check it.'}`
    case 'unchanged':
      return 'Nothing was changed.'
    case 'failed':
      return 'FAILED: the checks still fail after 3 attempts. The changes are left for you to review.'
    case 'incomplete':
      return `INCOMPLETE: the worker did not finish${error ? `: ${clean(error)}` : ''}. Review any change before keeping it.`
  }
}

function worked(work: Outcome, triage: Triage, decided: string[]): string[] {
  const unreviewed = triage.risks.length > 0 && work.files.length > 0 ? '\nNobody else has reviewed it (phase 7).' : ''

  return [
    ...(work.summary ? [cleanLines(work.summary)] : []),
    ...decided,
    ...(work.checks.length > 0 ? [work.checks.map(checked).join('\n')] : []),
    verdict(work),
    ...(work.diff ? [`Diff:\n${cleanLines(work.diff.trimEnd())}`] : []),
    `${risk(triage)}${unreviewed}`,
  ]
}

/** What comes after the route and the findings, which depends on where the flow ended. */
function ending({ route, triage, answers, unanswered, work, blocked }: FlowResult): string[] {
  const decisions = answers.map(({ question, answer }) => `- ${clean(question)} ${clean(answer)}`)
  const decided = decisions.length > 0 ? [['Decisions:', ...decisions].join('\n')] : []

  if (unanswered) return [...decided, `No answer to: ${asked(unanswered)}\nRun xsidian again with that in the request.`]
  if (route.name === 'stop') {
    const missing = triage.openQuestions.map(asked)
    return [...decided, `Missing: ${missing.join('; ') || cleanLines(triage.summary)}`]
  }

  if (work) return worked(work, triage, decided)

  const summary = cleanLines(triage.summary)
  if (blocked) return [summary, ...decided, `${risk(triage)}\n${blocked}`]
  if (route.name !== 'small' && route.name !== 'large') return [summary, ...decided]

  return [summary, ...decided, `${risk(triage)}\nxsidian cannot do large changes yet: this route arrives in phase 6.`]
}

export function formatReport(result: FlowResult): string {
  const { route, explorations } = result
  return [`Route: ${route.name}. ${route.reason}`, ...explored(explorations), ...ending(result)].join('\n\n')
}
