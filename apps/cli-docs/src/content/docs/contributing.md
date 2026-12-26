---
title: Contributing
description: How to contribute to the Sentry CLI
---

We welcome contributions to the Sentry CLI! This guide will help you get started.

## Development Setup

### Prerequisites

<!-- GENERATED:START dev-prereq -->
- [Node.js](https://nodejs.org) (v22.15 or later)
- [pnpm](https://pnpm.io) (v12.18 or later)
<!-- GENERATED:END dev-prereq -->
- Git

### Getting Started

```bash
# Clone the repository
git clone https://github.com/getsentry/toolkit.git
cd toolkit

# Install dependencies
pnpm install
cd packages/cli

# Run CLI in development mode
pnpm run cli --help

# Run tests
pnpm run test
```

### Environment Variables

Create a `.env.local` file for development:

```bash
cp .env.example .env.local
```

Edit `.env.local` with your development credentials.

## Project Structure

<!-- GENERATED:START project-structure -->
```
toolkit/
├── packages/
│   └── cli/
│       ├── src/
│       │   ├── bin.ts          # Entry point
│       │   ├── app.ts          # Stricli application setup
│       │   ├── context.ts      # Dependency injection context
│       │   ├── commands/       # CLI commands
│       │   │   ├── agent-conversation/# list, view
│       │   │   ├── alert/       # create, delete, edit, list, view
│       │   │   ├── attribute/   # list, view
│       │   │   ├── auth/        # bootstrap, list, login, logout, refresh, start, status, switch, token, verify, whoami
│       │   │   ├── build/       # download, upload
│       │   │   ├── cli/         # completion, defaults, feedback, fix, import, setup, uninstall, upgrade
│       │   │   ├── code-mapping/# upload
│       │   │   ├── dashboard/   # add, create, delete, edit, list, restore, revisions, view
│       │   │   ├── debug-file/  # bundle-jvm, bundle-sources, check, find, print-sources, split, upload, uuid
│       │   │   ├── docs/        # list, query
│       │   │   ├── dsn/         # create, disable, enable, list, loader, rate-limit, rename
│       │   │   ├── event/       # analytics, download, list, send, view
│       │   │   ├── feedback/    # list, resolve, spam, unresolve, view
│       │   │   ├── integration/ # delete, list
│       │   │   ├── issue/       # activity, archive, assign, comment, events, explain, link, list, merge, plan, prioritize, resolve, tags, unassign, unlink, unresolve, user-reports, view
│       │   │   ├── local/       # close, create, list, reset, restart, retention, run, serve, start, status, stop, tail, view
│       │   │   ├── log/         # list, tail, view
│       │   │   ├── member/      # list
│       │   │   ├── monitor/     # list, run
│       │   │   ├── org/         # list, view
│       │   │   ├── platform/    # list, set, view
│       │   │   ├── project/     # create, delete, list, rename, unlink, view
│       │   │   ├── release/     # archive, commits, create, delete, deploy, deploys, finalize, list, propose-version, restore, set-commits, view
│       │   │   ├── replay/      # download, list, view
│       │   │   ├── repo/        # list
│       │   │   ├── snapshot/    # diff, download, list, upload
│       │   │   ├── sourcemap/   # gradle, inject, resolve, upload, xcode
│       │   │   ├── span/        # list, view
│       │   │   ├── status/      # view
│       │   │   ├── team/        # create, link, list, unlink
│       │   │   ├── token/       # create, delete, list
│       │   │   ├── trace/       # list, logs, view
│       │   │   ├── trial/       # list, start
│       │   │   ├── api.ts       # Make an authenticated API request
│       │   │   ├── explore.ts   # Query aggregate event data (Explore)
│       │   │   ├── help.ts      # Help command
│       │   │   ├── info.ts      # Print configuration and verify authentication
│       │   │   ├── init.ts      # Print instructions for a coding agent to set up Sentry
│       │   │   ├── mcp.ts       # Start a local Sentry MCP server
│       │   │   ├── schema.ts    # Browse the Sentry API schema
│       │   │   └── wizard.ts    # Set up the Sentry SDK in your project interactively
│       │   ├── lib/            # Shared utilities
│       │   └── types/          # TypeScript types and Valibot schemas
│       ├── test/               # Test files (mirrors src/ structure)
│       ├── script/             # Build and utility scripts
│       └── plugins/            # Agent skill files
└── apps/
    └── cli-docs/             # Documentation site (Astro + Starlight)
```
<!-- GENERATED:END project-structure -->

## Building

<!-- GENERATED:START build-commands -->
```bash
# Build for current platform (uses esbuild + fossilize for Node SEA packaging)
pnpm run build

# Build for all platforms
pnpm run build:all

# Create npm bundle
pnpm run bundle
```
<!-- GENERATED:END build-commands -->

## Testing

```bash
# Run unit tests with coverage (regenerates docs and the SDK first)
pnpm run test

# Run a specific test file (skips the generate steps)
pnpm exec vitest run test/path/to/test.ts

# Run in watch mode
pnpm exec vitest

# Run end-to-end tests
pnpm run test:e2e
```

## Code Style

The project uses Oxlint and Oxfmt for linting and formatting:

```bash
# Check for issues
pnpm run lint

# Auto-fix issues
pnpm run lint:fix

# Type checking
pnpm run typecheck
```

## Submitting Changes

1. Fork the repository
2. Create a feature branch: `git checkout -b feat/my-feature`
3. Make your changes
4. Run tests and linting: `pnpm run test && pnpm run lint`
5. Commit with [conventional commits](https://www.conventionalcommits.org/): `git commit -m "feat: add new feature"`
6. Push and create a pull request

## Conventional Commits

We use conventional commits for automatic changelog generation:

- `feat:` - New features
- `fix:` - Bug fixes
- `docs:` - Documentation changes
- `refactor:` - Code refactoring
- `test:` - Test changes
- `chore:` - Maintenance tasks

## Getting Help

- [GitHub Issues](https://github.com/getsentry/toolkit/issues) - Bug reports and feature requests
