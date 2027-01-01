# xsidian-shell

A minimal development agent for the terminal. It sizes each request and does what that request needs: answer it, make a small change, or plan a large one.

> **Status: in development (phase 7 done).** Today xsidian-shell sizes a request, asks, explores, answers, makes small and large changes and has a separate agent check the risky ones. See [what works today](#what-works-today) and the [roadmap](#roadmap).

```bash
xsidian-shell "add a budgets screen"
```

## Why it exists

Tools like Claude Code or gentle-shell do much more. xsidian-shell is the pocket version: one command, small, easy to carry to any machine, with a flow you can read in a single file.

**The model observes, the code decides.** Routes, permissions, limits and approvals are plain TypeScript.

## How it works

```
request
  → triage                 reads a little and reports what it sees
  → unclear?               asks you one question
  → not understood?        explorers read the code
  → only a question?       answers it
  → a decision to make?    asks you, with options
  → one layer, resumable?  small: does it and verifies it
  → otherwise              large: writes a task document you approve, then works task by task
  → high risk?             a separate agent checks the change
```

The sizing follows the ODD workflow of [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell).

## Requirements

- Git
- Access to models in Amazon Bedrock, with your AWS credentials (such as a profile) or with [an API key of Amazon Bedrock](#signing-in-with-an-api-key)
- [Bun](https://bun.com) 1.4.5 or later, only to build

## Build

```bash
git clone https://github.com/DavDaz/xsidian-shell.git
cd xsidian-shell
bun install
bun run build     # creates dist/xsidian-shell
```

The executable needs neither Bun nor Node on the machine where it runs.

## What works today

```bash
xsidian-shell                                   # opens the screen, to converse
xsidian-shell --continue                        # opens it with the last saved conversation of this project
xsidian-shell "add a budgets screen"            # sizes it, asks or explores if needed, then does it
xsidian-shell "where is the session checked?"   # answers it
xsidian-shell resume                            # continues the large change of this branch
xsidian-shell login                             # signs in to AWS with the browser, or saves an API key; logout removes the key
xsidian-shell doctor                            # checks Git, the configuration, the files and the credential; calls no model
xsidian-shell add npm:<package>                 # installs skills or models, see Packages
```

Add `.xsidian-shell/` to your project's `.gitignore`, then run xsidian-shell from that project. A request goes in quotes and has at least two words. `--model`, `--region` and `--profile` are optional. `--continue` opens [the screen](#saved-conversations), so it takes no request or command and needs a terminal.

xsidian-shell writes to you in the language of your request: answers, questions, exploration findings, the summary of a small change and reviews. What stays in the project is not translated: the feature document of a large change, the summary of each task and the commit messages are in English, and code and documentation follow the language the project already uses. Your request and your decisions are kept in the document word for word. The fixed text around it, such as `Route:` and `Tokens:`, is in English.

Every run prints the tokens, model turns and time of each step, the route and why it was taken. For a Bedrock model whose price it knows it also estimates the cost in dollars, from the price per million tokens; with another it shows tokens only. Questions are asked in the terminal; without one, xsidian-shell says what is missing and stops.

The request, your answers, the file names, the start of `AGENTS.md` (or else `CLAUDE.md` or `README.md`), the names and descriptions of your installed skills and the content the agents read are sent to Amazon Bedrock and spend tokens from your account. With the [model of a package](#code-that-adds-models) they go wherever that package sends them. When the code needs a closer look, one explorer runs per focus, up to 3 in parallel, and what they found is saved in `.xsidian-shell/tasks/<id>/findings.json`; a cited file that does not exist is marked. The terminal shows only the start of each summary.

To keep the cost down:

- Triage takes in at most 40,000 characters: file names, project notes and what it reads. A long file list is shown as folders with file counts.
- `read_file` gives 400 lines at a time and reaches the first 1 MB of a file, a tool result has at most 20,000 characters and each explorer reads at most 40,000 in all.
- The last 2 turns of an agent are kept for its report, which for an explorer lists at most 8 files, 5 conventions and 3 questions.

## Signing in

Nothing needs to be done to go on with AWS credentials that already work. Otherwise write `/login` on the screen, or run `xsidian-shell login`, and choose:

- **Amazon Bedrock with your AWS account**, the easiest: it opens the browser and there is no key to copy. It runs `aws login` of the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), 2.32 or later, in your terminal. When your browser is on another computer, as over SSH, say so: you open a link there and paste back the code it gives. The session is kept by the AWS CLI in `~/.aws`, for the profile of `--profile` or of the configuration, or else the default one; xsidian-shell keeps nothing of it. A saved API key would be used before it, so you are asked whether to remove it, and a variable of the environment that goes before it is named.
- **Amazon Bedrock (API key)**, with [a key you paste](#signing-in-with-an-api-key).
- **Anthropic (Claude Code)**, always listed. It needs the package `xsidian-claude-bridge`: when it is missing, did not load or is too old to say whether you are logged in, `/login` gives the command to run.

After signing in to Amazon Bedrock it says whether the model of the conversation can be used, or what is missing: that it is not enabled in your account, or not in your region. This spends no tokens.

### Signing in with an API key

Keys are made in the Amazon Bedrock console, under API keys. A short-term key expires: log in again then.

- **The key is pasted in a field that never shows it.** What you paste there is not in the history, the up arrow or an error, and is not put in what an agent is given. No argument takes it, as it would stay in the history of your shell, so `login` needs a terminal and nothing can be piped into it. A pasted `export AWS_BEARER_TOKEN_BEDROCK=…` gives its value.
- **A key written anywhere else is not taken.** A message, an answer to a question, a request or an argument that holds a long-term key (`ABSK…`), a short-term one (`bedrock-api-key-…`) or `AWS_BEARER_TOKEN_BEDROCK=<value>` is not sent, shown or kept for the up arrow, and you are told to use `/login`. Whatever follows `/login` or `/logout`, written against it or apart, other than `bedrock`, is treated the same, whatever its shape; so is `xsidian-shell login` or `logout` with anything else. So a message that starts with a path such as `/login/form` is read as the command: start it with another word. What you type is in sight while you type it; on the command line it also stays in the history of your shell, and in the field of a question it stays in sight, also if you cancel it.
- **Models of a package have a login of their own.** With a package that brings one, such as `xsidian-claude-bridge` for Anthropic, `/login` on the screen lists it too: it says whether you are logged in and what to do when you are not. xsidian-shell asks for no key of it and keeps nothing, and `/logout` does not touch it.
- **It is checked before it is saved**, by listing the models of your region, which spends no tokens. A refused key is not saved. When AWS cannot tell, as with a key that may not list models or without a network, you are asked whether to save it anyway.
- **It is saved in `~/.xsidian-shell/credentials.json`**, in clear text, which only your user can read, for every project. If others can write to `~/.xsidian-shell`, that permission is taken from them. A temporary `credentials-*.key` left by a save that was killed is removed by the next save or `/logout`.
- **It counts at once**, for the conversation too, which keeps what was said. Explorers already at work in the background end with what they had.
- `/logout`, or `xsidian-shell logout`, removes it. It does not revoke the key: that is done in the console. Environment variables and AWS profiles are not touched.

**Which credential is used**, the first there is:

1. The profile of `--profile`. It leaves out the saved key; `AWS_BEARER_TOKEN_BEDROCK`, if set, still goes before any profile, as the AWS SDK does.
2. The key saved with `/login`, also when the project names a profile or `AWS_BEARER_TOKEN_BEDROCK` is set: you gave it later and on purpose.
3. As without `/login`: `AWS_BEARER_TOKEN_BEDROCK`, then the profile of the configuration, then the AWS credential chain (environment, profile or role).

`/login` and `doctor` say which one is used and why. The region is the same whichever it is. The [models of packages](#code-that-adds-models) have their own credentials. A saved file that is broken, or that others can read, is said and left unused.

**What is kept in `~/.xsidian-shell`:** `credentials.json` (the key), `profiles.json` (the [models and efforts of each agent](#models-and-efforts-of-each-agent)), `settings.json` (what was chosen with `/autocompact` and `/autosave`), `conversations/` (the [saved conversations](#saved-conversations) of the screen) and `packages/` (what you [`add`](#packages-beta)).

## The screen

`xsidian-shell` with no request opens a screen in the project's folder, where you converse with an agent that remembers. You write, it works, and what it did stays above. Each message calls Bedrock and spends tokens.

| Command | What it does |
|---|---|
| `/help` | Shows the commands and keys |
| `/new` | Forgets the conversation and starts another; the one there was [stays saved](#saved-conversations). The files it changed stay, and `/commit` still knows them. [Background commands](#background-commands) go on; [explorers in the background](#delegating) are stopped |
| `/compact [focus]` | Summarizes the older messages now, so each later call sends less |
| `/autocompact [size]` | Summarizes them by itself from that many tokens, such as `/autocompact 150k`, from 20k. It keeps what was said and is saved for every project. `off` goes back to near the end of the window, and with nothing after it, it says where it is now |
| `/model [text]` | [Chooses the model](#choosing-the-model) of the conversation, for this session, from a list to search |
| `/commands` | Opens a menu of commands, with one for now: [Models and profiles](#models-and-efforts-of-each-agent), the model and effort of each agent |
| `/agents` | Shows the explorers, planners, workers and reviewers of this session, and [what each one did](#the-agents) |
| `/jobs` | Shows the commands left running in the background, and [stops them](#background-commands) |
| `/login [bedrock]` | [Signs in](#signing-in) to AWS with the browser, saves an API key of Amazon Bedrock, or says how Claude is. With `bedrock` it asks for the key at once |
| `/logout` | Removes the saved key |
| `/commit` | Commits what xsidian-shell changed |
| `/judge [from]` | Has two judges look at a change, and corrects what blocks it if you say so. [Judging a change](#judging-a-change) |
| `/doctor` | Checks Git, the configuration, the visible files and which credential would be used; calls no model |
| `/resume [feature]` | Continues a large change |
| `/continue` | Lists the [saved conversations](#saved-conversations) of this project, to open or delete one |
| `/autosave [on\|off]` | [Saves the conversation](#saved-conversations) as it goes, or stops. With nothing after it, it says which |
| `/exit` | Leaves |

A slash lists the commands, and what you write narrows the list to the ones that start so. The arrows move along it, Tab completes the one pointed at, Enter runs it and Esc closes the list.

**How it looks.** An answer is shown with its Markdown format, and the address of a link is always in sight; only web links can be opened. Diffs and the result of the checks are colored. A name such as `__init__.py` written without backticks loses its underscores, as in any Markdown.

**What it loaded.** Under its version and models, the screen names what it loaded, each part under its title. `[Context]` is the notes of the project its agents are given, the first there is of `AGENTS.md`, `CLAUDE.md` and `README.md`, and says so when they are too long and only their start is sent. `[Skills]` and `[Extensions]` are those of your [packages](#packages-beta), and are not shown when there are none.

**The status line.** Under everything, while you write, answer or wait:

```
Context ▰▰▱▱▱▱▱▱ 25% (133k to compact) · Spent 45k tokens, ~$0.123 · ergo-1.0
```

The model is that of the conversation, followed by its [effort](#models-and-efforts-of-each-agent) when one is sent, such as `claude-sonnet-5-5 · high`. It says how much of the model's window the conversation takes, in yellow from 80%, how many tokens are left before the older messages are summarized by themselves, and what every agent spent since the screen opened, with those that failed and `/compact`. Both change as a run ends, not during it. `/new` empties the context and not what was spent. When a run used a model without a known price only the tokens are shown. While [explorers work in the background](#delegating) it says how many, such as `2 agents`, and while commands run there, such as `1 job`.

**What it shows while it works.** What the agent thinks appears whole, in cyan italics, before what it does, and `[Reasoning redacted]` when its provider hides it; `Thinking...` shows under the history while the model is waited for, whether it gives its thoughts or not, and leaves nothing behind; the thoughts of the other agents are in their card once opened with Ctrl+O, and in [`/agents`](#the-agents). Only some models give their thoughts: the default one, Ergo, gave none when tried, Kimi K3.1 and gpt-oss do, and Claude only with an [effort](#models-and-efforts-of-each-agent) set. What the agent says between tools appears with its format, and each tool it uses has a glyph (`$` for a command, `≡` read, `✎` edit, `+` write, `⌕` grep, `⌖` find, `☷` ls), what it was asked, and a mark: `·` while it runs, `✓` once it ends well, `✗` when it fails and `–` when it was left without a result. Its shape says what kind it is:

| Tools | Shape | What it shows |
|---|---|---|
| `read`, `grep`, `find`, `ls` | One line with a bar at its left | Only the call, cut when it is long until Ctrl+O; the last 3 lines given when it fails |
| `edit`, `write`, `delegate` | A rounded card | Only the call, whole; the last 3 lines given when it fails |
| `bash` and any other | A block with a background | The last 5 lines given, and the time it took without that of your answers |

The bar and the frame are yellow, green, red or dim, as the mark says. The background says it too, though with only 256 colors just a failed one differs, and is painted only when the terminal answers that its own is dark: elsewhere the block has none. What a command prints may include private content of your files, and its last lines are shown without Ctrl+O. A command is always whole, going on over more rows when it is long, and one left running says `(in the background)` after it. Explorers, the planner, the worker and the reviewer have a purple card of their own that says who the work is delegated to (`Delegating worker`), with what they work on, their model and their last 3 steps. While several work at once each card shows only its last step, so they fit, and the bar over your message counts them (`3 agents · 12s`). Once one ends well its card is one line, with the name in purple, its steps, tokens, cost and time; one that failed keeps why and its last steps, and one you stopped is marked `–`. When the agent [delegated](#delegating) them itself, the card of its call comes after theirs, once they are done, such as `✓ delegate explorer: map the store, map the routes`. An explorer [in the background](#delegating) has no card of its own here, only one line once it ends: `✓ explorer · map the store · 4 steps · 41k tokens · ~$0.041 · 12s`, `✗` with why, or `–` when you stopped it. **Ctrl+O** opens all of it, what ended included, with everything each tool gave, and closes it again. The terminal may jump to the end when you do. Expanding shows what the model was given, which may include private content of your files.

<a id="the-agents"></a>**The agents.** `/agents`, or **Alt+A** at any time, also while one works (not over [Models and profiles](#models-and-efforts-of-each-agent)), opens a view over the whole terminal: the runs of this session on the left, those at work first and then the newest, and on the right all that the one pointed at did, as it does it, with its model, steps and time, and its tokens and cost once it ends. The conversation is not listed, so a change that needed no plan, no review and no [delegate](#delegating) leaves the list empty.

- The arrows, or `j` and `k`, choose the agent. Page Up and Page Down, or Ctrl-K and Ctrl-J, scroll what it did, and `f` follows it again.
- Enter, Tab or `F` gives it the whole width, where the arrows scroll, and Esc goes back. Under 60 columns the list and the agent are shown one at a time.
- `q`, Esc, Ctrl-C or Alt+A closes it. It stops nothing: Esc stops the work only once the view is closed.
- On an explorer at work [in the background](#delegating), `s` stops it, and the last line says so only then. The other agents are stopped with their message, with Esc.
- A question that comes while it is open waits under it, and the last line says so.
- `/new`, and `/continue` as it opens a conversation, empty the list. The list is not saved.

<a id="background-commands"></a>**Background commands.** For a server, a watcher or anything else that does not end by itself, the agent can leave a command running and go on. It is a command like any other: the same [rules](#commands), question and block. xsidian-shell waits a second, so one that fails as it starts is answered at once, and after that the agent reads what it printed and stops it when it needs to. It has no time limit and no input. Only the end of what it prints is kept, in memory. The delegates of the agent, the reviewer, the planner, the worker of a large change and the checks cannot leave one.

`/jobs`, or **Alt+J** at any time, opens the same kind of view as `/agents` over them: those running first and then the newest, each with its state, and for the one pointed at its whole command and what it printed. `s` stops it, with everything it started (`SIGTERM`, and `SIGKILL` two seconds later). Alt+A and Alt+J switch from one view to the other.

- When one ends by itself, the screen says so in one line, with its exit code and how long it ran.
- Each of your messages tells the agent which ones run, and which ended since it was last told.
- Esc stops the message and not them, and `/new` does not either. Leaving xsidian-shell stops all of them, by `/exit`, Ctrl-C, closing the terminal or an error.
- **What one changes later is not checked.** A message that changed files while some run says so. It can also leave the tree with uncommitted changes in the middle of a large change, and write `xsidian-shell.config.json` after the second in which it is put back. A process that leaves its group, as a daemon does, is not found and goes on.

**What the agent can do.** It reads any file that may not hold secrets, ignored or outside the project included; edits and writes files of the project; runs commands under [the same rules](#commands) as the rest of xsidian-shell, some of them [in the background](#background-commands); keeps a task list; asks you questions, with options or your own answer; reads the skills of your [packages](#packages-beta); and [delegates](#delegating) to other agents. It is given the same project notes as the other agents.

<a id="delegating"></a>**Delegating.** As in Gentle Shell, the agent can give work to fresh agents by itself, and wait for their reports or leave explorers [in the background](#in-the-background). It writes each task, as they do not see the conversation.

- **Explorers**, up to 3 at once, only read the project: not ignored files nor ones outside it. Each reports what it found, with `path:line`, and what it could not confirm. They use the model, turns and reading budget of exploring (`models.explore`, `limits.exploreTurns`).
- **A worker**, one at a time and alone, makes a change and runs commands: the same [rules](#commands), questions and blocks, and your [skills](#skills). It cannot delegate or leave a command running. It uses `models.work` and `limits.workTurns`. What it changes and runs counts as part of your message: it is checked and reviewed with it, `/commit` commits it, and the test it saw fail counts.
- The agent is told to explore when understanding needs more than a few lookups in files it is not going to edit, and to use a worker only for a big, independent piece or in a long conversation. It decides; no setting turns it off.
- **It can cost more.** Each delegate starts from nothing and reads for itself, and its tokens are added to your message's `Tokens:` line and to the status line, at the price of its own model. It can also cost less, as what an explorer read is not sent again with every later message.
- Esc stops those the message waits for, with it. `/agents` shows what each one did.

<a id="in-the-background"></a>**In the background.** When there is something useful to do or tell meanwhile, the agent can leave explorers working and answer you at once. You go on conversing. Only explorers: a worker always makes you wait. Up to 3 work at once.

- **A report starts a turn by itself**, which spends tokens with nobody asking, without a limit of turns. It starts only when nothing is written, no question is open and no view covers the screen, and says so: `Going on with the report of: map the store`. Reports that are ready go together. What the agent changes then is checked, reviewed against your last message and committed with `/commit`, as any other change.
- **With something written nothing starts.** What you write is not moved nor sent. If you send it, the reports go before it, marked as not yours; if you delete it, the turn starts then. What you type just as a turn starts stays in the message being written, and no turn starts while a message is [queued](#writing-while-it-works).
- Each report is handed over once. A report may be old: the agent is told which files changed since.
- **How to stop them.** `/agents` or Alt+A, and `s`, stops one, which the agent is told with your next message. `/new`, `/exit`, Ctrl-C while idle or while it works, and closing the terminal stop all of them, and their reports are dropped. Esc stops your message, or the turn that started by itself, and not them. `/model` and `/compact` leave them be.
- A turn that is stopped or fails after it was given the reports keeps them in the conversation. One that ends before leaves them for your next message, and does not start again by itself.
- Their tokens are in the status line, and in the line of each one. They are not in the `Tokens:` line of any message. They keep the model and limits they had when they started.

**A large task.** When the agent finds that a task could not be finished from your message and `git diff` alone (work for several sessions, a wait on something outside, parts you want delivered apart), it looks at the code, asks what only you can decide and, before changing anything, you are asked how to go on. Touching several parts is not enough.

- **Plan it in tasks** follows [Large changes](#large-changes): the document, your approval, one commit per task. The request written in it is what you said since the last change, in your words. It needs a clean tree, so with uncommitted changes it is not offered.
- **Do it here** has the agent do it in the conversation, with no plan.
- **Leave it** changes nothing.

After a plan, or `/resume`, the agent is told what was done and reads the files again.

**What happens after a message that changed files.** The `verify` commands run, or the ones it proposes. When one fails it goes back to the agent **without asking**, 3 attempts in all. The reply ends with the risk the agent named for the change, `Risk: none` when it saw none, so you know whether it is reviewed. When the change carries a [high risk](#review-of-risky-changes), a separate agent reviews it, reading what you wrote and not what the agent says it did; if it blocks the change, you are asked whether to spend a correction.

- With `verify` set, its commands also run before your first message, and again when the files changed in between. One that already fails is not tried again.
- You can converse on a tree with uncommitted changes: each message is judged by what it changed. The review compares with the last commit.
- `/commit` commits only the files xsidian-shell changed, and asks first about one that already had changes of yours. It refuses while something a review blocks is not fixed, or after a change that did not end well. It offers the same branches as a [small change](#small-changes).
- **Esc stops** the message, with its command, its checks or its review, and also a plan, a task or `/resume`: nothing more is committed, and `/resume` goes on with it. What was already changed stays in the tree, and the queued messages go back to the one being written. With the commands listed, Esc closes the list and stops nothing. [Explorers in the background](#in-the-background) go on.
- Enter sends, Alt+Enter or Ctrl-J adds a line, and the up arrow brings back an earlier message. One word is a message too, unless it is the name of a command; `continue` is a message.
- Esc cancels a question, which says no or stops. In a question with several answers, space marks and Enter sends.
- A question that comes while xsidian-shell works, or over a message being written, takes no key but Ctrl-C until about a second without typing, and says so. What you were typing cannot answer it.
- Ctrl-C cancels a question, clears the message, or leaves when there is none. While xsidian-shell works, with no message being written, it closes xsidian-shell and stops the command that runs, and those in the background.
- **The bar over your message** says what is being done: `✿ Waiting for input`, still, when it is your turn, and `Working…`, or the agent at work and for how long, with a flower and a light that move, while it works. It is still when the terminal is too short to show it.
- <a id="writing-while-it-works"></a>**You can write while it works.** Enter queues the message, and it is sent when the turn ends, each one as a turn of its own and in order, commands included. The first line of up to 3 of them is shown over what you write, then `+2 more`. What you have not sent stays there when the turn ends. While several agents work at once, the message is shown once you type something. When a turn ends on an error, such as a model that fails, or a large change does not finish, the queued messages go back to the one being written instead of being sent. A change whose checks fail is not such an error.
- Ctrl+O shows or hides what the agents did, also while one works or over a question, and keeps what you are writing.
- After each answer you see its tokens and how much of the model's window the conversation takes. Near the end of the window the older messages are summarized by themselves: a card says so, `Compacted · 184k → 22k tokens`, and Ctrl+O shows the summary, which is what the agent remembers from then on. `/compact` does it at once, and `/autocompact 150k` makes it happen from that size. What it remembers is what is [saved](#saved-conversations).
- Without a terminal, `xsidian-shell` shows the help.

### Saved conversations

The conversation of the screen outlives the program: a terminal that closes without warning loses at most the message in course. It is saved by default, the screen says so as it opens, and `/autosave off` turns it off.

**What is saved,** a file for each conversation, after each message (a stopped or failed one too), after a turn started by a report, `/commit`, `/compact`, `/judge` and a large change:

- What the agent remembers: your messages, its answers, the files it read and what its commands printed, and summaries in the place of what was summarized.
- The task list.
- What `/commit` goes by: the files changed and not committed, and what a review blocks.
- Where the project was: the commit, the branch and a hash of the change of each uncommitted file, never the change itself.
- The names of the background commands and explorers that were running.

A conversation is kept once you say something in it. Before that, what `/commit` goes by goes into the last saved one, or, with none, into one titled `(nothing said)` if there is something to commit. Not saved: approvals, which are asked again; the result of the checks, which run again; and background commands and explorers, which end with the program.

**What `/commit` goes by is of the project,** not of one conversation. Each time the screen opens, with `--continue` or without, it takes it from the last saved one, and when something was left to commit it says so in a line. `/continue` brings back the words, the messages and the tasks of another, and never lets through a commit that the screen would refuse.

**Where, and for how long.** In `~/.xsidian-shell/conversations/`, a folder for each project, outside all of them. Only your user can read the files. Each is kept 30 days, and at most 20 for each project; the others are deleted as the screen opens.

**They are not encrypted.** The file holds in clear what the agent read and what commands printed, so a secret a command printed may be in it. What has the shape of a key of Amazon Bedrock is taken out, and nothing else. The tools of the agents refuse the folder, and the [command rules](#commands) block the plain ways to it, with the same limit as for the key: they are not a sandbox.

**Going on with one.** `xsidian-shell --continue` opens the last one of the project, and `/continue` lists them, newest first, with the first thing you said and when. The one you pick replaces the conversation in course, which is saved first, and stops its [explorers in the background](#in-the-background), as `/new` does. [Background commands](#background-commands) go on. It then shows your last messages, the last answer, the tasks left, and what `/commit` would refuse.

- **The project is as it was:** everything goes on, `/commit` included.
- **It moved** (another commit or branch, or an uncommitted file that changed): you are told, and the agent is told to read the files again. A file it had changed, and that is not as it left it, is not committed until a message has it checked and reviewed. When that change had not ended well, or a review blocked it, a message that changes nothing does not finish it or lift the block, also when you fixed it by hand: ask the agent to go on with it, or commit it yourself.
- **What a review blocked stays blocked,** until a review finds it fixed or its files have no changes.
- The agent is told which background commands and explorers ended, and which reports it never got.
- With another model than the one it was held with, it goes on with the one in use, without the earlier thoughts.

**Deleting.** `/continue`, pick one and `Delete it`: what `/commit` goes by stays, also with `/autosave off`, in the newest of the others or in one titled `(nothing said)`, without anything you said in it. When that cannot be written, nothing is deleted. Deleting the folder `~/.xsidian-shell/conversations` deletes them all, and that too.

**Turning it off.** `/autosave off` applies at once and for every project, until `/autosave on`. Nothing more is written, and the files there are stay until they are 30 days old or you delete them. One saved before keeps the state it had then: what was blocked or changed afterwards is not in it, and a screen that opens still takes what `/commit` goes by from it. A screen already open in another terminal goes on saving until it is closed or told the same.

A save that fails is said and the conversation goes on. A file that is broken or from another version is named, not opened and not overwritten. The same conversation open in two terminals goes on as two files, and a screen that opens takes what `/commit` goes by from the one saved last.

A save takes longer with many uncommitted files: about 1.5 s with 150 of them and 3 s with 600. A program ended by a signal waits 2 s for it, so with that many the last message may be lost; the file stays whole.

### Choosing the model

`/model` lists the models of Amazon Bedrock that your account offers in your region, has enabled and can use tools, with their price and how much they remember, and the [models of your packages](#code-that-adds-models), by name. Type to search, Enter picks and Esc leaves it as it is. `/model sonnet` opens the list searching for that, `/model <id>` takes one by name and `/model default` goes back.

- **The one you pick runs the conversation alone**, which goes on with what was said. The triage, explorers, plans, workers and reviews keep [theirs](#models-and-efforts-of-each-agent).
- It lasts until you leave: the pick is not saved, and a [saved conversation](#saved-conversations) goes on with the model in use. `/model default` goes back to the one it would have without `/model`.
- **The models your account has not enabled are left out**, and the list says how many; the one in use is always there. `/model <id>` still takes one by name, as AWS may enable it on first use. Some providers, Anthropic among them, ask for a form first: until your account sends it, their models stay out. Being listed does not promise access: if Bedrock refuses, pick another.
- What is known of each model (name, window, longest answer and price) is a list that comes with xsidian-shell. A model newer than it is not listed until the list is updated, but `--model` and the configuration take its id.
- Listing needs `bedrock:ListInferenceProfiles`, `bedrock:ListFoundationModels` and `bedrock:GetFoundationModelAvailability`. Without the last every model is listed; without the others, write the id.
- The turn and reading limits were measured with Ergo. Another model may need more, do worse or cost much more.
- Without packages only Amazon Bedrock is used. A `provider/model` of a profile that no installed package gives is said, by profile and agent, and not used; written in `--model` or the configuration, it is an error before AWS is called.
- If AWS does not list its models and there are some of packages, the reason is shown and these are still offered.

### Models and efforts of each agent

Each agent may have a model and an effort, kept as profiles in `~/.xsidian-shell/profiles.json`, for every project. One profile is the default, and it counts for `xsidian-shell "<request>"` and `resume` too, which say so when it changes something.

`/commands` on the screen, then **Models and profiles**, opens a view over the whole terminal:

```
╭─ Models and profiles ──────────────────────────────────────────────────────────────────╮
│ [◉★ everyday *]  cheap  deep                        ◉ in use · ★ default · * not saved │
│                                                                                        │
│   Agent ▾             Model                                             Effort         │
│ › orchestrator        global.anthropic.claude-sonnet-5-5                high           │
│   xsidian-ai-explore  inherit → global.amazon.ergo-1.0                  –              │
│   xsidian-ai-plan     inherit → global.amazon.ergo-1.0                  –              │
│   xsidian-ai-triage   inherit → global.amazon.ergo-1.0                  –              │
│   xsidian-ai-verify   inherit → global.amazon.ergo-1.0                  low (not sent) │
│   xsidian-ai-worker   global.anthropic.claude-haiku-5-5 *               –              │
│   review-risk         inherit → global.amazon.ergo-1.0                  –              │
│   review-resilience   inherit → global.amazon.ergo-1.0                  –              │
│   review-readability  inherit → global.amazon.ergo-1.0                  –              │
│   review-reliability  inherit → global.amazon.ergo-1.0                  –              │
│   review-refuter      inherit → global.amazon.ergo-1.0                  –              │
│   review-validator    inherit → global.amazon.ergo-1.0                  –              │
│   judge-a             inherit → global.amazon.ergo-1.0                  –              │
│   judge-b             inherit → global.amazon.ergo-1.0                  –              │
│   judge-fix           inherit → global.amazon.ergo-1.0                  –              │
│                                                                                        │
│ The agent of the screen: it converses with you, edits and delegates.                   │
│ Model: global.anthropic.claude-sonnet-5-5                                              │
│ ←→ profile · ↑↓ row · Enter model · e effort · s save · u use · d default · n new      │
│ m menu · Esc/q close                                                                   │
╰────────────────────────────────────────────────────────────────────────────────────────╯
```

The tabs are the profiles. Each row of the table is an agent: `orchestrator` is the agent of the screen (`chat` in the file), `xsidian-ai-worker` makes the changes (`work`), and `explore`, `plan`, `triage` and `verify` are the others. The six `review-…` ones are those of [a review](#lenses-refuter-and-validator), with the same name in the file: **one left empty takes the model and the effort of `verify`**. The three `judge-…` ones are those of [`/judge`](#judging-a-change): left empty, the judges follow `verify` and `judge-fix` follows `work`. **The line of the columns, `Agent ▾`, can be pointed at too**: it stands for every agent, the orchestrator included. An empty row says `inherit` and what it comes to.

Enter and `e` open a small window over the table, titled with what it changes and for whom. Enter picks and Esc closes only the window:

```
│   Agent ▾          ╭─ Effort · orchestrator ──────────────────────╮     Effort         │
│ › orchestrator     │   Inherit                                    │     high           │
│   xsidian-ai-explor│   low                                        │     –              │
│   xsidian-ai-plan  │   medium                                     │     –              │
│   xsidian-ai-triage│ → high                                       │     –              │
│   xsidian-ai-verify│   xhigh                                      │     low (not sent) │
│   xsidian-ai-worker│   max                                        │     –              │
│                    │ ↑↓ · Enter picks · Esc back                  │                    │
│ The agent of the sc╰──────────────────────────────────────────────╯.                   │
```

| Key | What it does |
|---|---|
| `←` `→` | Goes to another profile |
| `↑` `↓` or `j` `k` | Goes to another row |
| Enter | Chooses the model of the row: from the list of [`/model`](#choosing-the-model) to search, `Inherit`, or `Custom model id…` to write one. When the list cannot be read, its reason is said and the last two stay. The list is asked for once while the view is open, and again after it could not be read. On `Agent ▾`, it sets the model of every agent |
| `e` | Chooses its effort: `Inherit` or a level its model takes, one under another. On `Agent ▾`, the levels every one of their models takes, for all of them; when theirs differ, it first offers to leave them as they are |
| `s` | Saves the profile. If it is the one in use, it applies at once |
| `u` | Uses what is seen in this session, unsaved changes included. Nothing is saved, and the pick of `/model` is forgotten |
| `d` | Asks, then saves it, makes it the default and uses it, as `u` does |
| `n` | A new profile: a copy of the one shown, what each agent runs with now, or an empty one |
| `m` | Renames, duplicates or deletes it. The default one is not deleted: make another one the default first |
| Esc, `q` | Esc closes the window, or the view when none is open. `q` closes the view, unless you are writing in the window. Ctrl-C closes it always. Both ask about unsaved changes, except Ctrl-C while something is being saved or applied, which does not wait for it |

- **What you change is a draft.** Each model and effort that is not saved is yellow and has a `*`, and so does the tab, until you save it or put it back as it was. Leaving a changed profile, by a tab or by closing, asks `Save`, `Discard` or `Stay`.
- **An effort that is not sent is dim and says `(not sent)`**, or `✗` in a narrow terminal: its model takes no such level, or `--model`, the project or `/model` put another model there. The line under the table says why for the row pointed at.
- Changing the model of a row drops an effort the new one does not take, and says so.
- **What you apply reaches every agent made from then on**, and the conversation moves to its model, keeping what was said. When that model cannot be opened the reason is said and nothing is changed. Those of the other agents are not opened until they run. Explorers already in the background keep what they started with.
- Discarding does not take back what `u` already gave the session: the view then says that the session does not have the profile as it is saved.
- While the view is open every key is its own: Alt+A and Alt+J do nothing.

The file can also be written by hand:

```json
{
  "default": "everyday",
  "profiles": {
    "everyday": {
      "chat": { "model": "global.anthropic.claude-sonnet-5-5", "effort": "high" },
      "verify": { "effort": "low" }
    }
  }
}
```

- Without the file there is one profile, `current`: empty, or with the model an earlier version saved with `/model` for every agent. Nothing is written until you save something.
- A name has letters, numbers, `.`, `_` and `-`, starts with a letter or a number and has up to 64. A file that is broken is an error that names it, and is left as it is.
- **Which model**, the first that names one: what `/model` picked in this session (the conversation only), the profile used in this session, `--model`, the `models` of the project's configuration, the default profile, `global.amazon.ergo-1.0`. A profile used in a session takes the place of the default one.
- **Effort** is how much a model is asked to think: `off`, `low`, `medium`, `high`, `xhigh` or `max`, each model taking only some. A row with a model gives its effort only to that model; a row without one, to whichever is used. It is sent only when the model takes that level, and the line under the screen then says it after the model. **The default model, Ergo, takes none.** More effort spends more tokens.
- Tried on Bedrock with Kimi K3.1 and the gpt-oss models. Not tried yet with Claude, GPT-5 and later, or GLM-5.3. With `high`, the small gpt-oss models wrote many times more tokens for the same answer.

## Small changes

A worker makes the change, then commands check it. It needs a terminal and a clean Git tree, so the diff at the end holds only what xsidian-shell did. With uncommitted changes, a request for a change stops right after it is sized, before asking anything.

- Each file the worker reads or edits is shown as it happens, so you can stop a run that is getting nowhere with Ctrl-C.
- Files are edited without asking, and so are commands run, including the checks and `format`. Each one is shown as it runs. **A delicate command asks first, and a destructive one is blocked**: see [Commands](#commands). The default answer to a question is no.
- A delicate check or `format` command can be approved for the whole run. That exact check is then not asked about again until the request ends. The approval of `format` covers it with any list of files. A command that names a path outside the project is asked about every time, and the question says so.
- With `format` set, the files that changed are given to it before the checks, without calling the model. If it fails or you refuse it, the report says so and the change goes on. A file that was not formatted before is formatted whole, so the diff can be larger.
- **Test first:** when the change alters behavior and your project can test it, the worker writes the tests, runs only those, in one command, and sees the new ones fail before making the change. xsidian-shell takes it as seen only if that command ran and failed between two edits, and then runs it again with the checks. The report says so, or why it was not shown; that alone does not change the result.
- **Which tests:** one for each rule you asked for, with the cases the rule names, and one for each existing behavior that uses the code being changed, to show it still works. No others. When they pass, the worker tidies what it wrote and runs them again. These are instructions to the model, and nothing checks that it followed them: read the diff. The agent of [the screen](#the-screen) is asked the same.
- **Help and documents:** when a change adds or changes a command, an option or a message, the worker, and the agent of the screen, are asked to update the help text and the documents of the project that describe it, so they are in the diff. Nothing checks that they did, and a review does not ask for it.
- The checks are the `verify` commands of the configuration. Without them, the worker proposes up to 3. When one fails, xsidian-shell shows the end of its output and asks before giving it to a new worker, 3 attempts in all. The new worker is given the files that output names, up to 5. A worker that did not finish gets the same offer when a check fails; if it is declined, or no check fails, the change ends as incomplete.
- With `verify` set, its commands also run **before** the worker. For each one that fails, xsidian-shell shows the output and asks for the command to run instead in this run, as in a large change. One that is kept and fails is not tried again and the worker is told not to chase it; the change then ends as not verified. If those commands leave files in the tree, xsidian-shell stops before writing anything.
- It ends with the diff and one of: verified, not verified, nothing changed, rejected, failed or incomplete. The last three exit with code 1, as does a change that could not start or a commit that failed.
- When it ends as verified or not verified, xsidian-shell offers to commit it, with a message the worker proposes and you can change. On your default branch you choose: a new branch named after the message, such as `fix/trial-copy`, or the branch you are on. The question starts on “No” when the change was not verified or its review was inconclusive. Files the checks created are asked about apart. **The commit runs no Git hooks**, and nothing is pushed.
- Without a commit, or to drop a change, use Git (`git restore` and, for new files, `git clean`).

The output of a failed check, up to its last 10,000 characters, is sent to Amazon Bedrock with the next attempt.

## Commands

The code decides, from the text of the whole line: what follows `&&`, `;` or `|`, what `$(...)`, `sh -c`, `eval` and `find -exec` run, and what comes after `env`, `sudo`, `timeout` or `xargs`. The strictest result wins. It follows the guards of gentle-shell.

| Result | Commands |
|---|---|
| Blocked | A recursive delete of `/`, the home folder or what is in it, `.` or `..`; `chmod -R 777`; `chown -R`; a Git command that changes the repository (`add`, `commit`, `push`, `reset`, `checkout`, `stash`, `rebase`, creating or deleting a branch...); showing, copying, sending, writing or deleting a file that may hold secrets (`cat .env`, `curl -d @.env`) |
| Asks | Any other recursive delete (in a review's copy, [a temporary folder of its own](#the-copy-where-a-review-runs-things) is not asked about), `find -delete`; SQL that deletes data, given to `psql`, `mysql`, `mariadb` or `sqlite3`; `npm`, `pnpm`, `yarn` or `bun publish`; `git -c`, `fetch`, `config` and any Git command not known to only read |
| Asks, with skills installed | A program that is downloaded and run: `npx` or `bunx` with `-y`, with a version or for a program the project does not have; the same with `npm exec` and `bun x`; `pnpm dlx`, `yarn dlx`, `pnpx`, `uvx`, `pipx run`, `npm create`; `curl` or `wget` piped into a shell or an interpreter |
| Runs | Everything else, reading Git commands included |

A file of secrets can be used without being shown: `docker compose --env-file .env up` and `. ./.env` run.

The file of [the saved API key](#signing-in-with-an-api-key) is one of them, also when a command does not name it. Blocked too: a pattern that reaches it (`cat ~/.xsidian-shell/*`), and reading or copying, with all that is in it, a folder that holds it: your home, one above it, or `~/.xsidian-shell` (`grep -r x ~`, `cp -r ~ elsewhere`, `tar -C ~ -cf - .xsidian-shell`, `find ~ -type f | xargs cat`). A `cd`, and the `-C` of `tar` and `git`, are followed. What leaves the key out runs, such as `--exclude-dir=.xsidian-shell` or `--include='*.ts'`, and so does listing names (`ls`, `du`, `find` alone). A `.xsidian-shell` folder of a project is another one.

`.env.example`, `.env.sample` and `.env.template` are templates, so commands may show and copy them. Copying one into `.env` or `.env.local` asks first, since it can replace real values; with `cp -n` it runs. The file tools of the agents still do not read them.

**This is not a sandbox.** It reads the command as text, so a script, a variable or a tool it does not know (`dropdb`, `psql -f`) can delete, send or read without a question.

## Large changes

A large change touches two or more layers, such as a database and an API, or could not be resumed from the request and the diff alone. It also needs a terminal and a clean Git tree.

1. A planner reads a little and writes `odd/tasks/<feature>.md`: specs, tasks and a log, in the format of gentle-shell. Its header names the commands that check the change (`Tests:`): the `verify` commands, or else the ones the planner found in your project, end-to-end tests included. It is given the commands that your `README.md`, `AGENTS.md` and `CONTRIBUTING.md` files, of any folder, run a test file with. On your default branch, xsidian-shell creates `feat/<feature>` first.
2. You approve it, ask for a change, or leave it for later. You can edit the file before approving. Approving commits it.
3. Before the first task the checks run on the untouched tree. For each one that fails, xsidian-shell shows the output and asks for the command to run instead: give another one, give the same one again after fixing what it needs, or leave the answer empty to keep it. Another command is judged like any other and is written in the header in a commit of its own; a command of `verify` is replaced for that run only, so fix it in the configuration. If a check still fails, xsidian-shell asks whether to start anyway. Each task is done by a new worker, checked like a small change, and committed together with the updated document. Then xsidian-shell asks whether to go on. The worker gets the files the task names with its first message, up to 60,000 characters in all, so it does not have to ask for them one by one. It is not handed them twice, and after 6 turns without trying to edit it can no longer read, except the files that did not fit, for 6 turns more.

```bash
xsidian-shell resume           # the feature with pending tasks on this branch
xsidian-shell resume budgets   # odd/tasks/budgets.md
```

On [the screen](#the-screen) it is `/resume [feature]`, and a large change also starts from the conversation, when the agent finds the task large, whatever it touches.

- The checks a task leaves are where the next one starts, so they are not run again in between. A check that was already failing cannot tell you about a new failure inside it: read the end of its output. With uncommitted changes there is no clean tree to compare with, so nothing runs before them.
- A task whose checks fail, or that is not finished, is not committed: its changes stay in the tree and the document is untouched.
- With uncommitted changes, `resume` lists them and asks whether they are the work of the next task. The same is asked before any task, so what you edit while approving or between tasks is not committed unnoticed. It can commit them without calling the model, after running the checks when there are any, let a worker finish them, or stop.
- A task that was not verified, or changed nothing, is recorded only if you say so.
- Files that appear while the checks run, such as coverage reports, are committed only if you say so.
- `resume` does not switch branches. It asks for approval again if the document is not committed as it is.
- Task statuses are those of gentle-shell. `pending` and `in progress` (or `in_progress`) are done in order, and a `dropped` task never is. At a `blocked` one xsidian-shell shows what it waits for and asks whether that is settled, so it is done now, whether to leave it and go on with the next one, or to stop. xsidian-shell cannot tell which tasks depend on it, so that is yours to judge.
- Only task lines like the ones xsidian-shell writes are read (`- T1 (S1) … Status: pending.`). A document with its tasks in a table or a checklist is left alone, and `resume` says how many it could not read when it finds nothing to continue.
- The report ends with the checks of the run that did not pass, if any.
- **Commits and branches run no Git hooks**, because the worker can edit what they call. xsidian-shell names the hooks it skipped. Put what they check in `verify`, or leave it to CI.
- xsidian-shell never pushes, deletes a branch or rewrites history.

### Changing your mind

Between tasks xsidian-shell asks whether to continue, change something or stop, and `resume` asks the same before it starts. It does not with uncommitted changes, nor when the next task is blocked: those have questions of their own. A finished feature takes a change too: `xsidian-shell resume <feature>`, on its branch, with the document committed and nothing uncommitted.

Say what you want changed. The planner reads a little and answers with only what changes. xsidian-shell puts it in the document, shows the lines, commits it as `docs(odd): change the plan of <feature>` and goes on without asking you to approve it, as gentle-shell does. It spends tokens.

- Only the requirements and tasks affected are rewritten. A done task among them is pending again and becomes a new commit; the rest stays as it was, letter for letter.
- Every changed requirement gets a task that does it. Only a task not done can be dropped.
- A rewritten task keeps its risks, so a change cannot skip a review. A reviewed feature with a risk is reviewed again once a task is done after the change.
- The checks in the header do not change. Add a new command there by hand.
- The log keeps what you asked for word for word, and what changed.
- If the change cannot be made, the document is left as it was and xsidian-shell exits with code 1.

## Review of risky changes

A change has a high risk when a mistake would be hard to detect, hard to undo, or reaches beyond the change: data, security, a contract others use, concurrency, delivery, or code no test covers. The list is the one of gentle-shell, so these do not count: saving new records, a development or test database that a seed or backup rebuilds, adding a flag, command or optional field, and a change to a contract that you asked for. Triage reports it. On a large change the planner marks each task (`Risk: item 2.` on its line); a risk of the header that no task marks applies to every task.

After the checks, a new agent gets what was asked, the requirements, the risks, the check results and the diff. It does not get what the worker said about its own work. It reads and runs commands in a [temporary copy](#the-copy-where-a-review-runs-things) of the project, where it tries the change with cases of its own and compares a failure with the project as it was before. When the change touches code that something you did not ask about also uses, it runs that in both and compares what comes out. It gives a verdict per requirement and lists findings; the code decides:

- **approved:** every requirement met and nothing blocks.
- **inconclusive:** something could not be checked, the diff was over 60,000 characters, or the reviewer or a [lens](#lenses-refuter-and-validator) failed. It never counts as approval: a large task is committed only if you say so. A small change shows it and exits as usual.
- **rejected:** a requirement is not met or a finding blocks. If you agree, a worker gets a correction, the checks run again and only what blocked is reviewed again. When that review sees the same problem still there, a second correction follows without asking; a new problem, or one it could not check, earns none. If it stands, nothing is committed and xsidian-shell exits with code 1.

A finding about a file that does not exist does not block. xsidian-shell offers no way to override a rejection: if you disagree, commit the change yourself and mark the task done in the document.

### Its tests

The reviewer proposes up to 5 test files, 20,000 characters in all. The program reads each file from the copy, not from the answer, and runs its command there; one that cannot run, or whose command sets a variable (it could choose which database the test empties), is left out. The check of a correction is told to look only at what blocked and at what the correction could have broken. As in gentle-shell, nothing keeps two of these tests from checking the same case.

- **approved:** another worker adds the ones that passed, as new files, and the checks and those tests run again. Anything else changed meanwhile makes the review inconclusive. A test that fails in your project fails the change.
- **rejected**, and you agree to the correction: the worker that corrects gets them, and the ones it adds are run with the checks. A second correction is given only the ones not in the project yet. One that failed and that the reviewer marks as showing an advisory finding is left out and only listed, as `failed, advisory`: it may ask for what contradicts your tests. If the check of a correction approves, the new ones it proposes and that passed are added as after an approval.
- Otherwise they are only listed, as the change may be dropped.

### Judging a change

`/judge`, on the screen, has a change looked at by two agents, whatever its risk. It never starts by itself.

- **What is judged:** what is not committed or, with nothing, everything your branch did since it left the default one. `/judge main` or `/judge HEAD~3` judges from there, what is not committed included. A diff over 150,000 characters is not judged, and nothing is spent.
- **The checks** of the project run first, once, and the judges are told what they gave.
- **Two judges** read it at once with the same task. Neither knows of the other, and they change nothing. What one of them calls a blocker is enough.
- **The correction:** you are asked once. An agent fixes only what blocks, and the checks run again. Advisory findings are shown and left to you.
- **The second look:** both judges say of each blocker whether it still happens. It is solved only when both say so. What still blocks gets one more correction, and there is no third.

It ends as `APPROVED`, when nothing blocks and every check passed, or as `ESCALATED`, with the reason: something still blocks, you refused the correction, a judge or a check failed, files changed while they read, or you stopped it. With no command to check the project it can be approved, and says that no check was run.

It commits nothing. `/commit` commits what was corrected, whatever the verdict. It still refuses when the correction ended badly, and what it refused before: a change that did not end well, or one a review blocks. Esc stops it all.

**It spends tokens on two agents, and on three more for each correction.** With Ergo, one cost about 0.03 USD on a tiny project with a correction, and 0.40 without one on a change of xsidian-shell itself, where it took 8 minutes. Give `judge-a` and `judge-b` different models in [Models and profiles](#models-and-efforts-of-each-agent) so that they do not miss the same things.

### Lenses, refuter and validator

As in gentle-shell, more agents look at a risky change after the reviewer. They only read, and see what the reviewer saw, not its answer.

- **Lenses.** The reviewer names the ones this change needs, from 1 to 4, and why. When it names none, all four run, at most 3 at once.

  | Lens | A mistake here could |
  |---|---|
  | `risk` | expose, lose or irreversibly change data, credentials, permissions or a contract others use |
  | `resilience` | show when something fails: errors, retries, timeouts, partial writes, load, concurrency |
  | `readability` | mislead who reads or depends on it: public APIs, output, messages, documents, structure |
  | `reliability` | change behavior that tests should pin |

- **Refuter.** When something blocks, one agent tries to disprove all of it at once. What it refutes becomes advisory, with the reason in the report; what it confirms or cannot tell still blocks. A blocker of the reviewer is not given to it when a test that shows one failed as the program ran it. An unmet requirement blocks whatever it says.
- **Validator.** It checks a correction, in a copy as the reviewer. No lens runs again.

A lens that does not finish keeps the change from being approved. If the reviewer itself fails, no lens runs. The final review of a feature has the reviewer and the validator only, as its risky tasks were read by the lenses.

**Each lens is one more reading of the change, and is paid for.** With Ergo, one cost about 0.005 USD on a tiny project and 0.11 to 0.14 on a change of xsidian-shell itself, and the four took 5 minutes. The report names the ones that ran, and each has its cost and its line in `/agents`. A change without a risk is not reviewed, so it runs none.

### The copy where a review runs things

The program makes it, in a temporary folder, and removes it afterwards: `work` holds the change and `baseline` the commit before it. Files that may hold secrets are in neither. Installed dependencies (`node_modules`, `.venv`, `venv`, `vendor`) are linked, not copied. Its commands get a new `HOME` and temporary folder and none of your environment variables, so no AWS or database credentials; one that names your project is blocked, and what a command leaves running is stopped. The table in [Commands](#commands) applies, so a delicate one asks you, except that the reviewer is not asked about removing a folder the same command made with `mktemp -d`.

- **The copy is not a sandbox.** A script can leave it, and a write through a link to a dependency reaches the installed one.
- Without your `.env` files, what needs them does not start. An editable Python install still points to your project. Submodules are empty.
- If your project changes during the review (an edit of yours counts), the change is not approved.
- When the copy cannot be made, the reviewer only reads, and the report says why.

### The whole feature

When no task is left, a feature with a risk, in its header or on a task, is reviewed once more: everything changed since the commit before its document, against every spec, up to 150,000 characters of diff. The reviewer gets the document without the log entries of the tasks. Specs that only `dropped` tasks cover are not asked for.

- **approved:** the log gets a `final review` entry, committed as `docs(odd): review <feature>`.
- **inconclusive:** xsidian-shell asks whether to close the feature anyway.
- **rejected:** if you agree, a worker gets a correction, the checks run and only what blocked is reviewed again, with a second one if the same problem is still there. When it holds, it is committed, in one commit with the log entry; one that was not verified is committed only if you say so. When it stands, the changes stay in the tree, the document is untouched and xsidian-shell exits with code 1.

It needs a clean tree. A review not made, because you stopped or it failed, is made by the next `resume`, on the branch the document names; `resume <feature>` also takes one by name.

## Packages (beta)

A package is an npm package that adds what does not come with xsidian-shell. None is installed by default. It can bring:

- **skills:** guides for one kind of work, such as a way of writing code or what to do about web forms. Those of [Pi packages](https://pi.dev/packages) work.
- **code that adds models**, so the agents can run on something other than Amazon Bedrock.

```bash
xsidian-shell add npm:@dietrichgebert/ponytail   # or npm:name@version, or ./folder
xsidian-shell packages                           # what is installed, what each skill is for and which bring code
xsidian-shell update --extensions                # the new versions of all, or update <package> for one
xsidian-shell remove @dietrichgebert/ponytail
```

- They are yours, not the project's: each is kept in `~/.xsidian-shell/packages/<name>/`, so every project gets them and cloning a repository brings none. Neither Pi, npm nor Bun is needed.
- The download is checked against the hash npm announces.
- A run reads what is installed as it starts. A package added while the screen is open counts from the next time you open it.
- **New versions:** as the screen opens, it asks npm for those of your packages and names them under `[Updates]`. It does not wait for the answer, gives up after 3 s and says nothing if that fails. Nothing is updated by itself.
- `update` installs them. It asks again before it saves code, and if you refuse, or there is no terminal, the version you had stays. A package follows the tag it was added with, `latest` unless you name another.
- Not updated: a package added from a folder or at a version (`npm:name@1.2.0`), and one installed before 2027-01-01, as where it came from was not kept. To make any of them follow npm, run `add npm:name` once.
- Without packages, xsidian-shell works and costs the same as before.

### Skills

- The agent of [the screen](#the-screen), the planner and the worker are told the name and the description of each skill, and read one, or one of its documents, when it fits. It is shown as `· read_skill ponytail`. The model decides which. The other agents, the reviewer included, do not get them.
- A request says them in a line, `Skills: ponytail`, and the screen under `[Skills]` as it opens.
- Of a package whose code is not saved, **only documents are saved** (`.md`, `.txt`, `.json`, `.yaml`).
- Not used: the extensions of Pi (`pi.extensions`), prompts, themes and the scripts of a skill. `add` says what it left out, a skill that depends on it will not work as written, and a package with nothing to use is not installed.
- A skill is text from a third party that a model reads and may follow. It grants no permission, but it can steer what the worker writes and runs: read a package before you add it. With skills installed, [downloading a program and running it asks first](#commands).
- The list of skills goes on every turn of those agents, so it costs tokens. It has at most 8,000 characters, and `packages` says what was left out.

### Code that adds models

**The code of a package runs inside xsidian-shell with all your permissions.** It can read your files and credentials, run anything and send data anywhere, past every check of [Commands](#commands). Add only what you trust.

- `add` warns and asks before anything is saved, and the default is no. Refused, or without a terminal, no code is saved: the skills alone are installed, and a package with none is not installed. Adding it again asks again.
- Accepted, the whole package is saved, except the `.env*`, `.npmrc`, `bunfig.toml` and lockfiles at its top, and the executable installs its dependencies (production ones, without peers). **No script of the package or of its dependencies runs.** If that fails, what was there stays.
- Only a request, `resume` and the screen load it, and say it: `Extensions: <names>. Their code runs with all your permissions.`, or under `[Extensions]` on the screen. `doctor`, `add`, `update`, `packages`, `remove`, `--help` and `--version` never do, so a package that breaks can always be removed.
- A package that cannot be loaded, takes more than 10 s or registers something invalid is named with the reason and adds nothing. The rest go on.
- Its models are named `<provider>/<model>` in `/model`, `--model`, `models` of the configuration and [profiles](#models-and-efforts-of-each-agent). No cost is estimated for them.
- `contextWindow` of the configuration can make their window smaller, not larger.

### Making a package

**[How to make a package](packages/xsidian-package-creator/skills/create-xsidian-package/references/guide.md)** goes step by step, from an empty folder to npm: a skill, which needs no code, and a model. It is part of a skill that makes them with you. From the folder of this repository, install it, then ask for the package you want:

```bash
xsidian-shell add ./packages/xsidian-package-creator
```

In short:

- `package.json` says what it brings: `"xsidian": { "skills": ["./skills"], "extensions": ["./index.ts"] }`. Each entry of `extensions` is the path of one file, without globs. With an `xsidian` field the `pi` one is not read.
- `xsidian-shell add ./folder` installs a package you are writing, without npm. It is a copy, without hidden files, `node_modules`, links or what may hold secrets, so add it again after a change.
- Publish it to npm with the keyword `xsidian-package`, so it can be told apart.

xsidian-shell does not run the extensions of Pi (`pi.extensions`), which are written for Pi: for them, use [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell). `packages` names a package installed before only for them, so you can remove it; `~/.xsidian-shell/pi`, where they kept their settings, can be deleted.

## Configuration

`xsidian-shell.config.json`, at the root of your project, is optional. So is every field. Unknown fields are rejected. A project that still has `xsidian.config.json`, the name before, stops until the file is renamed.

```json
{
  "aws": { "region": "us-east-2", "profile": "default" },
  "models": {
    "triage": "global.amazon.ergo-1.0",
    "explore": "global.amazon.ergo-1.0",
    "plan": "global.amazon.ergo-1.0",
    "work": "global.amazon.ergo-1.0",
    "verify": "global.amazon.ergo-1.0",
    "chat": "global.amazon.ergo-1.0",
    "review-risk": "global.amazon.ergo-1.0"
  },
  "verify": ["npm test"],
  "format": "npx prettier --write --ignore-unknown",
  "exclude": [".agents", ".claude", ".engram", ".codegraph"],
  "contextWindow": 200000,
  "compactAt": 150000,
  "limits": { "triageTurns": 4, "exploreTurns": 15, "planTurns": 8, "workTurns": 40, "verifyTurns": 12, "probeTurns": 20, "chatTurns": 100 }
}
```

| Field | Purpose | Default |
|---|---|---|
| `aws` | Region and profile. A [saved API key](#signing-in-with-an-api-key) is used instead of the profile | Your AWS environment |
| `models` | Model for each step, a Bedrock ID or the [`<provider>/<model>`](#code-that-adds-models) of a package; `chat` is the agent of the screen. `review-risk`, `review-resilience`, `review-readability`, `review-reliability`, `review-refuter` and `review-validator` are those of [a review](#lenses-refuter-and-validator), and take that of `verify` when left out. `judge-a`, `judge-b` and `judge-fix` are those of [`/judge`](#judging-a-change) | That of the [default profile](#models-and-efforts-of-each-agent), or `global.amazon.ergo-1.0` |
| `verify` | Commands that check a change. They run without asking, unless one is delicate | None: the worker proposes them on a small change, the planner on a large one |
| `format` | A command that takes file names, run on the changed files before the checks | None: nothing is formatted |
| `exclude` | Folders or files xsidian-shell never reads. A name matches at any depth; a value with `/` is a path from the root. It replaces the default list | `.agents`, `.claude`, `.engram`, `.codegraph` |
| `contextWindow` | Tokens an agent keeps in mind. Near that size its older messages are summarized. Each call sends all of it again, so a smaller one costs less | The window of the model, about a million for Ergo |
| `compactAt` | Tokens at which the conversation of the screen is summarized, from 20,000. Its window, and so the room for an answer, stays as it is, and the other agents are not touched. Each later call costs less, and detail of the older messages is lost sooner | What was chosen with `/autocompact`, or near the end of the window |
| `limits` | Maximum model turns per agent | `triageTurns` 4, `exploreTurns` 15, `planTurns` 8, `workTurns` 40, `verifyTurns` 12 (a review that only reads, each lens, the refuter and each judge), `probeTurns` 20 (a review that runs things in its copy), `chatTurns` 100 (each message of the screen) |

A terminal option wins over this file, which wins over the [default profile](#models-and-efforts-of-each-agent) and over what was chosen with `/autocompact`, which win over the default. What you choose in a session goes over that until you leave: a profile used with `u` or `d` wins over `--model` and this file, `/model` wins over all for the conversation, and `/autocompact` wins over `compactAt`. For credentials the order is [another](#signing-in-with-an-api-key): the key of `/login` wins over `aws.profile`, and `--profile` wins over the key. Never put credentials here.

## Security and privacy

- The agents of a request only read files inside the project that Git does not ignore.
- **The agent of the screen reads any file that may not hold secrets**, ignored or outside the project included, so a private file with an ordinary name can be sent to Amazon Bedrock. `exclude` is respected.
- A command is less strict than reading a file: `cat` of some credential files, or `env`, is not stopped, and what it prints is sent to Amazon Bedrock.
- Files that may hold secrets (`.env*`, private keys, `.npmrc`, credential files) are never listed, searched or read, even when tracked. The rule goes by file name: it does not detect a secret written inside a source file.
- **The key saved with `/login`** is sent by xsidian-shell only to Amazon Bedrock. It is not put in the environment, so no command, check, job or review copy gets it there. The file tools of the agents refuse its file, and the [command rules](#commands) block the plain ways to it: naming it, a pattern of it, and reading or copying a folder that holds it. **Those rules are not a sandbox: a command the agent writes on purpose can get to the file**, for instance through a variable, a script, a link, or a program or option the rules do not know, and what it prints is sent to the model. So can the code of a package. The file is in clear text on disk, as those of the AWS CLI are. Where that matters, use a short-term key, or AWS credentials that expire. `AWS_BEARER_TOKEN_BEDROCK` of your own environment does reach commands.
- **The conversations of the screen are saved** in clear text in your home folder, with what the agents read and commands printed. See [Saved conversations](#saved-conversations) to turn it off or delete them.
- **The code the agents read is sent to Amazon Bedrock.** Do not use xsidian-shell on repositories where that is not allowed.
- A change edits files without asking, only on a clean Git tree. It cannot write outside the project, through links, in `.git/`, or in files that are sensitive, excluded, ignored by Git or `xsidian-shell.config.json`.
- **No command changes `xsidian-shell.config.json`.** When one that xsidian-shell runs (the agent's, a check or `format`) rewrites, removes or creates it, it is put back and said. An edit of yours made while a command runs is undone too. A program a command leaves running, such as one in the [background](#background-commands), could still change it afterwards.
- **The skills of your packages are text a model reads in every project**, and **the code of a package you accept runs with all your permissions** in every request, `resume` and screen. Only what you `add` is used, and no code is saved without your yes. See [Packages](#packages-beta).
- **Most commands run without asking**, with your permissions, and can do anything you can, including reading your credentials or writing outside the project. Only what is listed in [Commands](#commands) asks or is blocked. The worker can edit the scripts and tests a check runs, and they run what was edited.
- **The `verify` and `format` commands of a project run as soon as you ask for a change.** Do not use xsidian-shell on a repository you do not trust.
- A review of a risky change runs the project's code and commands the model writes, in a copy that is [not a sandbox](#the-copy-where-a-review-runs-things).
- A large change commits on a branch other than the default one, without running Git hooks. xsidian-shell never pushes.

## Roadmap

- [x] **Phase 0:** an executable that talks to Bedrock.
- [x] **Phase 1:** configuration, safe project reading and `doctor`.
- [x] **Phase 2:** classify a request.
- [x] **Phase 3:** review the code per focus.
- [x] **Phase 4:** triage and routes, read only.
- [x] **Phase 5:** small changes, the first useful version.
- [x] **Phase 6:** large work: task document, commits and `resume`. Tried on a real project; gentle-shell can resume the document too.
- [x] **Phase 7:** a separate verifier for high-risk changes. It caught a permission check removed on purpose, with the tests passing.
- [x] **Probes:** the verifier runs its own cases in a temporary copy, and the project keeps its tests. In its trial, a review of a large feature used 19 of its 20 turns.
- [ ] **Packages (beta):** skills, and code that adds models. The model read the skill that fitted on some changes and not on others, and no benefit was seen yet. No package with models has been tried with a real one. Tools, MCP and commands of packages come later.

Details in [PLAN.md](PLAN.md).

## Development

```bash
bun check         # types and tests
bun run build
```

Tests spend no tokens.

Built with TypeScript and [Strands](https://github.com/strands-agents/harness-sdk).

## License

[MIT](LICENSE). Some of its code and texts come from other projects, with their own licenses: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
