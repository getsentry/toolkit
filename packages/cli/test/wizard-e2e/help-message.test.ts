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

      It logs in with your \`sentry auth login\` account (or starts a login) on the Sentry instance the rest of the CLI uses, and lets you pick or create the Sentry project to send data to. Pass \`<org>/<project>\` first to skip those questions, or \`<org>/\` to pick only the project. Pass an integration, such as \`nextjs\`, to skip the integration picker. Integrations: react-native, flutter, ios, apple-snapshots, angular, android, nextjs, nuxt, remix, react-router, sveltekit, cloudflare, sourcemaps. Any case and \`-\`, \`_\` or \`.\` separators work, so \`reactNative\` and \`react_native\` are \`react-native\`, and \`next.js\` is \`nextjs\`.

      An integration id is never read as a project or org, and a single bare word is always read as an integration. To name a project or org, write it with a \`/\`: \`my-org/my-project\`, \`my-org/\`, or \`/my-project\` (for a project spelled like an integration, \`my-org/nextjs\`).

      Set \`SENTRY_SPOTLIGHT=1\` to set up Spotlight for local development instead, without a Sentry account or login. Use the global \`--verbose\` flag for the wizard's debug output.

      The wizard changes files in your project. To have a coding agent set up Sentry instead, run \`sentry init\`, which prints the agent's setup guide and changes nothing.

      Examples:
        sentry wizard # Pick an integration and a project, then set it up
        sentry wizard nextjs # Set up Next.js, picking the project
        sentry wizard my-org/my-project nextjs # Set up Next.js for a known org and project
        SENTRY_SPOTLIGHT=1 sentry wizard nextjs # Set up Next.js for Spotlight, without a Sentry account

      FLAGS
        -f [--force]                                         Change a project with uncommitted changes without asking, and install the SDK even when the package manager's checks fail                                                                        [default = false]
           [--app-target]                                    Xcode app target that SnapshotPreviews uses, instead of picking one (apple-snapshots only)
           [--hosted-test-target]                            Hosted XCTest target that renders the snapshots, instead of picking one (apple-snapshots only)
           [--tracing/--no-tracing]                          Answer yes to "Do you want to enable Tracing to track the performance of your application?" instead of asking; --no-tracing answers no
           [--replay/--no-replay]                            Answer yes to "Do you want to enable Session Replay to get a video-like reproduction of errors during a user session?" instead of asking; --no-replay answers no
           [--logs/--no-logs]                                Answer yes to "Do you want to enable Logs to send your application logs to Sentry?" instead of asking; --no-logs answers no
           [--profiling/--no-profiling]                      Answer yes to "Do you want to enable Profiling to track application performance in detail?" instead of asking; --no-profiling answers no
           [--feedback/--no-feedback]                        Answer yes to "Do you want to enable the User Feedback Widget to collect feedback from your users?" instead of asking; --no-feedback answers no (react-native only)
           [--instrumentation-api/--no-instrumentation-api]  Answer yes to "Do you want to use the Instrumentation API for automatic tracing of loaders, actions, and middleware?" instead of asking; --no-instrumentation-api answers no (react-router only)
           [--example-page/--no-example-page]                Answer yes to "Do you want to create an example page to test your Sentry setup?" instead of asking; --no-example-page answers no
           [--example-component/--no-example-component]      Answer yes to "Do you want to create an example component to test your Sentry setup?" instead of asking; --no-example-component answers no (angular, nuxt only)
           [--pod-install/--no-pod-install]                  Answer yes to "Do you want to run pod install now?" instead of asking; --no-pod-install answers no (react-native only)
           [--update-packages/--no-update-packages]          Answer yes to "Do you want to update Sentry packages that are already installed to the latest version?" instead of asking; --no-update-packages answers no
           [--run-formatters/--no-run-formatters]            Answer yes to "Do you want to run your project's formatters (Prettier, Biome) on the changed files?" instead of asking; --no-run-formatters answers no
           [--mcp/--no-mcp]                                  Answer yes to "Do you want to add a project-scoped MCP server configuration for the Sentry MCP?" instead of asking; --no-mcp answers no
        -h  --help                                           Print help information and exit
            --                                               All subsequent inputs should be interpreted as arguments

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
