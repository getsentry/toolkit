import { getActiveSpan } from "@sentry/core";
import { describe, expect, it, vi } from "vitest";
import { buildCronsSideQuests } from "./crons-side-quests";

vi.mock("@sentry/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/core")>();
  return { ...actual, getActiveSpan: vi.fn() };
});

const session = { experimentalMode: false };
const SHOWN_ORG = "my-org";
const HELD_OUT_ORG = "acme";

function makeProject(platform: string | null, hasMonitors?: boolean) {
  return { id: "1", slug: "app", name: "app", platform, hasMonitors };
}

describe("buildCronsSideQuests", () => {
  it("gives the platform's setup for a project with no monitors", async () => {
    expect(
      await buildCronsSideQuests(
        {
          projects: [makeProject("php-laravel", false)],
          hasMore: false,
          scope: "project",
        },
        SHOWN_ORG,
        session,
      ),
    ).toEqual([
      {
        id: "crons_never_set_up",
        tip: "This project has no cron monitors, so this search can't find any. A cron monitor alerts when a scheduled job fails, runs too long, or doesn't run. Turn on `crons.monitor_scheduled_tasks` in `config/sentry.php`, or set `SENTRY_CRONS_MONITOR_SCHEDULED_TASKS=true`, to monitor every scheduled task (`sentry/sentry-laravel` 4.30 and later). This creates a cron monitor for each task, and each one counts against the cron quota.",
        docs: "https://docs.sentry.io/platforms/php/guides/laravel/crons/#monitor-all-scheduled-tasks",
      },
    ]);
  });

  it("falls back to the platform family, then the general docs", async () => {
    const [django] =
      (await buildCronsSideQuests(
        {
          projects: [makeProject("python-django", false)],
          hasMore: false,
          scope: "project",
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(django?.tip).toContain(
      "set `monitor_beat_tasks=True` on `CeleryIntegration`",
    );
    expect(django?.docs).toBe(
      "https://docs.sentry.io/platforms/python/crons/#automatic-crons-instrumentation",
    );

    const [org] =
      (await buildCronsSideQuests(
        {
          projects: [makeProject("ruby", false), makeProject("go", false)],
          hasMore: false,
          scope: "organization",
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(org?.tip).toMatch(/^This organization has no cron monitors/);
    expect(org?.tip).not.toContain("sidekiq");
    expect(org?.docs).toBe(
      "https://docs.sentry.io/product/monitors-and-alerts/monitors/crons/getting-started/",
    );
  });

  it.each([
    ["php", "\\Sentry\\withMonitor(", "php/crons/#check-ins-recommended"],
    [
      "php-symfony",
      "`scheduler.enabled: true`",
      "github.com/getsentry/sentry-symfony/releases/tag/5.18.0",
    ],
    ["java", "`SentryJobListener`", "java/integrations/quartz/"],
    [
      "java-spring-boot",
      "`sentry.monitor-scheduled-tasks=true`",
      "java/guides/spring-boot/crons/#monitor-all-scheduled-methods",
    ],
    [
      "dotnet-aspnetcore",
      "`UseSentry(o => o.MonitorAllRecurringJobs = true)`",
      "dotnet/crons/",
    ],
    ["go-gin", "`sentrycron.AddFunc`", "go/crons/#robfigcron"],
    [
      "javascript-nestjs",
      "`monitorCronJobs: true`",
      "javascript/guides/nestjs/crons/#monitor-all-cron-methods",
    ],
    [
      "javascript-nextjs",
      "`_experimental.vercelCronsMonitoring`",
      "javascript/guides/nextjs/crons/#automatic-check-ins-vercel-only",
    ],
  ])("gives %s its own setup and docs", async (platform, setup, docs) => {
    const [quest] =
      (await buildCronsSideQuests(
        {
          projects: [makeProject(platform, false)],
          hasMore: false,
          scope: "project",
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(quest?.tip).toContain(setup);
    expect(quest?.docs).toContain(docs);
  });

  it("gives the Sidekiq patches for a Ruby project", async () => {
    const [ruby] =
      (await buildCronsSideQuests(
        {
          projects: [makeProject("ruby-rails", false)],
          hasMore: false,
          scope: "project",
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(ruby?.tip).toContain(
      "`:sidekiq_cron`, `:sidekiq_scheduler`, `:rufus_scheduler`, `:good_job_cron` or `:solid_queue_recurring` to `config.enabled_patches`",
    );
    expect(ruby?.docs).toBe(
      "https://docs.sentry.io/platforms/ruby/crons/#job-monitoring",
    );
  });

  it.each(["javascript-react", "apple-ios", "android", "react-native"])(
    "stays quiet for a %s project, which can't run scheduled jobs",
    async (platform) => {
      expect(
        await buildCronsSideQuests(
          {
            projects: [makeProject(platform, false)],
            hasMore: false,
            scope: "project",
          },
          SHOWN_ORG,
          session,
        ),
      ).toBeUndefined();
    },
  );

  it("still covers server JavaScript", async () => {
    const [node] =
      (await buildCronsSideQuests(
        {
          projects: [makeProject("node-express", false)],
          hasMore: false,
          scope: "project",
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(node?.docs).toBe(
      "https://docs.sentry.io/platforms/javascript/guides/node/crons/#automatic-crons-instrumentation",
    );
  });

  it("still covers full-stack JavaScript frameworks", async () => {
    expect(
      await buildCronsSideQuests(
        {
          projects: [makeProject("javascript-nextjs", false)],
          hasMore: false,
          scope: "project",
        },
        SHOWN_ORG,
        session,
      ),
    ).toHaveLength(1);
  });

  it("stays quiet when the organization has projects it didn't check", async () => {
    expect(
      await buildCronsSideQuests(
        {
          projects: [makeProject("go", false)],
          hasMore: true,
          scope: "organization",
        },
        SHOWN_ORG,
        session,
      ),
    ).toBeUndefined();
  });

  it.each([
    ["a project has had monitors", true],
    ["Sentry doesn't say", undefined],
  ])("stays quiet when %s", async (_, hasMonitors) => {
    expect(
      await buildCronsSideQuests(
        {
          projects: [makeProject("go", false), makeProject("go", hasMonitors)],
          hasMore: false,
          scope: "organization",
        },
        SHOWN_ORG,
        session,
      ),
    ).toBeUndefined();
  });

  it("holds the tip back for the control half, and records it", async () => {
    const setAttributes = vi.fn();
    vi.mocked(getActiveSpan).mockReturnValueOnce({
      setAttributes,
    } as unknown as ReturnType<typeof getActiveSpan>);
    expect(
      await buildCronsSideQuests(
        {
          projects: [makeProject("go", false)],
          hasMore: false,
          scope: "project",
        },
        HELD_OUT_ORG,
        session,
      ),
    ).toBeUndefined();
    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 1,
      "app.side_quests.shown": 0,
      "app.side_quest.crons_never_set_up": "held_out",
      "app.side_quest.crons_never_set_up.project_ids": "1",
    });
  });
});
