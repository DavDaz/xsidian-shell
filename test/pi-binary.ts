// What `pi-binary.test.ts` compiles: one message of the Pi engine, on Bedrock. It prints how it ended.
import { z } from 'zod'
import { createPiConversation } from '../src/adapters/pi/conversation.ts'

const [root, home] = process.argv.slice(2) as [string, string]
const conversation = await createPiConversation({
  model: 'global.amazon.ergo-1.0',
  region: 'us-west-2',
  root,
  home,
  extensions: [],
  tools: () => [],
  ui: { interactive: false, print: () => {}, prompts: {} as never },
})
const said = await conversation
  .run({ instructions: 'i', prompt: 'hi', schema: z.object({ done: z.boolean() }), maxTurns: 3 })
  .then(() => 'answered', (error: Error) => error.message)
console.log(said)
await conversation.close()
process.exit()
