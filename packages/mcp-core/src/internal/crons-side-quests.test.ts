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
        { projects: [makeProject("php-laravel", false)], scope: "project" },
        SHOWN_ORG,
        session,
      ),
    ).toEqual([
      {
        id: "crons_never_set_up",
        tip: "This project has no cron monitors, so this search can't find any. A cron monitor alerts when a scheduled job fails, runs too long, or doesn't run. Set `SENTRY_CRONS_MONITOR_SCHEDULED_TASKS=true` to monitor every scheduled task (`sentry/sentry-laravel` 4.30 and later).",
        docs: "https://docs.sentry.io/platforms/php/guides/laravel/crons/",
      },
    ]);
  });

  it("falls back to the platform family, then the general docs", async () => {
    const [django] =
      (await buildCronsSideQuests(
        { projects: [makeProject("python-django", false)], scope: "project" },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(django?.tip).toContain("CeleryIntegration(monitor_beat_tasks=True)");
    expect(django?.docs).toBe("https://docs.sentry.io/platforms/python/crons/");

    const [org] =
      (await buildCronsSideQuests(
        {
          projects: [makeProject("ruby", false), makeProject("go", false)],
          scope: "organization",
        },
        SHOWN_ORG,
        session,
      )) ?? [];
    expect(org?.tip).toMatch(/^This organization has no cron monitors/);
    expect(org?.tip).not.toContain("sidekiq");
    expect(org?.docs).toBe(
      "https://docs.sentry.io/product/crons/getting-started/",
    );
  });

  it.each([
    ["a project has had monitors", true],
    ["Sentry doesn't say", undefined],
  ])("stays quiet when %s", async (_, hasMonitors) => {
    expect(
      await buildCronsSideQuests(
        {
          projects: [makeProject("go", false), makeProject("go", hasMonitors)],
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
        { projects: [makeProject("go", false)], scope: "project" },
        HELD_OUT_ORG,
        session,
      ),
    ).toBeUndefined();
    expect(setAttributes).toHaveBeenCalledWith({
      "app.side_quests.detected": 1,
      "app.side_quests.shown": 0,
      "app.side_quest.crons_never_set_up": "held_out",
    });
  });
});
