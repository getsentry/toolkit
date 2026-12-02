/**
 * The iOS wizard (`sentry wizard ios`): adds the Sentry Cocoa SDK through
 * Swift Package Manager, a debug-symbol upload build phase, the SDK init
 * snippet, and an optional Fastlane upload step to an Xcode project.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { major } from "semver";

import { clack } from "../utils/clack/prompts.js";

import { withTelemetry } from "../telemetry.js";
import {
  confirmContinueIfNoOrDirtyGitRepo,
  featureSelectionPrompt,
  getOrAskForProjectData,
  printWelcome,
} from "../utils/clack/index.js";
import { offerProjectScopedMcpConfig } from "../utils/clack/mcp-config.js";
import { Sentry } from "../telemetry.js";

import { checkInstalledCLI } from "./check-installed-cli.js";
import { configureFastlane } from "./configure-fastlane.js";
import { configureSentryCLI } from "./configure-sentry-cli.js";
import { configureXcodeProject } from "./configure-xcode-project.js";
import { injectCodeSnippet } from "./inject-code-snippet.js";
import {
  lookupXcodeProject,
  selectXcodeTarget,
} from "./lookup-xcode-project.js";
import { type AppleWizardOptions } from "./options.js";
import {
  SENTRY_COCOA_REPOSITORY_URL,
  sentrySwiftPackageSpec,
} from "./sentry-swift-package.js";
import { type XcodeProject } from "./xcode-manager.js";
import { abortIfSpotlightNotSupported } from "../utils/abort-if-sportlight-not-supported.js";

export async function runAppleWizard(
  options: AppleWizardOptions,
): Promise<void> {
  return await withTelemetry(
    {
      enabled: options.telemetryEnabled,
      integration: "ios",
      wizardOptions: options,
    },
    () => runAppleWizardWithTelementry(options),
  );
}

async function runAppleWizardWithTelementry(
  options: AppleWizardOptions,
): Promise<void> {
  // Define options with defaults
  const projectDir = options.projectDir ?? process.cwd();

  // Step - Welcome Message
  printWelcome({
    wizardName: "Sentry Apple Wizard",
  });

  // Step - Git Status Check
  await confirmContinueIfNoOrDirtyGitRepo({
    ignoreGitChanges: options.ignoreGitChanges,
    cwd: projectDir,
  });

  // Step - Sentry CLI Check
  checkInstalledCLI();

  // Step - Xcode Project Lookup
  // This step should be run before the Sentry Project and API Key step
  // because it can abort the wizard if no Xcode project is found.
  const xcProject = await lookupXcodeProject({ projectDir });
  const target = await selectXcodeTarget(xcProject);

  // Step - Sentry Project and API Key
  const projectData = await getOrAskForProjectData(options, "apple-ios");

  if (projectData.spotlight) {
    return await abortIfSpotlightNotSupported("Apple/iOS");
  }

  const { selectedProject, authToken } = projectData;

  // Step - Sentry CLI Configuration Setup
  configureSentryCLI({
    projectDir,
    authToken: authToken,
    orgSlug: selectedProject.organization.slug,
    projectSlug: selectedProject.slug,
  });

  Sentry.setTag("package-manager", "SPM");

  // Step - Configure Xcode Project
  const { linked: sentryPackageLinked } = configureXcodeProject({
    xcProject,
    project: selectedProject,
    target,
  });
  Sentry.setTag("spm-package-linked", sentryPackageLinked);
  if (!sentryPackageLinked) {
    warnSentryPackageNotLinked(xcProject, target);
  }

  // Step - Feature Selection
  const { tracing: enableTracing, logs: enableLogs } =
    await featureSelectionPrompt([
      {
        id: "tracing",
        flag: "tracing",
        enabledHint: "recommended",
      },
      {
        id: "logs",
        flag: "logs",
        enabledHint: "optional",
      },
    ] as const);

  // The snippet's profiling uses the trace lifecycle, which profiles only
  // while a trace runs, so profiling does nothing without tracing.
  let enableProfiling = false;
  if (enableTracing) {
    const profilingSelection = await featureSelectionPrompt([
      {
        id: "profiling",
        flag: "profiling",
        enabledHint: "recommended",
      },
    ] as const);
    enableProfiling = profilingSelection.profiling;
  } else {
    clack.log.info(
      "Profiling: no (it only runs during traces, so it needs Tracing)",
    );
  }
  Sentry.setTag("enable-tracing", enableTracing);
  Sentry.setTag("enable-profiling", enableProfiling);
  Sentry.setTag("enable-logs", enableLogs);

  // Step - Add Code Snippet
  injectCodeSnippet({
    project: xcProject,
    target,
    dsn: selectedProject.keys[0].dsn.public,
    enableLogs,
    enableTracing,
    enableProfiling,
  });

  // Step - Fastlane Configuration
  await configureFastlane({
    projectDir,
    orgSlug: selectedProject.organization.slug,
    projectSlug: selectedProject.slug,
  });

  // Offer optional project-scoped MCP config for Sentry with org and project scope
  await offerProjectScopedMcpConfig(
    selectedProject.organization.slug,
    selectedProject.slug,
  );

  if (!sentryPackageLinked) {
    clack.log.warn(
      `Sentry setup is incomplete: your project won't build until you add the Sentry package to the ${target} target, as described above. Then run your project to send your first event to Sentry.`,
    );
    return;
  }

  clack.log.success(
    "Sentry was successfully added to your project! Run your project to send your first event to Sentry. Go to Sentry.io to see whether everything is working fine.",
  );
}

/**
 * Warn that the Sentry package isn't linked to `target`, and say how to add
 * it by hand: in `project.yml` for an XcodeGen project, which regenerates the
 * `.xcodeproj`, otherwise in Xcode.
 */
function warnSentryPackageNotLinked(
  xcProject: XcodeProject,
  target: string,
): void {
  const intro = `The wizard couldn't add the Sentry package to the ${target} target.`;
  const { minimumVersion } = sentrySwiftPackageSpec.requirement;
  if (existsSync(path.join(xcProject.baseDir, "project.yml"))) {
    clack.log.warn(
      [
        intro,
        "XcodeGen regenerates the .xcodeproj from project.yml, so add the package there:",
        "",
        "packages:",
        "  Sentry:",
        `    url: ${SENTRY_COCOA_REPOSITORY_URL}`,
        `    majorVersion: ${minimumVersion}`,
        "targets:",
        `  ${target}:`,
        "    dependencies:",
        "      - package: Sentry",
        "        product: Sentry",
        "",
        "Then run xcodegen again.",
      ].join("\n"),
    );
    return;
  }

  clack.log.warn(
    [
      intro,
      `In Xcode, choose File > Add Package Dependencies…, enter ${SENTRY_COCOA_REPOSITORY_URL}, pick version ${major(minimumVersion)}.x, and add the Sentry product to the ${target} target.`,
    ].join("\n"),
  );
}
