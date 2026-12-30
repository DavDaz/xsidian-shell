// Amazon Bedrock on this machine: the control plane over HTTP/1.1 and the runtime over HTTP/2, as the clients speak to
// them. It keeps what it was sent.
import { createServer, type Http2Server, type ServerHttp2Session } from 'node:http2'
import { EventStreamCodec } from '@smithy/core/event-streams'
import { fromUtf8, toUtf8 } from '@smithy/core/serde'

export interface Received {
  api: 'control' | 'runtime'
  path: string
  authorization: string | undefined
  /** Set only by a request signed with AWS credentials. */
  signedAt: string | undefined
  body: string
}

/** An error of AWS. `message` may use what was sent, as a proxy that echoes it would. */
export interface Refusal {
  status: number
  type: string
  message: string | ((authorization: string) => string)
}

/** What the model answers: a call of a tool. */
export interface Reply {
  name: string
  input: unknown
}

export interface Answers {
  /** Refuses the calls of the control plane. */
  control?: (path: string) => Refusal | undefined
  /** What each call of the model gets, by its body. A refusal by default. */
  model?: (body: string) => Reply | Refusal
}

export const REFUSED_KEY: Refusal = { status: 403, type: 'AccessDeniedException', message: 'Authentication failed: Please make sure your API Key is valid.' }

const codec = new EventStreamCodec(toUtf8, fromUtf8)
const header = (value: string) => ({ type: 'string' as const, value })

function events({ name, input }: Reply, id: number): Uint8Array[] {
  const list: [string, object][] = [
    ['messageStart', { role: 'assistant' }],
    ['contentBlockStart', { start: { toolUse: { name, toolUseId: `call-${id}` } }, contentBlockIndex: 0 }],
    ['contentBlockDelta', { delta: { toolUse: { input: JSON.stringify(input) } }, contentBlockIndex: 0 }],
    ['contentBlockStop', { contentBlockIndex: 0 }],
    ['messageStop', { stopReason: 'tool_use' }],
    ['metadata', { usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, metrics: { latencyMs: 1 } }],
  ]
  return list.map(([type, body]) =>
    codec.encode({
      headers: { ':message-type': header('event'), ':event-type': header(type), ':content-type': header('application/json') },
      body: fromUtf8(JSON.stringify(body)),
    }),
  )
}

const errorBody = ({ message }: Refusal, authorization: string) => JSON.stringify({ message: typeof message === 'string' ? message : message(authorization) })

function controlAnswer(path: string): object {
  if (path.startsWith('/inference-profiles')) return { inferenceProfileSummaries: [{ inferenceProfileId: 'global.amazon.ergo-1.0', models: [] }] }
  if (path.startsWith('/foundation-model-availability')) return { agreementAvailability: { status: 'AVAILABLE' } }
  return { modelSummaries: [] }
}

export async function fakeBedrock({ control, model = () => REFUSED_KEY }: Answers = {}) {
  const received: Received[] = []

  const plane = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url)
      const path = `${url.pathname}${url.search}`
      const authorization = request.headers.get('authorization') ?? undefined
      received.push({ api: 'control', path, authorization, signedAt: request.headers.get('x-amz-date') ?? undefined, body: await request.text() })
      const refusal = control?.(path)
      if (!refusal) return Response.json(controlAnswer(path))
      return new Response(errorBody(refusal, authorization ?? ''), { status: refusal.status, headers: { 'x-amzn-errortype': refusal.type, 'content-type': 'application/json' } })
    },
  })

  const sessions = new Set<ServerHttp2Session>()
  const runtime: Http2Server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8').on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const authorization = request.headers.authorization
      received.push({ api: 'runtime', path: request.url, authorization, signedAt: request.headers['x-amz-date'] as string | undefined, body })
      const answer = model(body)
      if ('status' in answer) {
        response.writeHead(answer.status, { 'x-amzn-errortype': answer.type, 'content-type': 'application/json' })
        return void response.end(errorBody(answer, authorization ?? ''))
      }
      response.writeHead(200, { 'content-type': 'application/vnd.amazon.eventstream' })
      for (const event of events(answer, received.length)) response.write(event)
      response.end()
    })
  })
  runtime.on('session', (session) => {
    sessions.add(session)
    session.on('close', () => sessions.delete(session))
  })
  await new Promise<void>((done) => runtime.listen(0, '127.0.0.1', done))
  const address = runtime.address() as { port: number }

  return {
    received,
    env: {
      AWS_ENDPOINT_URL_BEDROCK: `http://127.0.0.1:${plane.port}`,
      AWS_ENDPOINT_URL_BEDROCK_RUNTIME: `http://127.0.0.1:${address.port}`,
    },
    async close() {
      await plane.stop(true)
      for (const session of sessions) session.destroy()
      await new Promise<void>((done) => runtime.close(() => done()))
    },
  }
}
