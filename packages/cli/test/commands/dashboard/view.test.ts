import { afterEach, describe, expect, test, vi } from "vitest";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolve from "../../../src/commands/dashboard/resolve.js";
import { viewCommand } from "../../../src/commands/dashboard/view.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../src/lib/api-client.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as region from "../../../src/lib/region.js";
import type { Writer } from "../../../src/types/index.js";
import { loadCommand } from "../../helpers.js";

describe("dashboard view command", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("--json includes the saved widget definitions and filters", async () => {
    vi.spyOn(resolve, "resolveOrgFromTarget").mockResolvedValue("test-org");
    vi.spyOn(resolve, "resolveDashboardId").mockResolvedValue("123");
    vi.spyOn(region, "resolveOrgRegion").mockResolvedValue("https://sentry.io");
    vi.spyOn(apiClient, "queryDashboardDroppedData").mockResolvedValue([]);
    vi.spyOn(apiClient, "queryAllWidgets").mockResolvedValue(
      new Map([[0, { type: "scalar", value: 7 }]]),
    );
    const widget = {
      id: "11",
      title: "Slowest endpoints",
      displayType: "table",
      widgetType: "spans",
      interval: "5m",
      limit: 5,
      layout: { x: 0, y: 0, w: 2, h: 2 },
      queries: [{ aggregates: ["p95(span.duration)"], conditions: "" }],
    };
    vi.spyOn(apiClient, "getDashboard").mockResolvedValue({
      id: "123",
      title: "Backend",
      projects: [42],
      filters: { release: ["web@1.0"] },
      widgets: [widget],
    });

    const write = vi.fn<Writer["write"]>(() => true);
    const func = await loadCommand(viewCommand);
    await func.call(
      { stdout: { write }, stderr: { write: () => true }, cwd: "/tmp" },
      {
        json: true,
        web: false,
        fresh: false,
        renderer: "auto",
        "no-graphics-cap": false,
      },
      "test-org/123",
    );

    const output = JSON.parse(write.mock.calls.map((c) => c[0]).join(""));
    expect(output.projects).toEqual([42]);
    expect(output.filters).toEqual({
      releases: ["web@1.0"],
      releaseIds: [],
      globalFilters: [],
    });
    expect(output.widgets).toEqual([
      { ...widget, data: { type: "scalar", value: 7 } },
    ]);
  });
});
