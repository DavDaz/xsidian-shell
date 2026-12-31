import { afterEach, expect, test } from 'bun:test'
import list from '../src/adapters/bedrock-models.json'
import { catalogModel, type ModelEntry } from '../src/adapters/catalog.ts'
import { chooseModel, listBedrockModels, listModels, readiness } from '../src/adapters/models.ts'
import { XsidianError } from '../src/core/errors.ts'

const SONNET = 'global.anthropic.claude-sonnet-5-6'
const ERGO = 'global.amazon.ergo-1.0'

test('knows the limits and the price of a Bedrock model', () => {
  expect(catalogModel(ERGO)).toMatchObject({ id: ERGO, contextWindow: 1_048_576, cost: { input: 1, output: 3 } })
  expect(catalogModel('us.amazon.nova-pro-v1:0')).toMatchObject({ maxTokens: 10_000 })
  expect(catalogModel('some.other-model')).toBeUndefined()
})

// The list is a copy that is updated by hand.
test('every model of the list says its name, its limits and its price', () => {
  const ids = Object.keys(list)

  expect(ids.length).toBeGreaterThan(200)
  for (const id of ids) {
    const { name, contextWindow, maxTokens, cost } = catalogModel(id)!
    expect([id, name.length > 0, contextWindow > 0, maxTokens > 0]).toEqual([id, true, true, true])
    expect([id, ...Object.values(cost!).map((price) => price >= 0)]).toEqual([id, true, true, true, true])
  }
})

const offers = (...ids: string[]) => ids.map((id) => ({ id, enabled: true }))

test('lists what the account offers that can use tools, by name', async () => {
  const offered = async () => offers(ERGO, 'global.cohere.embed-v4:0', SONNET, 'some.other-model')

  const models = await listBedrockModels({ model: ERGO }, offered)

  expect(models.map((one) => one.id)).toEqual([SONNET, ERGO])
  expect(models[0]!.name).toContain('Claude Sonnet 5.6')
})

test('marks what the account has not enabled', async () => {
  const offered = async () => [
    { id: SONNET, enabled: false },
    { id: ERGO, enabled: true },
  ]

  const models = await listBedrockModels({ model: ERGO }, offered)

  expect(models.map((one) => [one.id, one.enabled])).toEqual([
    [SONNET, false],
    [ERGO, true],
  ])
})

test('says why when AWS does not list them', async () => {
  const refused = async () => {
    throw Object.assign(new Error('not authorized to perform: bedrock:ListInferenceProfiles'), { name: 'AccessDeniedException' })
  }

  const listing = listBedrockModels({ model: ERGO }, refused)

  await expect(listing).rejects.toBeInstanceOf(XsidianError)
  await expect(listBedrockModels({ model: ERGO }, refused)).rejects.toThrow('bedrock:ListInferenceProfiles')
})

const ENVIRONMENT = ['AWS_ENDPOINT_URL_BEDROCK', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE'] as const
const before = ENVIRONMENT.map((name) => [name, process.env[name]] as const)
afterEach(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

const arn = (model: string) => ({ modelArn: `arn:aws:bedrock:::foundation-model/${model}` })

// The real calls, to a Bedrock of the test.
test('asks AWS for the profiles of the region, the models used without one and which are enabled', async () => {
  const asked: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url)
      const path = decodeURIComponent(url.pathname)
      asked.push(path)
      if (path === '/foundation-models') {
        return Response.json({
          modelSummaries: [
            { modelId: 'zai.glm-5', inferenceTypesSupported: ['ON_DEMAND'] },
            { modelId: 'anthropic.claude-sonnet-5-6', inferenceTypesSupported: ['INFERENCE_PROFILE'] },
          ],
        })
      }
      if (path.startsWith('/foundation-model-availability/')) {
        // One that cannot be asked about, which is not taken as refused.
        if (path.endsWith('zai.glm-5')) return Response.json({ message: 'no' }, { status: 403, headers: { 'x-amzn-errortype': 'AccessDeniedException' } })
        return Response.json({ agreementAvailability: { status: path.includes('anthropic') ? 'NOT_AVAILABLE' : 'AVAILABLE' } })
      }
      const second = url.searchParams.get('nextToken') === 'more'
      return Response.json({
        inferenceProfileSummaries: second
          ? [{ inferenceProfileId: ERGO, models: [arn('amazon.ergo-1.0')] }]
          : [{ inferenceProfileId: SONNET, models: [arn('anthropic.claude-sonnet-5-6')] }],
        ...(second ? {} : { nextToken: 'more' }),
      })
    },
  })
  Object.assign(process.env, { AWS_ENDPOINT_URL_BEDROCK: `http://localhost:${server.port}`, AWS_ACCESS_KEY_ID: 'none', AWS_SECRET_ACCESS_KEY: 'none' })
  delete process.env.AWS_SESSION_TOKEN
  delete process.env.AWS_PROFILE

  try {
    const models = await listBedrockModels({ model: ERGO, region: 'us-east-2' })

    expect(Object.fromEntries(models.map((one) => [one.id, one.enabled]))).toEqual({ [ERGO]: true, [SONNET]: false, 'zai.glm-5': true })
    expect(asked).toContain('/foundation-model-availability/amazon.ergo-1.0')
  } finally {
    await server.stop(true)
  }
})

