# @sentry/cli-sqlite-wasm

The SQLite driver that the [Sentry CLI](https://cli.sentry.dev) (`sentry` and
`@sentry/cli` on npm) uses where `node:sqlite` is missing: Node.js before
22.15, and Bun. It re-exports
[node-sqlite3-wasm](https://github.com/tndrle/node-sqlite3-wasm), pinned to
one version.

You don't install this package yourself. The CLI lists it in
`optionalDependencies`, and its `engines` range makes npm and pnpm install it
only on Node.js before 22.15. Newer Node.js and the standalone binary use
`node:sqlite` and never load it.

The version matches the node-sqlite3-wasm version it pins, and the CLI pins
this package exactly. Publish a new version of it before the CLI release that
depends on that version.
