import type { Project } from "../api-client/types";
import { isHeldOut } from "./search-side-quests";
import {
  type SideQuest,
  type SideQuestCandidate,
  type SideQuestDetector,
  buildSideQuests,
  recordHeldOutSideQuests,
} from "./side-quests";
import type { ToolSession } from "./tool-helpers/tool-call-formatting";

// Analytics query this id as a span attribute and metric tag, so renaming it
// breaks dashboards.
const CRONS_NEVER_SET_UP = "crons_never_set_up";

export interface CronsSideQuestInput {
  /** The project the search named, or the first page of the organization's projects. */
  projects: Project[];
  /** The organization has projects past `projects`, whose flags weren't checked. */
  hasMore: boolean;
  scope: "project" | "organization";
}

const CRONS_DOCS =
  "https://docs.sentry.io/product/monitors-and-alerts/monitors/crons/getting-started/";

// Browser and mobile apps don't run scheduled jobs.
const CLIENT_PLATFORMS: ReadonlySet<string> = new Set([
  "android",
  "apple",
  "capacitor",
  "cordova",
  "electron",
  "flutter",
  "godot",
  "ionic",
  "javascript",
  "javascript-angular",
  "javascript-angularjs",
  "javascript-backbone",
  "javascript-capacitor",
  "javascript-cordova",
  "javascript-electron",
  "javascript-ember",
  "javascript-gatsby",
  "javascript-react",
  "javascript-solid",
  "javascript-svelte",
  "javascript-vue",
  "react-native",
  "unity",
  "unreal",
]);

const SETUP_BY_PLATFORM: ReadonlyMap<string, string> = new Map([
  [
    "python",
    "If the app runs Celery beat, add `CeleryIntegration(monitor_beat_tasks=True)` to `integrations` in `sentry_sdk.init` to monitor every beat task.",
  ],
  [
    "ruby",
    "If the app uses sidekiq-cron or sidekiq-scheduler, add `:sidekiq_cron` or `:sidekiq_scheduler` to `config.enabled_patches` to monitor its jobs.",
  ],
  [
    "php-laravel",
    "Set `SENTRY_CRONS_MONITOR_SCHEDULED_TASKS=true` to monitor every scheduled task (`sentry/sentry-laravel` 4.30 and later). This creates a cron monitor for each task, and each one counts against the cron quota.",
  ],
]);

const DOCS_BY_PLATFORM: ReadonlyMap<string, string> = new Map([
  ["dotnet", "dotnet/crons"],
  ["go", "go/crons"],
  ["java", "java/crons"],
  ["node", "javascript/guides/node/crons"],
  ["php", "php/crons"],
  ["php-laravel", "php/guides/laravel/crons"],
  ["python", "python/crons"],
  ["ruby", "ruby/crons"],
]);

function lookUp<T>(map: ReadonlyMap<string, T>, platform: string) {
  const [family = ""] = platform.split("-");
  return map.get(platform) ?? map.get(family);
}

function isClientPlatform(platform: string) {
  const [family = ""] = platform.split("-");
  // Full-stack JavaScript frameworks such as javascript-nextjs run jobs.
  return (
    CLIENT_PLATFORMS.has(platform) ||
    (family !== "javascript" && CLIENT_PLATFORMS.has(family))
  );
}

function detectNeverSetUp({
  projects,
  hasMore,
  scope,
}: CronsSideQuestInput): SideQuestCandidate | null {
  // An unfiltered monitor list only covers the caller's team projects, so the
  // flags have to cover every project. Older Sentry versions omit the flag.
  if (
    hasMore ||
    projects.length === 0 ||
    projects.some(({ hasMonitors }) => hasMonitors !== false)
  ) {
    return null;
  }
  const platform = (projects.length === 1 && projects[0]?.platform) || "";
  if (scope === "project" && isClientPlatform(platform)) {
    return null;
  }
  const docsPath = lookUp(DOCS_BY_PLATFORM, platform);
  return {
    rank: 0,
    id: CRONS_NEVER_SET_UP,
    tip: [
      `This ${scope} has no cron monitors, so this search can't find any.`,
      "A cron monitor alerts when a scheduled job fails, runs too long, or doesn't run.",
      lookUp(SETUP_BY_PLATFORM, platform),
    ]
      .filter(Boolean)
      .join(" "),
    docs: docsPath
      ? `https://docs.sentry.io/platforms/${docsPath}/`
      : CRONS_DOCS,
  };
}

const DETECTORS: readonly SideQuestDetector<CronsSideQuestInput>[] = [
  detectNeverSetUp,
];

export async function buildCronsSideQuests(
  input: CronsSideQuestInput,
  organizationSlug: string,
  session: ToolSession,
): Promise<SideQuest[] | undefined> {
  if (await isHeldOut(organizationSlug)) {
    recordHeldOutSideQuests(input, DETECTORS);
    return undefined;
  }
  return buildSideQuests(input, DETECTORS, session);
}
