---
name: create-xsidian-package
description: Makes, fixes or prepares for npm a package for xsidian-shell, which adds a skill or a model to it. Use it when asked to create a package, a skill or a model provider for xsidian-shell.
---

# Create a package for xsidian-shell

`references/guide.md` has the exact files, rules and errors. **Read it before writing anything**: the format is that of xsidian-shell, not of Pi nor of Claude Code.

## 1. Know what it brings

- Knowledge or a way of working: a **skill**. No code.
- Another model or service of models: a **model**, with code.
- A tool, an MCP server or a command: a package cannot add it yet. Say so, and do not invent a field for it.

If it is not clear from the request, ask. Ask the name too when it was not given, and propose one that starts with `xsidian-`.

## 2. Write it

- Make it in a folder of its own, with the layout of the guide. Start from the example that fits and change only what is needed.
- `package.json` has `name`, `version`, the keyword `xsidian-package` and `xsidian`.
- Skill: the `description` says what it does and when to use it. Keep `SKILL.md` short, and put long material in `references/`. Only documents are installed, so it cannot depend on a script.
- Model: extend `xsidian.Model`, never a class you import, and go through every point of "What a real model has to do". Never write a key or a token in a file: take it from the environment, and say which variable in the README.
- Write a `README.md`: what it does, how to install it and, when it has code, what it reads, what it runs and where it sends data.

## 3. Check it

- Every path in `xsidian` exists.
- The name and the version are valid, and no secret is in the folder.
- For a model, test `stream()` with a fake service: a turn of text, a turn that asks for a tool, the turn after its result, a forced `toolChoice` and an abort.

## 4. Hand it over

Give the person these commands to run themselves:

```bash
xsidian-shell add ./<folder>
xsidian-shell packages
```

Do not run `add` for them when the package has code: xsidian-shell asks the person whether to accept it, in their terminal. Tell them to run it again after each change, and to open xsidian-shell again.

Never publish it. When they want to, show them "Publishing it" of the guide.
