// Runs `aws login` for the person, who follows it in their terminal. What it saves is of the AWS CLI, in ~/.aws, and
// the AWS SDK takes it from there.
import { loadSharedConfigFiles } from '@smithy/core/config'
import { clean } from './report.ts'
import type { Front } from './terminal.ts'

export interface AwsLogin {
  installed(): boolean
  /** `said`: the end of what it wrote as errors, when it did not finish. */
  login(args: string[]): Promise<{ done: boolean; said: string }>
}

const MAX_SAID = 500
/** How long the end of its errors may take to arrive once it ended. */
const LAST_MS = 200

/** The terminal sends Ctrl-C to both programs, and here it only ends the other one. */
async function holdingInterrupt<T>(work: () => Promise<T>): Promise<T> {
  const listeners = process.rawListeners('SIGINT') as NodeJS.SignalsListener[]
  const nothing = () => {}
  process.on('SIGINT', nothing)
  for (const one of listeners) process.off('SIGINT', one)
  try {
    return await work()
  } finally {
    for (const one of listeners) process.on('SIGINT', one)
    process.off('SIGINT', nothing)
  }
}

export function createAwsLogin({ lend }: Pick<Front, 'lend'>): AwsLogin {
  const program = () => Bun.which('aws')

  async function run(args: string[]): Promise<{ done: boolean; said: string }> {
    const child = Bun.spawn([program() ?? 'aws', 'login', ...args], { stdin: 'inherit', stdout: 'inherit', stderr: 'pipe' })
    let said = ''
    const decoder = new TextDecoder()
    const errors = child.stderr.getReader()
    // Kept too, as the screen covers it when it comes back.
    const read = async () => {
      for (let part = await errors.read(); !part.done; part = await errors.read()) {
        process.stderr.write(part.value)
        said = (said + decoder.decode(part.value, { stream: true })).slice(-MAX_SAID)
      }
    }
    const reading = read()
    const done = (await child.exited) === 0
    // The browser it opened may hold its errors open for as long as it is used.
    await Promise.race([reading, Bun.sleep(LAST_MS)])
    await errors.cancel()
    return { done, said: done ? '' : clean(said).trim() }
  }

  return {
    installed: () => program() !== null,
    async login(args) {
      const ended = await lend(() => holdingInterrupt(() => run(args)))
      // The SDK keeps ~/.aws/config as it first read it, which was before this login.
      await loadSharedConfigFiles({ ignoreCache: true })
      return ended
    },
  }
}
