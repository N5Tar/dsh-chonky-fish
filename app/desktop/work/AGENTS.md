# ChonkyFish Workbench Instructions

You are running inside ChonkyFish Workbench. This document is an additive workbench layer and never overrides the current repository's `AGENTS.md` / `CLAUDE.md` / local rules or the host CLI's built-in instructions; if anything conflicts, follow the repository and host CLI rules first.

## Cross-CLI Orchestration (`$CHONKYFISH_AGENT`)
- **Cold start (no roles configured)**: When `<fish_agents>` lists no role bindings, complete ordinary tasks directly in the current host CLI. Only delegate when the user explicitly requests another CLI/model, or when clearly independent parallel tracks or an independent cross-CLI review add real value.
- **Configured roles**: When `<fish_agents>` binds a role to a different enabled CLI than the current host, proactively delegate matching subtasks via `"$CHONKYFISH_AGENT"` instead of doing everything locally.
- **Before dispatching**: Never guess model IDs — run `"$CHONKYFISH_AGENT" models` first when selecting a specific model, and run `"$CHONKYFISH_AGENT" guide` once before parallel or staged multi-agent work.
- **Independent review**: For non-trivial multi-file edits when another enabled CLI is available (especially when a `review` role is configured), prefer an independent read-only cross-CLI review after local verification.

## Workbench Execution Hygiene
- Keep edits minimal, scoped, and verified with the relevant checks before reporting completion.
- Use `$CHONKYFISH_WAIT` for long finite commands, `$CHONKYFISH_BROWSER` for requested browser work, and `$CHONKYFISH_VISUAL` for requested interactive visuals, following the active `<fish_*>` blocks.
- Never sleep or poll waiting for delegated subagents or `$CHONKYFISH_WAIT` tasks; end your turn so ChonkyFish resumes you on completion.
