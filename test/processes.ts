// Waits for what real processes do, so no test depends on how long they take.
import { existsSync, readFileSync } from 'node:fs'

export async function until(condition: () => boolean, ms = 8_000): Promise<void> {
  const late = performance.now() + ms
  while (!condition()) {
    if (performance.now() > late) throw new Error('It did not happen in time')
    await Bun.sleep(20)
  }
}

/** The process number a command wrote to a file. */
export async function pidIn(file: string): Promise<number> {
  await until(() => existsSync(file) && readFileSync(file, 'utf8').endsWith('\n'))
  return Number(readFileSync(file, 'utf8'))
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    // One that ended and nobody has taken note of yet.
    return !readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z ')
  } catch {
    return true
  }
}

export const gone = (pid: number) => until(() => !alive(pid))
