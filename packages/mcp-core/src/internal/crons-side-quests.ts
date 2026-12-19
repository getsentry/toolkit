import type { Project } from "../api-client/types";
import { isHeldOut } from "./search-side-quests";
import {
  type SideQuest,
  type SideQuestCandidate,
  type SideQuestDetector,
  type SideQuestSession,
  buildSideQuests,
  recordHeldOutSideQuests,
} from "./side-quests";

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

export const CRONS_DOCS =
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

const DOCS = "https://docs.sentry.io/platforms";

export interface Setup {
  line: string;
  docs: string;
}

const SETUP_BY_PLATFORM: ReadonlyMap<string, Setup> = new Map([
  [
    "python",
    {
      line: `If the app runs Celery beat, set \`monitor_beat_tasks=True\` on \`CeleryIntegration\` to monitor every beat task (${DOCS}/python/integrations/celery/crons/). APScheduler, arq, Huey and RQ jobs can be monitored automatically too.`,
      docs: `${DOCS}/python/crons/#automatic-crons-instrumentation`,
    },
  ],
  [
    "ruby",
    {
      line: "If the app uses sidekiq-cron, sidekiq-scheduler, rufus-scheduler, GoodJob or Solid Queue, add `:sidekiq_cron`, `:sidekiq_scheduler`, `:rufus_scheduler`, `:good_job_cron` or `:solid_queue_recurring` to `config.enabled_patches` to monitor its jobs.",
      docs: `${DOCS}/ruby/crons/#job-monitoring`,
    },
  ],
  [
    "php",
    {
      line: "Wrap each job in `\\Sentry\\withMonitor('<monitor-slug>', fn () => ..., $monitorConfig)` to send its check-ins; with a `MonitorConfig`, Sentry creates the monitor.",
      docs: `${DOCS}/php/crons/#check-ins-recommended`,
    },
  ],
  [
    "php-laravel",
    {
      line: "Turn on `crons.monitor_scheduled_tasks` in `config/sentry.php`, or set `SENTRY_CRONS_MONITOR_SCHEDULED_TASKS=true`, to monitor every scheduled task (`sentry/sentry-laravel` 4.30 and later). This creates a cron monitor for each task, and each one counts against the cron quota.",
      docs: `${DOCS}/php/guides/laravel/crons/#monitor-all-scheduled-tasks`,
    },
  ],
  [
    "php-symfony",
    {
      line: "Set `scheduler.enabled: true` in the `sentry` bundle config to monitor every recurring Symfony Scheduler message (`sentry/sentry-symfony` 5.18 and later).",
      docs: "https://github.com/getsentry/sentry-symfony/releases/tag/5.18.0",
    },
  ],
  [
    "java",
    {
      line: "If the app uses Quartz, add `SentryJobListener` from `sentry-quartz` to monitor its jobs.",
      docs: `${DOCS}/java/integrations/quartz/`,
    },
  ],
  [
    "java-spring-boot",
    {
      line: "Set `sentry.monitor-scheduled-tasks=true` to monitor every `@Scheduled` method (Sentry Java SDK 8.64.0 and later, with `org.aspectj:aspectjweaver`).",
      docs: `${DOCS}/java/guides/spring-boot/crons/#monitor-all-scheduled-methods`,
    },
  ],
  [
    "dotnet",
    {
      line: `If the app uses Hangfire, call \`UseSentry(o => o.MonitorAllRecurringJobs = true)\` on its global configuration (\`Sentry.Hangfire\`, ${DOCS}/dotnet/crons/hangfire/#monitor-all-recurring-jobs). If it uses Quartz.NET, call \`AddSentry(o => o.MonitorAllJobs = true)\` on the Quartz builder (\`Sentry.Quartz\`, ${DOCS}/dotnet/crons/quartz/#monitor-all-jobs). Both need SDK 6.13.0 or later.`,
      docs: `${DOCS}/dotnet/crons/`,
    },
  ],
  [
    "go",
    {
      line: "If the app uses robfig/cron, add jobs with `sentrycron.AddFunc` from `github.com/getsentry/sentry-go/cron` to monitor them (sentry-go 0.50.0 and later).",
      docs: `${DOCS}/go/crons/#robfigcron`,
    },
  ],
  [
    "node",
    {
      line: "If the app uses `cron`, `node-cron` or `node-schedule`, add `cronJobIntegration`, `nodeCronIntegration` or `nodeScheduleIntegration` to monitor every named job (SDK 11.11.0 and later).",
      docs: `${DOCS}/javascript/guides/node/crons/#automatic-crons-instrumentation`,
    },
  ],
  [
    "javascript-nestjs",
    {
      line: "Set `monitorCronJobs: true` on `nestIntegration` to monitor every `@Cron` method (SDK 11.11.0 and later).",
      docs: `${DOCS}/javascript/guides/nestjs/crons/#monitor-all-cron-methods`,
    },
  ],
  [
    "javascript-nextjs",
    {
      line: "If the app runs Vercel Cron Jobs, set `_experimental.vercelCronsMonitoring` to `true` in the Sentry options in `next.config.js` to monitor them.",
      docs: `${DOCS}/javascript/guides/nextjs/crons/#automatic-check-ins-vercel-only`,
    },
  ],
]);

/** The setup line and docs for one of the keys above, such as `php-laravel`. */
export function getCronsSetup(key: string): Setup | undefined {
  return SETUP_BY_PLATFORM.get(key);
}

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
  const setup = lookUp(SETUP_BY_PLATFORM, platform);
  return {
    rank: 0,
    id: CRONS_NEVER_SET_UP,
    tip: [
      `This ${scope} has no cron monitors, so this search can't find any.`,
      "A cron monitor alerts when a scheduled job fails, runs too long, or doesn't run.",
      setup?.line,
    ]
      .filter(Boolean)
      .join(" "),
    docs: setup?.docs ?? CRONS_DOCS,
  };
}

const DETECTORS: readonly SideQuestDetector<CronsSideQuestInput>[] = [
  detectNeverSetUp,
];

export async function buildCronsSideQuests(
  input: CronsSideQuestInput,
  organizationSlug: string,
  session: SideQuestSession,
): Promise<SideQuest[] | undefined> {
  if (await isHeldOut(organizationSlug)) {
    recordHeldOutSideQuests(input, DETECTORS);
    return undefined;
  }
  return await buildSideQuests(input, DETECTORS, session);
}
