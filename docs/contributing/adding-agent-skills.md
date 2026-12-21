# Adding Agent Skills

The MCP server serves agent skills through the MCP Skills extension
(SEP-2640): an agent lists them with `skills/list` and reads their files as `skill://`
resources. Every session, on stdio and remote HTTP, gets the same skills.
They are instructions for the agent, not tools, so they do not count toward
the tool budget, and they do not depend on the session's access grants.

## Layout

Each skill is a folder under the repo's top-level `skills/` folder, in the
[Agent Skills](https://agentskills.io/specification) format:

```
skills/
  sentry-opentelemetry/
    SKILL.md              # frontmatter `name` must equal the folder name
    references/*.md       # optional, linked from SKILL.md
```

- Name skills `sentry-<topic>`. Agents install skills into one shared
  folder, so the prefix keeps ours from colliding with a user's own.
- Keep `SKILL.md` short and move detail into `references/`. An agent loads
  `SKILL.md` when the frontmatter `description` matches the task, and reads a
  reference only when it needs it.
- Write for any agent: do not assume MCP tool names or CLI commands unless
  the skill is about them.
- `skills/` is excluded from `oxfmt`, so a commit hook cannot reformat a file
  after its digest is generated.

## Build

`pnpm --filter @sentry/mcp-core generate-agent-skills` builds
`packages/mcp-core/src/agentSkills.json`, with each skill's entry, file
digests, and file text. The build fails on a skill that breaks the Agent
Skills rules. `prebuild`, `pretest`, and the pre-commit hook run it, and
`pnpm run check:generated` fails CI when the committed bundle is stale.

`src/server.agent-skills.test.ts` checks that the server advertises the
extension and serves every listed file with its digest.
