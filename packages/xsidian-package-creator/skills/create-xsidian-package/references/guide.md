# How to make a package

A package adds something to xsidian-shell that it does not come with. This guide takes you from an empty folder to a package that anyone can install. You need to know how to create files; the second part also needs some TypeScript.

An agent can do it with you: `xsidian-shell add` the package `xsidian-package-creator`, of the folder `packages/` of the project of xsidian-shell, and ask for the package you want.

- [What a package is](#what-a-package-is)
- [Your first package: a skill](#your-first-package-a-skill)
- [A package that adds a model](#a-package-that-adds-a-model)
- [What a real model has to do](#what-a-real-model-has-to-do)
- [Publishing it](#publishing-it)
- [When something fails](#when-something-fails)

## What a package is

A folder with a `package.json`. That file says its name, its version and, under `xsidian`, what it brings:

| It brings | What it is | Do I need to program? | Field |
|---|---|---|---|
| Skills | Written guides that the agent reads when one fits the work | No | `xsidian.skills` |
| Models | Code that connects xsidian-shell to another model | Yes | `xsidian.extensions` |

One package can bring both. Tools, MCP servers and commands cannot be added by a package yet.

When a person installs it, xsidian-shell copies it to `~/.xsidian-shell/packages/<name>/` in their home, and reads it from there every time it starts. Nothing is added to their projects.

## Your first package: a skill

Create a folder called `xsidian-tidy-commits` with two files.

```
xsidian-tidy-commits/
├── package.json
└── skills/
    └── tidy-commits/
        └── SKILL.md
```

`xsidian-tidy-commits/package.json`:

```json
{
  "name": "xsidian-tidy-commits",
  "version": "1.0.0",
  "description": "How to write commit messages",
  "keywords": ["xsidian-package"],
  "xsidian": { "skills": ["./skills"] }
}
```

`xsidian-tidy-commits/skills/tidy-commits/SKILL.md`:

```md
---
name: tidy-commits
description: How to write a commit message. Use it when asked for one.
---

# Commit messages

- One line of at most 72 characters that says what changes for the user.
- Then an empty line and the reason, when it is not obvious.
```

The `description` matters most: it is all the agent sees before it decides whether to read the rest, so say **when** to use the skill.

Install it from the folder that holds it, look at it and try it:

```bash
xsidian-shell add ./xsidian-tidy-commits
xsidian-shell packages
xsidian-shell            # and ask for a commit message
```

What was installed is a copy. After changing your files, run `add` again and open xsidian-shell again. `xsidian-shell remove xsidian-tidy-commits` takes it out.

## A package that adds a model

This one adds a model that repeats what it is told. It calls no service, so you can see all the pieces before connecting a real one.

`xsidian-echo/package.json`:

```json
{
  "name": "xsidian-echo",
  "version": "1.0.0",
  "keywords": ["xsidian-package"],
  "xsidian": { "extensions": ["./index.ts"] },
  "peerDependencies": { "@strands-agents/sdk": "*" }
}
```

`xsidian-echo/index.ts`:

```ts
import type { Message, Model, ModelStreamEvent } from '@strands-agents/sdk'

interface Xsidian {
  Model: typeof Model
  provider(provider: { id: string; models: { id: string; name: string; contextWindow: number; maxTokens: number }[]; create(modelId: string): Model }): void
}

export default function (xsidian: Xsidian) {
  class Echo extends xsidian.Model {
    private config = {}

    updateConfig(config: object) {
      this.config = { ...this.config, ...config }
    }

    getConfig() {
      return this.config
    }

    // Call your service here, and give back its answer as these events.
    async *stream(messages: Message[]): AsyncIterable<ModelStreamEvent> {
      const last = messages.at(-1)?.content.map((block) => (block.type === 'textBlock' ? block.text : '')).join('')
      yield { type: 'modelMessageStartEvent', role: 'assistant' }
      yield { type: 'modelContentBlockStartEvent' }
      yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text: `You said: ${last}` } }
      yield { type: 'modelContentBlockStopEvent' }
      yield { type: 'modelMessageStopEvent', stopReason: 'endTurn' }
    }

    // Optional. Called when this model is not used any more.
    close() {}
  }

  xsidian.provider({
    id: 'echo',
    models: [{ id: 'one', name: 'Echo', contextWindow: 100_000, maxTokens: 8_000 }],
    create: () => new Echo(),
  })
}
```

How it works:

1. xsidian-shell loads the file and calls the function it exports by default, which may be `async`.
2. It hands over `xsidian.Model`, the class of [Strands](https://github.com/strands-agents/harness-sdk) that it runs, for you to extend, and `xsidian.provider()`, to register your models.
3. Each model is then named `<provider>/<model>`: here `echo/one`.

**Its efforts.** A person may ask each agent for more or less thought. When your model can be asked, list the levels it takes in `efforts`, of `off`, `low`, `medium`, `high`, `xhigh` and `max`, and `create` is given the one to use as a second argument:

```ts
models: [{ id: 'one', name: 'Echo', contextWindow: 100_000, maxTokens: 8_000, efforts: ['low', 'high'] }],
// `options` is there only when there is an effort, one of those of the model.
create: (modelId: string, options?: { effort: string }) => new Echo(options?.effort ?? 'your default'),
```

Both are optional: without `efforts`, no effort is offered or given.

**Its login.** When your models need the person to log in somewhere, add `login` to what you register, and `/login` lists it:

```ts
login: {
  name: 'Echo Inc',
  how: 'Run `echo-cli login` in another terminal.',
  // `detail`: with what, in a few words. It may be empty. Call no model here.
  status: async () => ({ loggedIn: true, detail: 'with your free account' }),
},
```

xsidian-shell shows the state and, when it is not logged in, what `how` says. It asks for no secret on your behalf and gives you no place to keep one: leave that to the program or the environment variable your models already use, and never put a key in `detail` nor in an error.

```bash
xsidian-shell add ./xsidian-echo    # warns that it brings code, and asks
xsidian-shell                       # /model lists Echo
```

It loads and is listed, but **it cannot do any work yet**: for that a model has to call tools, which is the next part.

The rules:

- **The code runs with all the permissions of the person**, past the checks of xsidian-shell. Say in your README what it reads, what it runs and where it sends data.
- The id of the provider has only lowercase letters, digits and dashes. The id of a model has no spaces.
- `create` gives a **new** model each time: several agents may work at once, and each one needs its own. Keep in it what belongs to one conversation.
- End in `close()` what you started, such as a process or a connection. It is waited for 5 seconds at most.
- `updateConfig` has to merge, as xsidian-shell sets `contextWindowLimit` with it.
- Import from `@strands-agents/sdk` only with `import type`: xsidian-shell has it, and it is not installed for you. What else you use goes in `dependencies`, and is installed with your package.
- No installation script runs, neither yours nor of what you depend on.
- Loading has 10 seconds. Connect when the model is first used, not while it loads.

## What a real model has to do

`stream(messages, options)` is called once for each turn. Every step of xsidian-shell ends with the model calling a tool, so a model that only writes text always fails. It has to:

1. **Send what it is given:** the `messages`, and from `options` the `systemPrompt` and the `toolSpecs`, each with `name`, `description` and `inputSchema`, which is a JSON Schema.
2. **Give back the tools the model asks for.** Do not run them: xsidian-shell does, with its permissions. After the turn, it calls `stream` again with the results in the last message, as blocks of type `toolResultBlock`.
3. **Obey `options.toolChoice`.** Near the end of a step it names the one tool that has to be called. If your service cannot force it, ask for it in words, and ask again when it is not called.
4. **Stop when `options.cancelSignal` aborts**, as the person pressed Esc.
5. **Say the tokens it spent**, which is what the person is shown.

A turn that asks for a tool gives these events:

```ts
yield { type: 'modelMessageStartEvent', role: 'assistant' }
yield { type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name: 'read_file', toolUseId: 'call-1' } }
yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: '{"path":"README.md"}' } }
yield { type: 'modelContentBlockStopEvent' }
yield { type: 'modelMessageStopEvent', stopReason: 'toolUse' }
yield { type: 'modelMetadataEvent', usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } }
```

The `toolUseId` is the one your service gives, and it comes back in the `toolUseId` of the result.

## Publishing it

xsidian-shell installs from [npm](https://www.npmjs.com), the public registry of JavaScript packages. You need a free account.

1. Look for a free name: `npm view xsidian-tidy-commits` answers 404 when nobody has it.
2. Keep the keyword `xsidian-package`, so that people can find it.
3. Check what would be published, and that no secret is in it: `npm pack --dry-run`.
4. Publish it: `npm login`, then `npm publish` (`npm publish --access public` for a name such as `@you/name`).

From then on anyone can install it:

```bash
xsidian-shell add npm:xsidian-tidy-commits
```

For a new version, raise `version` and publish again. The screen tells people of it as it opens, and they get it with `xsidian-shell update xsidian-tidy-commits`.

## When something fails

| What you see | Why |
|---|---|
| `needs a package.json with a name npm would take and a version` | The file is missing, is not valid JSON, or the name has capital letters or spaces |
| `has no skills xsidian-shell can use` | `xsidian.skills` does not lead to a `SKILL.md`, or its header has no `description` |
| `Not loaded: <name>: …` | Your code failed as it was loaded. The reason follows |
| `No installed package gives the model …` | The name is not `<provider>/<model>`, or the package did not load |
| `The model returned no structured output` | Your model answered with text and did not call the tool |
| Your change does nothing | What runs is the copy: run `add` again and open xsidian-shell again |
