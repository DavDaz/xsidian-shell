# Third-party notices

xsidian-shell includes code, texts and data from the projects below. Its dependencies are not listed here: each one keeps its license in its own package.

## Pi (pi-coding-agent and pi-ai) and gentle-shell (gentle-pi)

| What | From |
|---|---|
| `src/adapters/edit-match.ts` | pi-coding-agent |
| `src/adapters/strands/coding-tools/truncate.ts` | pi-coding-agent |
| `src/adapters/strands/coding-tools/bash.ts`, `editing.ts`, `reading.ts`: names, parameters, descriptions and notices of the tools | pi-coding-agent |
| `src/adapters/strands/coding-tools/ask.ts`, `todo.ts`: parameters, rules and texts of the tools | gentle-pi |
| `src/core/phases/lenses.ts`: the names and scopes of the lenses, how they are chosen, and the outcomes of the refuter, rewritten | gentle-pi |
| `src/adapters/bedrock-models.json` | pi-ai 1.12.0 |
| `src/adapters/strands/agent.ts`, `effortFields` and `BUDGETS`: what each family of models is sent to ask for an effort | pi-ai 1.12.0 |

The MIT License (MIT)

Copyright (c) 2025 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Agent Toolkit for AWS

The skills in `.claude/skills/` are from [aws/agent-toolkit-for-aws](https://github.com/aws/agent-toolkit-for-aws), under the Apache License 2.0. Its text is in `.claude/skills/LICENSE` and its notice in `.claude/skills/NOTICE`. They help to develop xsidian-shell and are not part of the program.
