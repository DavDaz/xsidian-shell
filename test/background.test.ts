// The state of the explorers left working apart from any message: how many run, and each report handed over once.
import { expect, test } from 'bun:test'
import { createBackground } from '../src/core/background.ts'

/** One that runs until the test ends it. */
function held(label: string) {
  const done = Promise.withResolvers<string>()
  const seen: { signal?: AbortSignal; stop?: () => void } = {}
  const work = {
    label,
    since: new Map<string, string>(),
    run: (signal: AbortSignal, stop: () => void) => {
      Object.assign(seen, { signal, stop })
      return done.promise
    },
  }
  return { work, seen, end: (text = `report of ${label}`) => done.resolve(text), fail: (why: string) => done.reject(new Error(why)) }
}

const labels = (list: readonly { label: string }[]) => list.map((one) => one.label)

test('at most 3 work at once over all calls, and a call that does not fit starts none', async () => {
  const background = createBackground()
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map(held)

  expect(background.start([a!.work, b!.work])).toEqual([1, 2])
  expect(() => background.start([c!.work, d!.work])).toThrow('Nothing was started')
  expect(c!.seen.signal).toBeUndefined()
  expect(background.start([c!.work])).toEqual([3])
  expect(() => background.start([d!.work])).toThrow('at most 3')
  expect(labels(background.running())).toEqual(['a', 'b', 'c'])

  a!.end()
  await Bun.sleep(0)

  expect(background.start([e!.work])).toEqual([4])
})

test('each report is handed over once, and those that end at the same instant wait together', async () => {
  let ended = 0
  const background = createBackground({ onEnd: () => ended++ })
  const [a, b] = ['a', 'b'].map(held)
  background.start([a!.work, b!.work])
  expect([background.due(), background.waiting()]).toEqual([false, []])

  a!.end()
  b!.fail('it broke')
  await Bun.sleep(0)

  const waiting = background.waiting()
  expect(waiting.map(({ id, label, text, stopped }) => [id, label, text, stopped])).toEqual([
    [1, 'a', 'report of a', false],
    [2, 'b', '## explorer: b\nFAILED: it broke', false],
  ])
  expect([ended, background.due()]).toEqual([2, true])
  expect(background.take(waiting)).toEqual(waiting)
  expect([background.take(waiting), background.waiting(), background.due()]).toEqual([[], [], false])
})

test('one the person stops says so once it ends, and starts no turn', async () => {
  const background = createBackground()
  const [a, b] = ['a', 'b'].map(held)
  background.start([a!.work, b!.work])

  background.stop(1)

  expect([a!.seen.signal?.aborted, b!.seen.signal?.aborted]).toEqual([true, false])
  a!.end('half of it')
  await Bun.sleep(0)
  expect(background.waiting()).toMatchObject([{ label: 'a', stopped: true, text: '' }])
  expect(background.due()).toBe(false)

  // The one it is given stops it too.
  b!.seen.stop!()
  expect(b!.seen.signal?.aborted).toBe(true)
})

test('reports a turn was to hand over and did not start no other turn, but a later one does', async () => {
  const background = createBackground()
  const [a, b] = ['a', 'b'].map(held)
  background.start([a!.work, b!.work])
  a!.end()
  await Bun.sleep(0)

  background.hold(background.waiting())

  expect([background.due(), labels(background.waiting())]).toEqual([false, ['a']])
  b!.end()
  await Bun.sleep(0)
  expect([background.due(), labels(background.waiting())]).toEqual([true, ['a', 'b']])
})

test('reset stops all and drops every report, also one that ends right then', async () => {
  let ended = 0
  const background = createBackground({ onEnd: () => ended++ })
  const [a, b, c] = ['a', 'b', 'c'].map(held)
  background.start([a!.work, b!.work, c!.work])
  a!.end()
  await Bun.sleep(0)

  // Ended, and nobody has heard of it yet.
  b!.end()
  let settled = false
  const reset = background.reset().then(() => (settled = true))

  expect([b!.seen.signal?.aborted, c!.seen.signal?.aborted]).toEqual([true, true])
  expect([background.running(), background.waiting()]).toEqual([[], []])
  await Bun.sleep(0)
  expect(settled).toBe(false)
  c!.end()
  await reset
  expect([background.waiting(), background.due(), ended]).toEqual([[], false, 1])
  // The numbers go on, so none is taken for one of before.
  expect(background.start([held('d').work])).toEqual([4])
})
