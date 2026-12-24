

## Setting up Sentry interactively

`sentry wizard` sets up the Sentry SDK in the project in the current
directory. It asks a few questions, installs the SDK for your framework,
writes its configuration, and sets up source map or debug file uploads. It
takes an optional `<org>/<project>` first, then an optional integration:

- Pass an integration, such as `nextjs`, to skip the integration picker. Any
  case and `-`, `_` or `.` separators work: `reactNative` and `react_native`
  are `react-native`, and `next.js` is `nextjs`.
- Pass `<org>/<project>` first to skip the org and project pickers, or
  `<org>/` to pick only the project. Without it, the wizard asks; it doesn't
  detect a project from your files.
- An integration id is never read as a project or org, and a single bare
  word is always read as an integration. Write a project or org with a `/`:
  `my-org/my-project`, `my-org/`, or `/my-project`. For a project spelled
  like an integration, write `my-org/nextjs`.
- `-f`/`--force` changes a project with uncommitted changes without asking,
  and installs the SDK even when the package manager's checks fail.
- Every question has an id. A yes/no question's flag is named after it:
  `--replay` answers yes and `--no-replay` answers no, in every wizard that
  asks it. `--answers <file>` answers any question; see
  [Answering questions](#answering-questions). The wizard still asks the
  questions nothing answered.
- For `apple-snapshots`, `--app-target` and `--hosted-test-target` name the
  Xcode app target and hosted XCTest target to use instead of picking them.
  Without a terminal, the wizard uses the only target or stops with the list,
  so pass these when the project has several.

Without a terminal, the wizard skips the questions that its arguments and
flags answer, such as `<org>/<project>`, the integration, or `--app-target`.
When it reaches a question that nothing answered and its input has ended
(`/dev/null` or a closed pipe, as in CI or a coding agent's shell), it stops
there with exit code 1 instead of finishing as if it had succeeded, and names
the question's id and how to answer it. Changes it made before that question
stay. Every wizard ends by asking whether to add a project-scoped MCP server
configuration, after all its changes are made, so pass `--no-mcp` to let such
a run finish with exit code 0.

Some steps only a person at a terminal can do, such as pasting a snippet the
wizard couldn't add itself, checking that the build writes source maps, or
copying a configuration to the clipboard. These aren't questions: they have
no flag or `--answers` key. Without a terminal, the wizard doesn't stop at
them; it prints each as a `Follow-up:` line to do after the run.

A few answers the wizard finds in the project instead of asking, such as
whether it builds in CI, from a CI config (`.github`, `.gitlab-ci.yml`,
`Jenkinsfile`, …). A flag or the
`--answers` file still wins.

It logs in with your `sentry auth login` account, or starts a login when you
have none, on the Sentry instance the rest of the CLI uses: `SENTRY_URL`, or
the stored login's. To use a self-hosted instance, log in to it first with
`sentry auth login --url`.

Set `SENTRY_SPOTLIGHT=1` to set up Spotlight for local development instead,
with no Sentry account or login. Telemetry follows the CLI's settings
(`SENTRY_CLI_NO_TELEMETRY`, `DO_NOT_TRACK`, `sentry cli defaults`), and the
global `--verbose` flag shows the wizard's debug output.

`sentry wizard` changes your project's files. To have a coding agent set up
Sentry instead, run `sentry init`, which prints the agent's setup guide and
changes nothing.

## Answering questions

`--answers <file>` reads a JSON object whose keys are question ids and whose
values answer them. `--answers -` reads it from standard input, which then
can't answer prompts, so the wizard stops at any question the object leaves
out. A yes/no flag wins over the file.

```json
{
  "$schema": "https://cli.sentry.dev/schemas/wizard-answers.json",
  "tracing": true,
  "replay": false,
  "package-manager": "pnpm",
  "mcp-editors": ["cursor"],
  "mcp": false
}
```

- A yes/no question takes `true` or `false`.
- A question with options takes an option's value. Where the table lists no
  values, the options are worked out during the run, such as the package
  managers or the project's scripts. For an option that stands for something
  bigger than its name, such as a package manager or a project, its label
  works too, in any case: `pnpm`, `yarn v1`, or `my-org/my-project`.
- A question that takes several options takes a list.
- A question that asks for text takes a string, which the prompt checks as it
  would a typed answer.

The file is checked before the wizard changes anything, except for options
worked out during the run, which are checked when the question comes up.
The wizard checks the file with its own list of questions and never fetches
`"$schema"`, which is only for editors. That URL serves the JSON Schema of the
latest release; `sentry schema wizard answers --json` prints the one for the
installed version.
`…` in a question stands for a part filled in during the run, such as a file
or package name.

<!-- GENERATED:START wizard-questions -->
| Id | Answer | Question |
| --- | --- | --- |
| `tracing` | `true` or `false` | Do you want to enable Tracing to track the performance of your application? |
| `replay` | `true` or `false` | Do you want to enable Session Replay to get a video-like reproduction of errors during a user session? |
| `logs` | `true` or `false` | Do you want to enable Logs to send your application logs to Sentry? |
| `profiling` | `true` or `false` | Do you want to enable Profiling to track application performance in detail? |
| `feedback` | `true` or `false` | Do you want to enable the User Feedback Widget to collect feedback from your users? |
| `instrumentation-api` | `true` or `false` | Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware? |
| `example` | `true` or `false` | Do you want to create an example page or component to test your Sentry setup? |
| `pod-install` | `true` or `false` | Do you want to run pod install now? |
| `update-packages` | `true` or `false` | Do you want to update Sentry packages that are already installed to the latest version? |
| `run-formatters` | `true` or `false` | Do you want to run your project's formatters (Prettier, Biome) on the changed files? |
| `mcp` | `true` or `false` | Do you want to add a project-scoped MCP server configuration for the Sentry MCP? |
| `continue-unsupported` | `true` or `false` | Do you want to continue anyway when the setup isn't supported, such as an unsupported framework version or a missing package? |
| `modify-config` | `true` or `false` | Should the wizard change existing Sentry configuration in your project files? |
| `install-package` | `true` or `false` | Do you want to install the packages the setup needs, such as the Sentry CLI? |
| `build-command-confirmed` | `true` or `false` | Is the package.json script the wizard found your production build command (your build and deploy command, for Wrangler)? |
| `force` | `true` or `false` | Do you want to continue when the project isn't in a git repository or has uncommitted changes? |
| `add-package-override` | `true` or `false` | Do you want to add an override for … version …? |
| `angular-version` | text | Please enter your installed Angular major version (e.g. 18 for Angular 18) |
| `build-artifacts-path` | text | Where are your build artifacts located? |
| `build-command` | one option | Which … command in your package.json builds your application for production? |
| `build-tool` | one option: `"angular"`, `"create-react-app"`, `"wrangler"`, `"webpack"`, `"vite"`, `"esbuild"`, `"rollup"`, `"tsc"`, `"sentry-cli"`, `"no-tool"` | Which framework, bundler or build tool are you using? |
| `deploy-command` | one option | Which … command in your package.json builds your worker and deploys it? |
| `detected-build-folder` | one option | Detected multiple possible build folders. Is one of these your build artifacts folder? |
| `enable-source-maps` | `true` or `false` | Source maps are disabled by … in …. Should the wizard remove this setting so that Sentry can un-minify your stack traces? |
| `example-component-path` | text | Where should we create the example component? |
| `fastlane` | `true` or `false` | Found a Fastfile in your project. Do you want to configure a lane to upload debug symbols to Sentry? |
| `fastlane-lane` | one option | Select lane to add Sentry to: |
| `gradle-build-file` | text | Unable to find your app's directory. Please enter the relative path to your app's build.gradle file from the root project |
| `gradle-project` | one option | Which project do you want to add Sentry to? |
| `has-tool-config` | `true` or `false` | Do you have a … config file (e.g. …)? |
| `hosted-test-target` | one option | … |
| `integration` | one option | What do you want to set up? |
| `mcp-editors` | a list of options: `"cursor"`, `"vscode"`, `"claudeCode"`, `"openCode"`, `"jetbrains"`, `"other"` | Which editor(s) do you want to configure? |
| `missing-build-artifacts` | one option | We couldn't find build artifacts at "…". What would you like to do? |
| `nuxt-4` | `true` or `false` | Are you using Nuxt version 4? |
| `org` | one option | Select your Sentry organization. |
| `package-manager` | one option | Please select your package manager. |
| `project` | one option | Select your Sentry project. |
| `project-name` | text | What should the new project be called? |
| `react-router-reveal` | `true` or `false` | Would you like to try running … to generate entry files? |
| `reduce-pii` | `true` or `false` | Sentry collects request data, user info, and other context by default. Do you want to reduce this to avoid sending personally identifiable information (PII)? More info: … |
| `run-framework-wizard` | one option: `"redirect"`, `"continue"`, `"stop"` | Do you want to run the … wizard now? |
| `sveltekit-tracing` | one option: `"exit-to-upgrade"`, `"install-with-kit-tracing"`, `"install-without-kit-tracing"` | Do you want to continue anyway? |
| `tool-config-path` | text | Please enter the path to your … config file: |
| `tunnel-route` | `true` or `false` | Do you want to route Sentry requests in the browser through your Next.js server to avoid ad blockers? |
| `upload-after-build` | `true` or `false` | Do you want to automatically run the … script after each production build? |
| `use-detected-build-folder` | `true` or `false` | Detected one possible build folder. Use "…" as your build artifacts folder? |
| `uses-ci` | `true` or `false` | Are you using a CI/CD tool to build and deploy your application? |
| `wrangler-setup` | `true` or `false` | Do you want to proceed with the Wrangler setup? |
| `xcode-project` | one option | Which project do you want to add Sentry to? |
| `xcode-target` | one option | … |
<!-- GENERATED:END wizard-questions -->

## Running from a script or agent

With `--json`, the wizard never asks a question. It writes one JSON object to
standard output when the run ends, however it ends, instead of its terminal
output:

- `outcome`: `success`, `cancelled`, `aborted`, `needs-answer` or `error`,
  and `exitCode`.
- `integration`, `org` and `project`, once known, and the `packages` it
  installed with their package manager.
- `files`: the files it changed, from `git status` before and after the run,
  relative to the repository root, or `null` outside a git repository. A file
  that was already changed counts only if the run changed it again.
- `question`, when a question nothing answered stopped the run: its `id`, the
  kind of `answer` it takes, its `options` and `default`, and a `hint` saying
  how to answer it. The run then exits with code 1.
- `rerun`, with `question`: how to run the wizard again. `target` is the
  `<org>/<project>` the run set up, once known, so a project it created isn't
  created again. `answers` holds the answers it was given, plus `force`,
  `update-packages` and `modify-config` set to keep what it already did:
  continue with the files it changed, keep the packages it installed, and
  keep the Sentry config it wrote. An answer you gave for one of those wins.
- `messages`: what the wizard logged as it ran, in order: `log` messages
  with a `level`, the `step`s it started, and `snippet`s to copy as they
  are, all without colors.

To answer the `question`, add its answer under its `id` to `rerun.answers`,
and pass them to `--answers` (`-` reads them from standard input) with
`rerun.target` as the target. The run starts over, but it doesn't redo what
the last one did, and the questions answered before stay answered. The
wizard's examples show this with `jq`. A Next.js run whose answers file
gives the package manager and `reduce-pii` ends with:

```json
{
  "outcome": "needs-answer",
  "exitCode": 1,
  "integration": "nextjs",
  "packages": [{ "name": "@sentry/nextjs@^11", "packageManager": "npm" }],
  "files": ["package-lock.json", "package.json"],
  "question": {
    "id": "tunnel-route",
    "answer": "boolean",
    "message": "Do you want to route Sentry requests in the browser through your Next.js server to avoid ad blockers?",
    "options": [
      { "value": true, "label": "Yes" },
      { "value": false, "label": "No" }
    ],
    "default": true,
    "hint": "pass --tunnel-route or --no-tunnel-route"
  },
  "rerun": {
    "answers": {
      "force": true,
      "update-packages": false,
      "modify-config": false,
      "package-manager": "NPM",
      "reduce-pii": false
    }
  },
  "messages": [
    { "type": "log", "level": "info", "message": "Please select your package manager. NPM (--answers)" },
    { "type": "step", "message": "Installing @sentry/nextjs with NPM." },
    { "type": "log", "level": "success", "message": "Installed @sentry/nextjs with NPM." },
    { "type": "log", "level": "info", "message": "Sentry collects request data, user info, and other context by default. Do you want to reduce this to avoid sending personally identifiable information (PII)? no (--answers)" }
  ]
}
```

With `jq`, `.outcome` says how it ended, `.question.id` names what to answer
next, `.rerun.answers` is what to pass next, and `.files[]?` lists the
changed files.

## Coming from `@sentry/wizard`

`sentry wizard` takes the same integration ids as `npx @sentry/wizard -i`,
but not most of its flags or its `SENTRY_WIZARD_*` environment variables:

| `@sentry/wizard`                       | `sentry wizard`                                  |
| -------------------------------------- | ------------------------------------------------ |
| `-i nextjs`                            | `nextjs`                                         |
| `--org my-org --project my-project`    | `my-org/my-project`, before the integration      |
| `--url`, `-u`, `--saas`                | `sentry auth login --url`, or `SENTRY_URL`       |
| `--spotlight`                          | `SENTRY_SPOTLIGHT=1`                             |
| `--force-install`, `--ignore-git-changes` | `-f`/`--force`                                |
| `--disable-telemetry`                  | `SENTRY_CLI_NO_TELEMETRY=1` or `DO_NOT_TRACK=1`  |
| `--debug`                              | `--verbose` or `--log-level debug`               |
| `--app-target`, `--hosted-test-target` | The same flags                                   |
| `--non-interactive`                    | Automatic when stdin is not a terminal           |
| `--xcode-project-dir`                  | Run the wizard in that directory                 |
| `--signup`, `--promo-code`, `--coming-from` | Sign up at https://sentry.io/signup/ first  |

The Cordova and Electron wizards were retired. Follow their setup guides in
the Sentry docs instead.

Flows that uploaded source maps with `@sentry/cli`, such as Angular, now
install the `sentry` package instead. The `sentry:sourcemaps` script they add
to `package.json` runs `sentry sourcemap upload` on your build output, which
injects debug IDs before it uploads. The wizard writes your org, project and,
on self-hosted Sentry, URL to the `[defaults]` section of the project's
`.sentryclirc`, next to the auth token, and adds the file to `.gitignore`. In
CI, set `SENTRY_AUTH_TOKEN`. On self-hosted Sentry, also set `SENTRY_ORG`,
`SENTRY_PROJECT` and `SENTRY_URL`.

The Android wizard writes the auth token to `sentry.properties` and adds the
file to `.gitignore`. The Sentry Android Gradle plugin uploads during Release
builds, so those builds fail on machines without the file: set
`SENTRY_AUTH_TOKEN` in CI, or create a `sentry.properties` on each machine.
On self-hosted Sentry, the file also holds the server URL, so set `SENTRY_URL`
in CI too.

The React Native wizard writes the auth token to `.env.sentry-build-plugin` in
the project root and adds that file to `.gitignore` (`@sentry/react-native`
6.3.0 and later). `ios/sentry.properties` and `android/sentry.properties` hold
only the org, project and, on self-hosted Sentry, URL, so commit them. In CI,
set `SENTRY_AUTH_TOKEN`.

When you answer yes to Tracing in an app that uses React Navigation
(`@react-navigation/native`) and not Expo Router, the React Native wizard adds
`Sentry.reactNavigationIntegration()` to `Sentry.init`. When your App file
renders `NavigationContainer` once, it also replaces it with
`Sentry.NavigationContainer` (`@sentry/react-native` 8.13.0 and later), which
registers the container with Sentry so navigation transactions are recorded.
Otherwise, such as when the container is in another file, it leaves your code
alone and tells you to register the container, following
https://docs.sentry.io/platforms/react-native/tracing/instrumentation/react-navigation/.
The wizard writes the integration inline, so to register the container by hand,
first move the integration into a constant. For example, with React
Navigation 7's static API:

```tsx
const navigationIntegration = Sentry.reactNavigationIntegration();

Sentry.init({
  // ...
  integrations: [navigationIntegration],
});

const navigationRef = createNavigationContainerRef();

function App() {
  return (
    <Navigation
      ref={navigationRef}
      onReady={() => {
        navigationIntegration.registerNavigationContainer(navigationRef);
      }}
    />
  );
}
```

Expo Router needs no change: with Tracing on, the SDK adds its integration by
default.
