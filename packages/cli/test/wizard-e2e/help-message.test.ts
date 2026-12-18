import { describe, expect, inject, it } from "vitest";
import { runCli } from "./utils.js";

describe("sentry wizard --help", () => {
  it("prints the up to date help", () => {
    const { exitCode, stdout } = runCli(["wizard", "--help"]);

    expect(exitCode).toBe(0);
    expect(stdout).toMatchInlineSnapshot(`
      "USAGE
        sentry wizard [<org>/<project>] [<integration>]
        sentry wizard --help

      Set up Sentry in the project in the current directory. The wizard asks you a few questions, installs the Sentry SDK for your framework, writes its configuration, and sets up source map or debug file uploads.

      It logs in with your \`sentry auth login\` account (or starts a login) on the Sentry instance the rest of the CLI uses, and lets you pick or create the Sentry project to send data to. Pass \`<org>/<project>\` first to skip those questions, or \`<org>/\` to pick only the project. Pass an integration, such as \`nextjs\`, to skip the integration picker. Integrations: android, angular, apple-snapshots, cloudflare, flutter, ios, nextjs, nuxt, react-native, react-router, remix, sourcemaps, sveltekit. Any case and \`-\`, \`_\` or \`.\` separators work, so \`reactNative\` and \`react_native\` are \`react-native\`, and \`next.js\` is \`nextjs\`.

      An integration id is never read as a project or org, and a single bare word is always read as an integration. To name a project or org, write it with a \`/\`: \`my-org/my-project\`, \`my-org/\`, or \`/my-project\` (for a project spelled like an integration, \`my-org/nextjs\`).

      Every question has an id. A yes/no question's flag is named after it: \`--replay\` answers yes and \`--no-replay\` answers no, in every wizard that asks it. \`--answers <file>\` answers any question, from a JSON object keyed by question id, such as \`{"tracing": true, "package-manager": "pnpm"}\`; \`--answers -\` reads it from standard input. A flag wins over the file, and the wizard still asks the questions nothing answered.

      With \`--json\`, the wizard asks nothing and writes JSON records to standard output instead of its terminal output, one per line when piped: \`log\`, \`step\` and \`snippet\` records as it runs, a \`question\` record for a question nothing answered, and a final \`result\` record with the outcome, the packages installed, and the files changed. A \`question\` record stops the run with exit code 1; answer it with the flag or \`--answers\` key its \`id\` names, and run the wizard again.

      Set \`SENTRY_SPOTLIGHT=1\` to set up Spotlight for local development instead, without a Sentry account or login. Use the global \`--verbose\` flag for the wizard's debug output.

      The wizard changes files in your project. To have a coding agent set up Sentry instead, run \`sentry init\`, which prints the agent's setup guide and changes nothing.

      Examples:
        sentry wizard # Pick an integration and a project, then set it up
        sentry wizard nextjs # Set up Next.js, picking the project
        sentry wizard my-org/my-project nextjs # Set up Next.js for a known org and project
        sentry wizard my-org/my-project nextjs --answers answers.json # Set up Next.js without a terminal, with the answers in a file
        sentry wizard my-org/my-project nextjs --answers answers.json --json # Set up Next.js for a script or agent, writing JSON records
        SENTRY_SPOTLIGHT=1 sentry wizard nextjs # Set up Next.js for Spotlight, without a Sentry account

      JSON fields (use --json --fields to select):
        type (string) — Record type: log, step, snippet, question or result
        level (string, optional) — Log level of a log record: info, success, warn, error or message
        message (string, optional) — Text of a log, step or question record, without colors
        title (string, optional) — Title of a note
        text (string, optional) — A snippet record's text, to copy as it is
        id (string, optional) — Question ID: its --answers key, and for a yes/no question its flag
        answer (string, optional) — Answer a question takes: boolean, choice, choices (a list) or text
        options (array, optional) — A choice question's options; answer with an option's value
        default (unknown, optional) — The answer the prompt would preselect, when it has one
        hint (string, optional) — How to answer the question, such as the flag to pass
        outcome (string, optional) — How the run ended: success, cancelled, aborted, needs-answer (a question record came before) or error
        exitCode (number, optional) — Exit code of the run
        integration (string, optional) — Integration set up, once known
        org (string, optional) — Organization slug, once known
        project (string, optional) — Project slug, once known
        packages (array, optional) — Packages installed or updated, with the package manager
        files (array | string, optional) — Files the run changed, from git status before and after, relative to the repository root; unknown outside a git repository

      FLAGS
        -f [--force]                                                     Change a project with uncommitted changes without asking, and install the SDK even when the package manager's checks fail                                                                                                                [default = false]
           [--app-target]                                                Xcode app target that SnapshotPreviews uses, instead of picking one (apple-snapshots only)
           [--hosted-test-target]                                        Hosted XCTest target that renders the snapshots, instead of picking one (apple-snapshots only)
           [--answers]                                                   JSON file of answers to the wizard's questions, keyed by question id ("-" reads standard input)
           [--tracing/--no-tracing]                                      Answer yes to "Do you want to enable Tracing to track the performance of your application?" instead of asking; --no-tracing answers no
           [--replay/--no-replay]                                        Answer yes to "Do you want to enable Session Replay to get a video-like reproduction of errors during a user session?" instead of asking; --no-replay answers no
           [--logs/--no-logs]                                            Answer yes to "Do you want to enable Logs to send your application logs to Sentry?" instead of asking; --no-logs answers no
           [--profiling/--no-profiling]                                  Answer yes to "Do you want to enable Profiling to track application performance in detail?" instead of asking; --no-profiling answers no
           [--feedback/--no-feedback]                                    Answer yes to "Do you want to enable the User Feedback Widget to collect feedback from your users?" instead of asking; --no-feedback answers no (react-native only)
           [--instrumentation-api/--no-instrumentation-api]              Answer yes to "Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware?" instead of asking; --no-instrumentation-api answers no (react-router only)
           [--example/--no-example]                                      Answer yes to "Do you want to create an example page or component to test your Sentry setup?" instead of asking; --no-example answers no
           [--pod-install/--no-pod-install]                              Answer yes to "Do you want to run pod install now?" instead of asking; --no-pod-install answers no (react-native only)
           [--update-packages/--no-update-packages]                      Answer yes to "Do you want to update Sentry packages that are already installed to the latest version?" instead of asking; --no-update-packages answers no
           [--run-formatters/--no-run-formatters]                        Answer yes to "Do you want to run your project's formatters (Prettier, Biome) on the changed files?" instead of asking; --no-run-formatters answers no
           [--mcp/--no-mcp]                                              Answer yes to "Do you want to add a project-scoped MCP server configuration for the Sentry MCP?" instead of asking; --no-mcp answers no
           [--continue-unsupported/--no-continue-unsupported]            Answer yes to "Do you want to continue anyway when the setup isn't supported, such as an unsupported framework version or a missing package?" instead of asking; --no-continue-unsupported answers no
           [--modify-config/--no-modify-config]                          Answer yes to "Should the wizard change existing Sentry configuration in your project files?" instead of asking; --no-modify-config answers no
           [--install-package/--no-install-package]                      Answer yes to "Do you want to install the packages the setup needs, such as the Sentry CLI?" instead of asking; --no-install-package answers no
           [--build-command-confirmed/--no-build-command-confirmed]      Answer yes to "Is the package.json script the wizard found your production build command (your build and deploy command, for Wrangler)?" instead of asking; --no-build-command-confirmed answers no
           [--add-package-override/--no-add-package-override]            Answer yes to "Do you want to add an override for … version …?" instead of asking; --no-add-package-override answers no
           [--enable-source-maps/--no-enable-source-maps]                Answer yes to "Source maps are disabled by … in …. Should the wizard remove this setting so that Sentry can un-minify your stack traces?" instead of asking; --no-enable-source-maps answers no
           [--fastlane/--no-fastlane]                                    Answer yes to "Found a Fastfile in your project. Do you want to configure a lane to upload debug symbols to Sentry?" instead of asking; --no-fastlane answers no
           [--has-tool-config/--no-has-tool-config]                      Answer yes to "Do you have a … config file (e.g. …)?" instead of asking; --no-has-tool-config answers no
           [--nuxt-4/--no-nuxt-4]                                        Answer yes to "Are you using Nuxt version 4?" instead of asking; --no-nuxt-4 answers no
           [--react-router-reveal/--no-react-router-reveal]              Answer yes to "Would you like to try running … to generate entry files?" instead of asking; --no-react-router-reveal answers no
           [--reduce-pii/--no-reduce-pii]                                Answer yes to "Sentry collects request data, user info, and other context by default. Do you want to reduce this to avoid sending personally identifiable information (PII)? More info: …" instead of asking; --no-reduce-pii answers no
           [--tunnel-route/--no-tunnel-route]                            Answer yes to "Do you want to route Sentry requests in the browser through your Next.js server to avoid ad blockers?" instead of asking; --no-tunnel-route answers no
           [--upload-after-build/--no-upload-after-build]                Answer yes to "Do you want to automatically run the … script after each production build?" instead of asking; --no-upload-after-build answers no
           [--use-detected-build-folder/--no-use-detected-build-folder]  Answer yes to "Detected one possible build folder. Use "…" as your build artifacts folder?" instead of asking; --no-use-detected-build-folder answers no
           [--uses-ci/--no-uses-ci]                                      Answer yes to "Are you using a CI/CD tool to build and deploy your application?" instead of asking; --no-uses-ci answers no
           [--wrangler-setup/--no-wrangler-setup]                        Answer yes to "Do you want to proceed with the Wrangler setup?" instead of asking; --no-wrangler-setup answers no
           [--json]                                                      Output as JSON                                                                                                                                                                                                                           [default = false]
           [--fields]                                                    Comma-separated fields to include in JSON output (dot.notation supported). Available: type, level, message, title, text, id, answer, options, default, hint, outcome, exitCode, integration, org, project, packages, files
        -h  --help                                                       Print help information and exit
            --                                                           All subsequent inputs should be interpreted as arguments

      ARGUMENTS
        org/project-or-integration...  <org>/<project> to set up (skips the project picker), then the integration (skips the integration picker)
      "
    `);
  });

  // Flags of `npx @sentry/wizard` that `sentry wizard` dropped. `--org` and
  // `--project` still work: every CLI command takes them as hidden flags that
  // set SENTRY_ORG and SENTRY_PROJECT.
  it.each([
    ["--signup"],
    ["-s"],
    ["--promo-code", "CODE"],
    ["--coming-from", "partner"],
    ["-i", "nextjs"],
    ["--saas"],
    ["--spotlight"],
    ["--force-install"],
    ["--ignore-git-changes"],
    ["--disable-telemetry"],
    ["--debug"],
  ])("rejects the removed flag %s", (...flag) => {
    const { exitCode, stderr } = runCli(["wizard", ...flag]);

    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/^No (flag|alias) registered for /);
  });

  // `--url` is also a sentry-cli v3 flag, so it runs as its v4 equivalent
  // with a warning (`v3-equivalents.ts`) instead of failing to parse. The URL
  // is the mock Sentry API's, so the rerun never reaches another host.
  it("runs --url as SENTRY_URL, with the v3 syntax warning", () => {
    const url = inject("sentryUrl");
    const { stderr } = runCli(["wizard", "--url", url]);

    expect(stderr).toContain(
      `Warning: this is sentry-cli v3 syntax, which a future release will stop accepting. Running: SENTRY_URL=${url} sentry wizard\n` +
        "Note: v4 reads the Sentry URL from SENTRY_URL, not --url.",
    );
  });
});
