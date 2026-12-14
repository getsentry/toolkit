# @spotlightjs/spotlight

> **Deprecated. Use `sentry local`.** Spotlight is now the `sentry local`
> command of the [Sentry CLI](https://cli.sentry.dev):
>
> ```shell
> npx sentry local run -- npm run dev
> ```
>
> See [Migrating from Spotlight](https://cli.sentry.dev/migrating-from-spotlight/).

From version 5, this package only forwards the `spotlight` command to
`sentry local`, so existing `npx @spotlightjs/spotlight` commands and scripts
that run `spotlight` keep working:

```shell
# Runs `sentry local run -p 3000 -- npm start`
npx @spotlightjs/spotlight run -p 3000 npm start
```

It prints a deprecation notice on stderr, then runs `sentry local` from the
[`sentry`](https://www.npmjs.com/package/sentry) package it depends on, with
the old commands and flags translated:

| `spotlight`                        | `sentry local`                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| `spotlight`, `spotlight server`    | `serve`                                                                                 |
| `spotlight <port>`                 | `serve -p <port>`                                                                       |
| `spotlight tail [types…]`          | `serve`, with `-f error`, `-f transaction` or `-f log` for `errors`, `traces` or `logs` |
| `spotlight run [command…]`         | `run [-- command…]`                                                                     |
| `spotlight help [command]`, `-h`   | `[command] --help`                                                                      |
| `-p`, `--port <port>`              | `-p <port>`                                                                             |
| `-o`, `--open`                     | `-o`                                                                                    |
| `-d`, `--debug`, `SPOTLIGHT_DEBUG` | `--log-level debug`                                                                     |
| `-f`, `--format <format>`          | `-F <format>`; `md` becomes `human` and `logfmt` becomes `json`, with a notice          |
| `-A`, `--allowed-origin <origins>` | one `--allowed-origin` per comma-separated origin                                       |

`spotlight tail everything`, `all` and `*` add no filter. `attachments` has no
filter and is ignored with a notice. `spotlight mcp` and `--stdio-mcp` have no
replacement: they print how agents use `sentry local` instead and exit with 1.
MCP configs that run `npx -y @spotlightjs/spotlight mcp` stop working, so pin
Spotlight 4 to keep them: `npx -y @spotlightjs/spotlight@4 mcp`. Without
`-f json`, `tail` prints events to stderr, not stdout.
Other flags, commands and tail types pass through to `sentry local` unchanged,
with a notice. The exit code and signals pass through.

Spotlight 4's Node API, such as `setupSpotlight`, `startServer` and
`@spotlightjs/spotlight/sdk`, has no replacement: importing the package throws
an error that points to the migration guide. Version 4 stays on npm for anyone
who pins it.

## Development

`bin/spotlight.js` is the whole command, shipped as written, and `index.js` is
the module that throws. `pnpm run test` runs them against a stand-in `sentry`
package. It is released on its own, from the `packages/spotlight` Craft
workspace, not with the CLI.
