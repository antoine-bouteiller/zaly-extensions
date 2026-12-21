# Personal zaly extensions

My personal plugins for [zaly](https://github.com/folke/zaly), distributed as a resource pack. They port the parts of my [Pi extensions](https://github.com/antoine-bouteiller/pi-extensions) that zaly does not cover natively.

**Requires zaly running on Bun** (`bun install -g --trust @zaly/cli`): `@oh-my-pi/hashline` ships TypeScript sources and Bun APIs.

## Install

```text
/install https://github.com/antoine-bouteiller/zaly-extensions
```

For a local checkout, run `bun install` in it, then `/install /path/to/zaly-extensions`. Use `/resources` to turn single plugins off.

## Plugins

- `ask_user` — A tool that asks the user one multiple-choice question (2-5 options) in zaly's picker. A last option, "Write my own answer…", opens a text prompt; dismissing that prompt returns to the options. Dismissing the picker tells the model that the user declined. Outside an interactive UI, the tool tells the model to ask in plain text.
- `hashline` — Replaces the built-in `read` and `write` tools with hash-anchored versions from [`@oh-my-pi/hashline`](https://github.com/can1357/oh-my-pi/tree/main/packages/hashline). `read` returns `[path#TAG]` anchors, and `write` applies hashline patches that reject edits to stale or unseen lines. Images and PDFs are returned as attachments. Both tools ask zaly's permission system for every path, so protect files such as `.env` or `~/.ssh` with `permissions.read.deny`. The built-in `edit` tool stays available.
- `rules` — Loads `.md` and `.mdc` rules from `~/.claude/rules`, `~/.agents/rules`, and, in a trusted project, `.claude/rules` and `.agents/rules`. Rules without `paths` (or with `alwaysApply: true`) go into the system prompt. A rule with `paths` or `globs` is listed in the system prompt and its body is appended to the first successful `read`, `edit`, or `write` result for a matching file. It is injected again after the rule changes, after compaction, or after a session switch.
- `claude_code` — Registers each Claude Code command from `~/.claude/commands` and, in a trusted project, `.claude/commands` as a zaly action. `frontend/fix.md` becomes `/frontend:fix`. zaly runs only typed names made of letters, `_`, `:`, and `-`, so digits are spelled out: `v2/migrate.md` becomes `/v-two:migrate`. The action sends the command body as a user message, with `$ARGUMENTS` and `$1`, `$2`, … substituted; without placeholders, the arguments are appended as `ARGUMENTS: …`. Inline `!` shell commands and `@` file references in command bodies are not expanded.

## Not ported

zaly provides these natively: `webfetch` (`fetch`), `subagents` (`agent_spawn`, `subagent`), and `background_poll` (long `bash` commands continue in the background; `wakeup`).

zaly exposes no plugin hook for these: `provider_retry`, `meridian_session_affinity`, `prompt_rewind`, `copy_soft_wrap`, and the editor parts of `status_panel`.
