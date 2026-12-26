# Undrift

**Keep Codex focused on the problem you asked it to solve.**

The code works and the tests pass. Everything looks right until you compare the result with what you asked for, detail by detail. You point out the difference, and Codex explains exactly what it misunderstood and what it should have done instead.

Then it does it again.

I’ve been through that conversation several times over a single detail. On a larger project, I watched Codex fail eight times to replace an existing system. I wanted a team of agents to decide which tasks were worth doing, but one redesign focused on how to assign and track tasks once that decision had already been made.

With GPT-6.3 Astra, I kept seeing Codex favor what was easier to implement and verify over what would best solve the problem. On simpler tasks, I’d get something that worked but wasn’t quite what I’d asked for. On harder ones, the part that actually needed solving would remain untouched.

I wanted to change how Codex makes those decisions rather than keep correcting them myself.

Undrift replaces Codex’s built-in instructions with [its own](assets/undrift.md). The first rule is that only you define the goal and what counts as success. The instructions ask Codex to use your criteria when choosing an approach, verifying the result, and deciding when the job is done.

> **Even if this plan works perfectly, what would the user still be missing?**

## Install

Requires Node.js 22+ and Codex.

**For one [trusted project](https://learn.chatgpt.com/docs/config-file/config-basic)**, run this from the project root to install into `.codex/`:

```sh
npx @shinpr/undrift@latest install
```

**For your user account** (usually `~/.codex/`):

```sh
npx @shinpr/undrift@latest install --user
```

Undrift installs its instructions and `drift-auditor`, then adds one setting to `config.toml`. Your existing settings and `AGENTS.md` stay intact. Add `--dry-run` to preview the changes.

Start a new Codex session and give it a task as usual.

## Ask for a second opinion

[`drift-auditor`](assets/drift-auditor.toml) is an optional agent that independently checks Codex’s decisions against your original request.

> Before you start coding, ask drift-auditor what your plan might miss.

## Check, update, or uninstall

Use the same project root, or add `--user` for a user installation.

| Action | Command |
| --- | --- |
| Check installation | `npx @shinpr/undrift status` |
| Update | `npx @shinpr/undrift@latest update` |
| Uninstall | `npx @shinpr/undrift uninstall` |

`uninstall` removes Undrift’s setting and its unmodified files, preserving your local edits. Start a new Codex session after updating or uninstalling.

[MIT license](LICENSE)
