import { inlineCode } from "@sentry/toolkit-core/markdown";
import type { Event, Project } from "../api-client/types";
import { CRONS_DOCS, getCronsSetup } from "./crons-side-quests";
import type { SideQuestCandidate, SideQuestDetector } from "./side-quests";

// Analytics query this id as a span attribute and metric tag, so renaming it
// breaks dashboards.
const SCHEDULED_JOB_NO_MONITOR = "scheduled_job_no_monitor";

interface Scheduler {
  name: string;
  /** The crons setup line to show, by its key in crons-side-quests. */
  setup: string;
  /** Only events from this SDK platform, for frames two SDKs share. */
  platform?: string;
  pattern: RegExp;
}

// Frames that only run when a scheduler starts the job. Job queues such as
// Celery or Sidekiq also run jobs on demand, so their frames don't count.
const SCHEDULERS: readonly Scheduler[] = [
  {
    name: "Spring @Scheduled",
    setup: "java-spring-boot",
    pattern: /org\.springframework\.scheduling|scheduledmethodrunnable/,
  },
  { name: "Quartz", setup: "java", platform: "java", pattern: /org\.quartz\./ },
  {
    name: "Quartz.NET",
    setup: "dotnet",
    platform: "csharp",
    pattern: /\bquartz\.(?:core|impl)\./,
  },
  {
    name: "Hangfire recurring jobs",
    setup: "dotnet",
    pattern: /hangfire\.server\.recurring/,
  },
  { name: "APScheduler", setup: "python", pattern: /apscheduler/ },
  { name: "Celery beat", setup: "python", pattern: /celery[./]beat/ },
  { name: "rq-scheduler", setup: "python", pattern: /rq_scheduler/ },
  {
    name: "@nestjs/schedule",
    setup: "javascript-nestjs",
    pattern: /@nestjs\/schedule/,
  },
  { name: "node-cron", setup: "node", pattern: /node_modules\/node-cron\// },
  { name: "cron", setup: "node", pattern: /node_modules\/cron\// },
  {
    name: "node-schedule",
    setup: "node",
    pattern: /node_modules\/node-schedule\//,
  },
  {
    name: "the Laravel scheduler",
    setup: "php-laravel",
    pattern: /illuminate.{1,2}console.{1,2}scheduling/,
  },
  {
    name: "Symfony Scheduler",
    setup: "php-symfony",
    pattern: /symfony.{1,2}component.{1,2}scheduler/,
  },
  { name: "sidekiq-cron", setup: "ruby", pattern: /sidekiq[-_/]cron/ },
  {
    name: "sidekiq-scheduler",
    setup: "ruby",
    pattern: /sidekiq[-_]scheduler/,
  },
  { name: "rufus-scheduler", setup: "ruby", pattern: /rufus[-_/]scheduler/ },
  { name: "robfig/cron", setup: "go", pattern: /robfig\/cron/ },
];

const LARAVEL_SCHEDULE_COMMAND = /^schedule:(?:run|work)$/;

// A Kubernetes CronJob names its pods <job>-<scheduled minute>-<suffix>.
const CRONJOB_POD = /^[a-z0-9-]+-2\d{7}-[a-z0-9]{5}$/;

/** What shows the error comes from a scheduled job, and the setup that monitors it. */
export interface ScheduledJob {
  evidence: string;
  setup?: string | undefined;
}

export interface ScheduledJobSideQuestInput {
  scheduledJob?:
    | {
        project: Project;
        job: ScheduledJob;
        /** The org is in the side quest experiment's control group. */
        heldOut: boolean;
      }
    | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getFrameText(event: Event): string {
  const stacktraces = event.entries.flatMap(({ type, data }) => {
    if ((type !== "exception" && type !== "threads") || !isRecord(data)) {
      return [];
    }
    const values = Array.isArray(data["values"]) ? data["values"] : [];
    return values.flatMap((value) =>
      isRecord(value) && isRecord(value["stacktrace"])
        ? [value["stacktrace"]]
        : [],
    );
  });
  const frames = stacktraces.flatMap(({ frames }) =>
    Array.isArray(frames) ? frames.filter(isRecord) : [],
  );
  return frames
    .flatMap(({ module, filename, absPath, function: fn }) =>
      [module, filename, absPath, fn].filter(
        (part): part is string => typeof part === "string",
      ),
    )
    .join(" ")
    .toLowerCase();
}

function getTag(event: Event, key: string) {
  return event.tags?.find((tag) => tag.key === key)?.value ?? "";
}

/** How this error event shows it comes from a scheduled job, if it does. */
export function findScheduledJob(event: Event): ScheduledJob | undefined {
  if (event.type !== "error") {
    return undefined;
  }
  const text = getFrameText(event);
  const [family = ""] = (event.platform ?? "").split("-");
  const scheduler = SCHEDULERS.find(
    ({ platform, pattern }) =>
      (!platform || platform === family) && pattern.test(text),
  );
  if (scheduler) {
    return {
      evidence: `This error's stack trace runs through ${scheduler.name}, which runs jobs on a schedule`,
      setup: scheduler.setup,
    };
  }
  const command = getTag(event, "command");
  if (LARAVEL_SCHEDULE_COMMAND.test(command)) {
    return {
      evidence: `This error comes from the Laravel ${inlineCode(command)} command`,
      setup: "php-laravel",
    };
  }
  if (CRONJOB_POD.test(getTag(event, "server_name"))) {
    return { evidence: "This error comes from a Kubernetes CronJob pod" };
  }
  return undefined;
}

const detectNoMonitor: SideQuestDetector<ScheduledJobSideQuestInput> = ({
  scheduledJob,
}): SideQuestCandidate | null => {
  // Only an explicit false means never; older Sentry versions omit the flag.
  if (scheduledJob?.project.hasMonitors !== false) {
    return null;
  }
  const { project, job, heldOut } = scheduledJob;
  const setup = job.setup ? getCronsSetup(job.setup) : undefined;
  return {
    rank: 20,
    id: SCHEDULED_JOB_NO_MONITOR,
    repeat: { every: "30d", scope: String(project.id) },
    heldOut,
    tip: [
      `${job.evidence}, and project ${inlineCode(project.slug)} has no cron monitors.`,
      "A cron monitor alerts when a scheduled job fails, runs too long, or doesn't run.",
      setup?.line,
    ]
      .filter(Boolean)
      .join(" "),
    docs: setup?.docs ?? CRONS_DOCS,
  };
};

export const SCHEDULED_JOB_DETECTORS: readonly SideQuestDetector<ScheduledJobSideQuestInput>[] =
  [detectNoMonitor];
