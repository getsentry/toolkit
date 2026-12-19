import { eventFixture } from "@sentry/mcp-server-mocks";
import { describe, expect, it } from "vitest";
import { EventSchema } from "../api-client/schema";
import type { Project } from "../api-client/types";
import { createMemoryTipHistory } from "../test-utils/tip-history";
import { buildIssueSideQuests } from "./issue-side-quests";
import { findScheduledJob } from "./scheduled-job-side-quests";

function errorEvent({
  platform,
  frames = [],
  tags = [],
  type = "error",
}: {
  platform: string;
  frames?: Record<string, string>[];
  tags?: { key: string; value: string }[];
  type?: string;
}) {
  return EventSchema.parse({
    ...structuredClone(eventFixture),
    type,
    platform,
    tags,
    entries: [
      {
        type: "exception",
        data: {
          values: [{ type: "Error", value: "boom", stacktrace: { frames } }],
        },
      },
    ],
  });
}

function project(hasMonitors?: boolean, id = 1, slug = "jobs"): Project {
  return {
    id,
    slug,
    name: slug,
    platform: "php-laravel",
    ...(hasMonitors !== undefined && { hasMonitors }),
  };
}

describe("findScheduledJob", () => {
  it.each([
    [
      "java",
      {
        module:
          "org.springframework.scheduling.support.ScheduledMethodRunnable",
      },
      "java-spring-boot",
    ],
    ["java", { module: "org.quartz.core.JobRunShell" }, "java"],
    ["csharp", { module: "Quartz.Core.JobRunShell" }, "dotnet"],
    ["csharp", { module: "Hangfire.Server.RecurringJobScheduler" }, "dotnet"],
    ["python", { module: "apscheduler.executors.base" }, "python"],
    ["python", { module: "celery.beat" }, "python"],
    ["python", { module: "rq_scheduler.scheduler" }, "python"],
    [
      "node",
      {
        filename:
          "/app/node_modules/@nestjs/schedule/dist/scheduler.orchestrator.js",
      },
      "javascript-nestjs",
    ],
    [
      "node",
      { filename: "/app/node_modules/node-cron/src/scheduled-task.js" },
      "node",
    ],
    ["node", { filename: "/app/node_modules/cron/dist/job.js" }, "node"],
    [
      "node",
      { filename: "/app/node_modules/node-schedule/lib/Job.js" },
      "node",
    ],
    [
      "php",
      {
        filename:
          "/vendor/laravel/framework/src/Illuminate/Console/Scheduling/Event.php",
      },
      "php-laravel",
    ],
    [
      "php",
      {
        module: "Symfony\\Component\\Scheduler\\Messenger\\SchedulerTransport",
      },
      "php-symfony",
    ],
    ["ruby", { filename: "sidekiq-cron/lib/sidekiq/cron/job.rb" }, "ruby"],
    [
      "ruby",
      { filename: "sidekiq-scheduler/lib/sidekiq-scheduler/scheduler.rb" },
      "ruby",
    ],
    [
      "ruby",
      { filename: "rufus-scheduler/lib/rufus/scheduler/jobs_core.rb" },
      "ruby",
    ],
    ["go", { module: "github.com/robfig/cron/v3" }, "go"],
  ])("finds the scheduler in a %s frame %o", (platform, frame, setup) => {
    expect(
      findScheduledJob(errorEvent({ platform, frames: [frame] }))?.setup,
    ).toBe(setup);
  });

  it("tells Quartz.NET from Java Quartz by the event platform", () => {
    const frames = [{ module: "Quartz.Core.JobRunShell" }];
    expect(
      findScheduledJob(errorEvent({ platform: "java", frames })),
    ).toBeUndefined();
  });

  it("finds the Laravel schedule:run command", () => {
    const job = findScheduledJob(
      errorEvent({
        platform: "php",
        tags: [{ key: "command", value: "schedule:run" }],
      }),
    );
    expect(job?.setup).toBe("php-laravel");
    expect(job?.evidence).toBe(
      "This error comes from the Laravel `schedule:run` command",
    );
  });

  it("finds a Kubernetes CronJob pod", () => {
    const job = findScheduledJob(
      errorEvent({
        platform: "python",
        tags: [{ key: "server_name", value: "nightly-report-29433600-x7k2p" }],
      }),
    );
    expect(job).toEqual({
      evidence: "This error comes from a Kubernetes CronJob pod",
    });
  });

  it.each([
    ["python", [{ module: "celery.app.trace" }], []],
    ["ruby", [{ filename: "sidekiq/processor.rb" }], []],
    ["php", [], [{ key: "command", value: "queue:work" }]],
    ["python", [], [{ key: "server_name", value: "api-7d4b9c8f6d-abcde" }]],
  ])("skips a %s job that may not be scheduled", (platform, frames, tags) => {
    expect(
      findScheduledJob(errorEvent({ platform, frames, tags })),
    ).toBeUndefined();
  });

  it("skips events that aren't errors", () => {
    expect(
      findScheduledJob(
        errorEvent({
          platform: "python",
          type: "default",
          frames: [{ module: "apscheduler.executors.base" }],
        }),
      ),
    ).toBeUndefined();
  });
});

