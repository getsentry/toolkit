---
name: sentry-cli-wizard
version: 4.10.0-dev.0
description: Set up the Sentry SDK in your project interactively
requires:
  bins: ["sentry"]
  auth: true
---

# Wizard Commands

Set up the Sentry SDK in your project interactively

### `sentry wizard [<org>/<project>] [<integration>]`

Set up the Sentry SDK in your project interactively

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<org>/<project>] [<integration>]` | &lt;org&gt;/&lt;project&gt; to set up (skips the project picker), then the integration (skips the integration picker) |

**Flags:**
- `-f, --force - Change a project with uncommitted changes without asking, and install the SDK even when the package manager's checks fail`
- `--app-target <value> - Xcode app target that SnapshotPreviews uses, instead of picking one (apple-snapshots only)`
- `--hosted-test-target <value> - Hosted XCTest target that renders the snapshots, instead of picking one (apple-snapshots only)`
- `--answers <value> - JSON file of answers to the wizard's questions, keyed by question id ("-" reads standard input)`
- `--tracing - Answer yes to "Do you want to enable Tracing to track the performance of your application?" instead of asking; --no-tracing answers no`
- `--replay - Answer yes to "Do you want to enable Session Replay to get a video-like reproduction of errors during a user session?" instead of asking; --no-replay answers no`
- `--logs - Answer yes to "Do you want to enable Logs to send your application logs to Sentry?" instead of asking; --no-logs answers no`
- `--profiling - Answer yes to "Do you want to enable Profiling to track application performance in detail?" instead of asking; --no-profiling answers no`
- `--feedback - Answer yes to "Do you want to enable the User Feedback Widget to collect feedback from your users?" instead of asking; --no-feedback answers no (react-native only)`
- `--instrumentation-api - Answer yes to "Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware?" instead of asking; --no-instrumentation-api answers no (react-router only)`
- `--example - Answer yes to "Do you want to create an example page or component to test your Sentry setup?" instead of asking; --no-example answers no`
- `--pod-install - Answer yes to "Do you want to run pod install now?" instead of asking; --no-pod-install answers no (react-native only)`
- `--update-packages - Answer yes to "Do you want to update Sentry packages that are already installed to the latest version?" instead of asking; --no-update-packages answers no`
- `--run-formatters - Answer yes to "Do you want to run your project's formatters (Prettier, Biome) on the changed files?" instead of asking; --no-run-formatters answers no`
- `--mcp - Answer yes to "Do you want to add a project-scoped MCP server configuration for the Sentry MCP?" instead of asking; --no-mcp answers no`
- `--continue-unsupported - Answer yes to "Do you want to continue anyway when the setup isn't supported, such as an unsupported framework version or a missing package?" instead of asking; --no-continue-unsupported answers no`
- `--modify-config - Answer yes to "Should the wizard change existing Sentry configuration in your project files?" instead of asking; --no-modify-config answers no`
- `--install-package - Answer yes to "Do you want to install the packages the setup needs, such as the Sentry CLI?" instead of asking; --no-install-package answers no`
- `--build-command-confirmed - Answer yes to "Is the package.json script the wizard found your production build command (your build and deploy command, for Wrangler)?" instead of asking; --no-build-command-confirmed answers no`
- `--add-package-override - Answer yes to "Do you want to add an override for … version …?" instead of asking; --no-add-package-override answers no`
- `--enable-source-maps - Answer yes to "Source maps are disabled by … in …. Should the wizard remove this setting so that Sentry can un-minify your stack traces?" instead of asking; --no-enable-source-maps answers no`
- `--fastlane - Answer yes to "Found a Fastfile in your project. Do you want to configure a lane to upload debug symbols to Sentry?" instead of asking; --no-fastlane answers no`
- `--has-tool-config - Answer yes to "Do you have a … config file (e.g. …)?" instead of asking; --no-has-tool-config answers no`
- `--nuxt-4 - Answer yes to "Are you using Nuxt version 4?" instead of asking; --no-nuxt-4 answers no`
- `--react-router-reveal - Answer yes to "Would you like to try running … to generate entry files?" instead of asking; --no-react-router-reveal answers no`
- `--reduce-pii - Answer yes to "Sentry collects request data, user info, and other context by default. Do you want to reduce this to avoid sending personally identifiable information (PII)? More info: …" instead of asking; --no-reduce-pii answers no`
- `--tunnel-route - Answer yes to "Do you want to route Sentry requests in the browser through your Next.js server to avoid ad blockers?" instead of asking; --no-tunnel-route answers no`
- `--upload-after-build - Answer yes to "Do you want to automatically run the … script after each production build?" instead of asking; --no-upload-after-build answers no`
- `--use-detected-build-folder - Answer yes to "Detected one possible build folder. Use "…" as your build artifacts folder?" instead of asking; --no-use-detected-build-folder answers no`
- `--uses-ci - Answer yes to "Are you using a CI/CD tool to build and deploy your application?" instead of asking; --no-uses-ci answers no`
- `--wrangler-setup - Answer yes to "Do you want to proceed with the Wrangler setup?" instead of asking; --no-wrangler-setup answers no`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `outcome` | string | How the run ended: success, cancelled, aborted, needs-answer (see question) or error |
| `exitCode` | number | Exit code of the run |
| `integration` | string | Integration set up, once known |
| `org` | string | Organization slug, once known |
| `project` | string | Project slug, once known |
| `packages` | array | Packages installed or updated, with the package manager |
| `packages[].name` | string |  |
| `packages[].packageManager` | string |  |
| `files` | array \| null | Files the run changed, from git status before and after, relative to the repository root; null outside a git repository |
| `question` | object | The question the run stopped at, when outcome is needs-answer |
| `rerun` | object | When outcome is needs-answer, how to run again: target, the <org>/<project> to pass so a project the run created isn't created again, and answers for --answers: the answers this run was given, plus force, update-packages and modify-config set to keep what it already did. Add the question's answer to them |
| `messages` | array | What the wizard wrote while it ran, in order |
| `messages[].type` | string | Message type: log, step or snippet |
| `messages[].level` | string | Log level of a log message: info, success, warn, error or message |
| `messages[].message` | string | Text of a log or step message, without colors |
| `messages[].title` | string | Title of a note |
| `messages[].text` | string | A snippet message's text, to copy as it is |

**Examples:**

```bash
# Pick an integration and a project, then set it up
sentry wizard

# Set up Next.js, picking the project
sentry wizard nextjs

# Set up Next.js for a known org and project
sentry wizard my-org/my-project nextjs

# Set up Next.js without a terminal, with the answers in a file
sentry wizard my-org/my-project nextjs --answers answers.json

# Set up Next.js for a script or agent, writing a JSON object
sentry wizard my-org/my-project nextjs --answers answers.json --json

# Answer the question a --json run stopped at, and run it again
sentry wizard my-org/my-project nextjs --answers answers.json --json > run.json
jq '.rerun.answers + {"tunnel-route": true}' run.json | sentry wizard "$(jq -r .rerun.target run.json)" nextjs --answers - --json

# Set up Next.js for Spotlight, without a Sentry account
SENTRY_SPOTLIGHT=1 sentry wizard nextjs
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
