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

/** Analytics query this id as a span attribute and metric tag. */
export const CRONS_NEVER_SET_UP = "crons_never_set_up";

/** An unfiltered monitor list that found nothing. */
export interface CronsSideQuestInput {
  /** The listed project, or the organization's projects. */
  projects: Project[];
  scope: "project" | "organization";
}

const CRONS_DOCS = "https://docs.sentry.io/product/crons/getting-started/";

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
    "Set `SENTRY_CRONS_MONITOR_SCHEDULED_TASKS=true` to monitor every scheduled task (`sentry/sentry-laravel` 4.30 and later).",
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

function detectNeverSetUp({
  projects,
  scope,
}: CronsSideQuestInput): SideQuestCandidate | null {
  // Only an explicit false means never; older Sentry versions omit the flag.
  // The empty list already shows there are none, so unlisted projects can wait.
  if (
    projects.length === 0 ||
    projects.some(({ hasMonitors }) => hasMonitors !== false)
  ) {
    return null;
  }
  const platform = (projects.length === 1 && projects[0]?.platform) || "";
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

/** The side quests for an unfiltered monitor list that found nothing. */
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