describe("scheduled job tip", () => {
  const laravelJob = errorEvent({
    platform: "php",
    frames: [
      {
        filename:
          "/vendor/laravel/framework/src/Illuminate/Console/Scheduling/Event.php",
      },
    ],
  });
  const job = findScheduledJob(laravelJob);

  async function quests(
    input: { hasMonitors?: boolean; heldOut?: boolean; id?: number },
    history = createMemoryTipHistory().history,
  ) {
    if (!job) {
      throw new Error("expected a scheduled job");
    }
    return (
      (await buildIssueSideQuests(
        {
          event: laravelJob,
          scheduledJob: {
            project: project(input.hasMonitors, input.id),
            job,
            heldOut: input.heldOut ?? false,
          },
        },
        { experimentalMode: false, tipHistory: history },
      )) ?? []
    ).filter(({ id }) => id === "scheduled_job_no_monitor");
  }

  it("names the evidence, the project and the setup", async () => {
    expect(await quests({ hasMonitors: false })).toMatchInlineSnapshot(`
      [
        {
          "docs": "https://docs.sentry.io/platforms/php/guides/laravel/crons/#monitor-all-scheduled-tasks",
          "id": "scheduled_job_no_monitor",
          "tip": "This error's stack trace runs through the Laravel scheduler, which runs jobs on a schedule, and project \`jobs\` has no cron monitors. A cron monitor alerts when a scheduled job fails, runs too long, or doesn't run. Turn on \`crons.monitor_scheduled_tasks\` in \`config/sentry.php\`, or set \`SENTRY_CRONS_MONITOR_SCHEDULED_TASKS=true\`, to monitor every scheduled task (\`sentry/sentry-laravel\` 4.30 and later). This creates a cron monitor for each task, and each one counts against the cron quota.",
        },
      ]
    `);
  });

  it("stays quiet when the project has had a monitor or the flag is missing", async () => {
    expect(await quests({ hasMonitors: true })).toEqual([]);
    expect(await quests({})).toEqual([]);
  });

  it("stays quiet for a held-out organization", async () => {
    expect(await quests({ hasMonitors: false, heldOut: true })).toEqual([]);
  });

  it("shows once a month for each project", async () => {
    const { history, advance } = createMemoryTipHistory();
    expect(await quests({ hasMonitors: false }, history)).toHaveLength(1);
    expect(await quests({ hasMonitors: false }, history)).toEqual([]);
    expect(await quests({ hasMonitors: false, id: 2 }, history)).toHaveLength(
      1,
    );
    advance(31 * 86_400_000);
    expect(await quests({ hasMonitors: false }, history)).toHaveLength(1);
  });
});
