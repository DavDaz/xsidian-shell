import type { Tokens } from '../core/agent-runner.ts'
import type { Review } from '../core/phases/review.ts'
import type { Classification } from '../core/schemas.ts'

/** Model text on one line, without control characters that could rewrite the terminal. */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '')
}

export function formatTokens({ input, output, total, cached }: Tokens): string {
  return `${input} input (${cached} cached), ${output} output, ${total} total`
}

export function formatReport(area: Classification['area'], reviews: Review[]): string {
  const blocks = reviews.map(({ focus, finding, error }, index) => {
    const lines = finding
      ? [
          clean(finding.summary),
          ...finding.files.map((file) => `- ${clean(file.path)}: ${clean(file.reason)}${file.exists ? '' : ' (NOT FOUND)'}`),
          ...finding.questions.map((question) => `? ${clean(question)}`),
        ]
      : [`FAILED: ${clean(error)}`]

    return [`${index + 1}. ${clean(focus)}`, ...lines.map((line) => `   ${line}`)].join('\n')
  })

  return [`Area: ${area}`, ...blocks].join('\n\n')
}
