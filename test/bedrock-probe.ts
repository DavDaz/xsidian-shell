// Run by bedrock-auth.test.ts in an environment of its own: it calls Bedrock with the clients of the program, and
// writes what came of it.
import { Message, TextBlock } from '@strands-agents/sdk'
import { checkKey, listBedrockModels } from '../src/adapters/models.ts'
import { bedrock, type ModelOptions } from '../src/adapters/strands/agent.ts'

const options = JSON.parse(process.argv[2]!) as ModelOptions
const failed = (error: Error) => `${error.name}: ${error.message}`

async function stream(): Promise<string> {
  const events: string[] = []
  for await (const event of bedrock(options).stream([new Message({ role: 'user', content: [new TextBlock('hi')] })])) events.push(event.type)
  return events.join(' ')
}

console.log(
  JSON.stringify({
    check: options.apiKey ? await checkKey({ ...options, apiKey: options.apiKey }) : undefined,
    list: await listBedrockModels(options).then((models) => models.map((model) => model.id).join(' '), failed),
    stream: await stream().catch(failed),
  }),
)
process.exit()
