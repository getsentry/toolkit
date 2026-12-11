

## Setting up Sentry interactively

`sentry wizard` sets up the Sentry SDK in the project in the current
directory. It asks a few questions, installs the SDK for your framework,
writes its configuration, and sets up source map or debug file uploads. It
takes an optional `<org>/<project>` first, then an optional integration:

- Pass an integration, such as `nextjs`, to skip the integration picker.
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
a run finish with exit code 0. The React Native wizard's closing question,
whether the test event arrived, only confirms the setup, so it is skipped
when stdin is not a terminal.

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
| `example-page` | `true` or `false` | Do you want to create an example page to test your Sentry setup? |
| `example-component` | `true` or `false` | Do you want to create an example component to test your Sentry setup? |
| `pod-install` | `true` or `false` | Do you want to run pod install now? |
| `update-packages` | `true` or `false` | Do you want to update Sentry packages that are already installed to the latest version? |
| `run-formatters` | `true` or `false` | Do you want to run your project's formatters (Prettier, Biome) on the changed files? |
| `mcp` | `true` or `false` | Do you want to add a project-scoped MCP server configuration for the Sentry MCP? |
| `add-package-override` | `true` or `false` | Do you want to add an override for … version …? |
| `angular-source-maps-verified` | one option: `true` | Verify that you are generating source maps when building your Angular app. |
| `angular-version` | text | Please enter your installed Angular major version (e.g. 18 for Angular 18) |
| `build-artifacts-path` | text | Where are your build artifacts located? |
| `build-command` | one option | Which … command in your package.json builds your application for production? |
| `build-command-confirmed` | `true` or `false` | Is … … your production build command? |
| `build-source-maps-verified` | one option: `true` | Verify that your build tool is generating source maps. (Your build output folder should contain .js.map files after a build) |
| `build-tool` | one option: `"angular"`, `"create-react-app"`, `"wrangler"`, `"webpack"`, `"vite"`, `"esbuild"`, `"rollup"`, `"tsc"`, `"sentry-cli"`, `"no-tool"` | Which framework, bundler or build tool are you using? |
| `ci-configured` | `true` or `false` | Did you configure CI as shown above? |
| `ci-upload-step-added` | `true` or `false` | Add a step to your CI pipeline that runs the … script right after building your application. |
| `configure-mcp-now` | `true` or `false` | Would you like to configure MCP for your IDE now? |
| `continue-unknown-sdk-version` | `true` or `false` | Could not detect Sentry React Native SDK version. Do you want to continue anyway? |
| `continue-unsupported-nuxt` | `true` or `false` | Do you want to continue anyway? |
| `continue-unsupported-sveltekit` | `true` or `false` | Do you want to continue anyway? |
| `continue-unsupported-version` | `true` or `false` | Do you want to continue anyway? |
| `continue-with-uncommitted-changes` | `true` or `false` | Do you want to continue anyway? |
| `continue-without-git` | `true` or `false` | You are not inside a git repository. The wizard will create and update files. Do you want to continue anyway? |
| `continue-without-package` | `true` or `false` | … does not seem to be installed. Do you still want to continue? |
| `copy-mcp-config` | `true` or `false` | Copy configuration to clipboard? |
| `cra-source-maps-verified` | one option: `true` | Verify that you are generating source maps when building your React app. Generally this should already happen unless you set the GENERATE_SOURCEMAP environment variable to false. |
| `deploy-command` | one option | Which … command in your package.json builds your worker and deploys it? |
| `deploy-command-confirmed` | `true` or `false` | Is … … your build and deploy command? |
| `detected-build-folder` | one option | Detected multiple possible build folders. Is one of these your build artifacts folder? |
| `enable-source-maps` | `true` or `false` | Source maps are disabled by … in …. Should the wizard remove this setting so that Sentry can un-minify your stack traces? |
| `esbuild-snippet-copied` | one option: `true` | Did you copy the snippet above? |
| `example-component-path` | text | Where should we create the example component? |
| `fastlane` | `true` or `false` | Found a Fastfile in your project. Do you want to configure a lane to upload debug symbols to Sentry? |
| `fastlane-lane` | one option | Select lane to add Sentry to: |
| `gradle-build-file` | text | Unable to find your app's directory. Please enter the relative path to your app's build.gradle file from the root project |
| `gradle-project` | one option | Which project do you want to add Sentry to? |
| `has-tool-config` | `true` or `false` | Do you have a … config file (e.g. …)? |
| `hosted-test-target` | one option | … |
| `install-package` | `true` or `false` | Do you want to install …? |
| `install-sentry-cli` | `true` or `false` | You don't have Sentry CLI installed. Do you want to install it? |
| `integration` | one option | What do you want to set up? |
| `mcp-editors` | a list of options: `"cursor"`, `"vscode"`, `"claudeCode"`, `"openCode"`, `"jetbrains"`, `"other"` | Which editor(s) do you want to configure? |
| `missing-build-artifacts` | one option | We couldn't find build artifacts at "…". What would you like to do? |
| `modify-metro-config` | `true` or `false` | Metro Config already contains Sentry-related code. Should the wizard modify it anyway? |
| `modify-next-config` | `true` or `false` | … already contains Sentry SDK configuration. Should the wizard modify it anyways? |
| `modify-vite-config` | `true` or `false` | … already contains Sentry-related code. Should the wizard modify it anyway? |
| `modify-webpack-config` | `true` or `false` | Seems like … already contains Sentry-related code. Should the wizard modify it anyway? |
| `next-config-snippet-added` | `true` or `false` | Are you done putting the snippet above into …? |
| `nextjs-error-page-added` | `true` or `false` | Did you add the code to your … file as described above? |
| `nextjs-error-page-modified` | `true` or `false` | Did you modify your … file as described above? |
| `nextjs-global-error-added` | `true` or `false` | Did you add the code to your … file as described above? |
| `nextjs-turbopack-warning` | one option: `true` | Warning: The Sentry SDK is only compatible with Turbopack on Next.js version 15.4.1 or later. |
| `nuxt-4` | `true` or `false` | Are you using Nuxt version 4? |
| `org` | one option | Select your Sentry organization. |
| `overwrite-sentry-config` | `true` or `false` | Found existing Sentry … config (…). Overwrite …? |
| `overwrite-sentry-script` | `true` or `false` | Do you want to overwrite it? |
| `package-manager` | one option | Please select your package manager. |
| `project` | one option | Select your Sentry project. |
| `project-name` | text | What should the new project be called? |
| `react-router-reveal` | `true` or `false` | Would you like to try running … to generate entry files? |
| `reduce-pii` | `true` or `false` | Sentry collects request data, user info, and other context by default. Do you want to reduce this to avoid sending personally identifiable information (PII)? More info: … |
| `rollup-snippet-copied` | one option: `true` | Did you copy the snippet above? |
| `run-framework-wizard` | one option | … |
| `sdk-set-up` | `true` or `false` | Did you set up your Sentry SDK? |
| `sdk-updated-manually` | `true` or `false` | Did you update your SDK to the latest version? |
| `snippet-applied` | one option: `true` | Did you apply the snippet above? |
| `sveltekit-tracing` | one option: `"exit-to-upgrade"`, `"install-with-kit-tracing"`, `"install-without-kit-tracing"` | Do you want to continue anyway? |
| `sveltekit-vite-snippet-copied` | one option: `true` | Did you copy the snippet above? |
| `test-event-sent` | `true` or `false` | Have you successfully sent a test event? |
| `tool-config-path` | text | Please enter the path to your … config file: |
| `tunnel-route` | `true` or `false` | Do you want to route Sentry requests in the browser through your Next.js server to avoid ad blockers? |
| `upload-after-build` | `true` or `false` | Do you want to automatically run the … script after each production build? |
| `use-detected-build-folder` | `true` or `false` | Detected one possible build folder. Use "…" as your build artifacts folder? |
| `uses-ci` | `true` or `false` | Are you using a CI/CD tool to build and deploy your application? |
| `wrangler-setup` | `true` or `false` | Do you want to proceed with the Wrangler setup? |
| `xcode-project` | one option | Which project do you want to add Sentry to? |
| `xcode-target` | one option | … |
<!-- GENERATED:END wizard-questions -->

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