const entry = (id: string, name: string): ModelEntry => ({ id, name, contextWindow: 200_000, maxTokens: 8_000 })
const LIST = [entry(ERGO, 'Ergo'), entry(SONNET, 'Sonnet')]
const CANCEL = Symbol('cancel')

function chooser(picked: string | symbol = SONNET, list: () => Promise<ModelEntry[]> = async () => LIST) {
  const printed: string[] = []
  const asked: { options: { value: string; label: string; hint?: string }[]; initialValue?: string; query?: string }[] = []
  return {
    printed,
    asked,
    list,
    pick: async (question: (typeof asked)[number] & { message: string }) => (asked.push(question), picked),
    isCancel: (value: unknown): value is symbol => value === CANCEL,
    print: (text: string) => void printed.push(text),
  }
}

test('asks which one, from the model in use', async () => {
  const ui = chooser()

  expect(await chooseModel(undefined, ERGO, ui)).toBe(SONNET)

  expect(ui.asked[0]).toMatchObject({ initialValue: ERGO, options: [{ value: ERGO, label: 'Ergo' }, { value: SONNET, label: 'Sonnet' }] })
  expect(ui.asked[0]!.options[0]!.hint).toContain(ERGO)
  expect(ui.printed).toEqual([])
})

const PARTLY = async () => [
  { ...entry(ERGO, 'Ergo'), enabled: true },
  { ...entry(SONNET, 'Sonnet'), enabled: false },
  { ...entry('zai.glm-5', 'GLM-5'), enabled: false },
]

test('leaves out of the list the models not enabled, and says how many', async () => {
  const ui = chooser(ERGO, PARTLY)

  await chooseModel(undefined, ERGO, ui)

  expect(ui.asked[0]!.options.map((one) => one.value)).toEqual([ERGO])
  expect(ui.printed.join('\n')).toContain('2 more are not enabled in your account')

  const one = chooser(ERGO, async () => (await PARTLY()).slice(0, 2))
  await chooseModel(undefined, ERGO, one)
  expect(one.printed.join('\n')).toContain('1 more is not enabled in your account')
})

test('keeps the one in use in the list though it is not enabled, and marks it', async () => {
  const ui = chooser(ERGO, PARTLY)

  await chooseModel(undefined, SONNET, ui)

  expect(ui.asked[0]!.options.map((one) => one.value)).toEqual([ERGO, SONNET])
  expect(ui.asked[0]!.options[1]!.hint).toStartWith('not enabled in your account')
  expect(ui.printed.join('\n')).toContain('1 more is not enabled in your account')
})

// AWS enables some at their first use.
test('takes the exact name of one not enabled', async () => {
  const ui = chooser(ERGO, PARTLY)

  expect(await chooseModel(SONNET, ERGO, ui)).toBe(SONNET)
  expect(ui.asked).toHaveLength(0)
})

test('takes an exact name without asking, and searches for anything else', async () => {
  const ui = chooser()

  expect(await chooseModel(SONNET, ERGO, ui)).toBe(SONNET)
  expect(ui.asked).toHaveLength(0)

  await chooseModel('sonnet', ERGO, ui)
  expect(ui.asked[0]!.query).toBe('sonnet')
})

test('goes back to the usual one with default, and changes nothing when cancelled', async () => {
  expect(await chooseModel('default', ERGO, chooser())).toBe('default')
  expect(await chooseModel(undefined, ERGO, chooser(CANCEL))).toBeUndefined()
})

test('takes the name given when the models cannot be listed, and says why', async () => {
  const failing = async () => {
    throw new XsidianError('AWS did not list the models: denied')
  }

  const named = chooser(SONNET, failing)
  expect(await chooseModel(SONNET, ERGO, named)).toBe(SONNET)
  expect(named.printed.join('\n')).toContain('denied')

  const unnamed = chooser(SONNET, failing)
  expect(await chooseModel(undefined, ERGO, unnamed)).toBeUndefined()
  expect(unnamed.printed.join('\n')).toContain('/model <id>')
  expect(unnamed.asked).toHaveLength(0)

  // Not a model of Bedrock, so it is not taken.
  expect(await chooseModel('claude-bridge/claude-opus-5-6', ERGO, chooser(SONNET, failing))).toBeUndefined()
})

const BRIDGE = { id: 'claude-bridge/opus', name: 'Claude Opus on a package', contextWindow: 1_000_000, maxTokens: 64_000 }

test('lists the models of the packages among those of Bedrock, by name', async () => {
  const offered = async () => [
    { id: SONNET, enabled: true },
    { id: ERGO, enabled: false },
  ]

  const models = await listModels({ model: ERGO }, [BRIDGE], () => {}, offered)

  expect(models.map((one) => one.name)).toEqual(models.map((one) => one.name).toSorted((a, b) => a.localeCompare(b)))
  expect(models.map((one) => one.id).toSorted()).toEqual([BRIDGE.id, ERGO, SONNET].toSorted())
})

test('keeps those of the packages when AWS does not list its own, and says why', async () => {
  const printed: string[] = []
  const refused = async () => {
    throw new Error('not authorized')
  }

  expect(await listModels({ model: ERGO }, [BRIDGE], (text) => printed.push(text), refused)).toEqual([BRIDGE])
  expect(printed.join('\n')).toContain('not authorized')
  await expect(listModels({ model: ERGO }, [], () => {}, refused)).rejects.toBeInstanceOf(XsidianError)
})

const HERE = { model: ERGO, region: 'eu-west-1' }

test.each<[string, { id: string; enabled: boolean }[], string]>([
  ['can be used', offers(ERGO), 'Ready: '],
  ['is not enabled', [{ id: ERGO, enabled: false }], 'is not enabled in your account, in eu-west-1'],
  ['is not in the region', offers(SONNET), `${ERGO} is not among the models of eu-west-1`],
])('after a login it says when the model %s', async (_, offered, told) => {
  const said = await readiness(HERE, async () => offered)

  expect(said).toContain(told)
  expect(said).toContain('eu-west-1')
  expect(said.startsWith('One thing is missing: ')).toBe(!told.startsWith('Ready'))
})

test('after a login it says why the model could not be looked for', async () => {
  const said = await readiness(HERE, async () => {
    throw Object.assign(new Error('not authorized'), { name: 'AccessDeniedException' })
  })

  expect(said).toContain('AWS did not list the models: AccessDeniedException: not authorized')
})

test('after a login a model AWS offers can be used, though the catalog does not know it', async () => {
  const model = 'some.other-model'

  expect(await readiness({ ...HERE, model }, async () => offers(model))).toBe(`Ready: ${model} can be used in eu-west-1.`)
})

test('after a login an AWS that does not answer is not waited for', async () => {
  const said = await readiness(HERE, () => new Promise(() => {}), 10)

  expect(said).toContain('AWS took too long to answer')
})

test('after a login nothing is asked of AWS for the model of a package', async () => {
  const said = await readiness({ model: 'claude/opus' }, () => Promise.reject(new Error('asked')))

  expect(said).toContain('claude/opus, of a package')
})
