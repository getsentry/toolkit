import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type {
  ComposeProject,
  ComposeService,
} from "../../../src/commands/local/docker-compose.js";
import type { TraceLinkEnvelope } from "../../../src/commands/local/trace-links.js";
import { waitForServices } from "../../../src/commands/local/verify-services.js";
import { useTestConfigDir } from "../../helpers.js";

const getDirectory = useTestConfigDir("verify-services-");

/** Wait for a project with a folder of code per service. */
async function waitFor(
  code: Record<string, string>,
  more: Partial<ComposeService>[] = [],
) {
  const root = getDirectory();
  const services: ComposeService[] = [];
  for (const [name, text] of Object.entries(code)) {
    const folder = join(root, name);
    // oxlint-disable-next-line no-await-in-loop -- a few small folders
    await mkdir(folder);
    // oxlint-disable-next-line no-await-in-loop -- a few small folders
    await writeFile(join(folder, "main.txt"), text);
    services.push({ name, env: {}, sources: [folder], namesSentry: false });
  }
  for (const service of more) {
    services.push({
      name: "",
      env: {},
      sources: [],
      namesSentry: false,
      ...service,
    });
  }
  const project: ComposeProject = {
    services,
    startedServices: async () =>
      new Set(services.map(({ name }) => name).filter((n) => n !== "off")),
    bridgeAddress: undefined,
    portFor: vi.fn(),
    withFile: vi.fn(),
  };
  return await waitForServices(project, new Set(), root);
}

const sends = (type: string): TraceLinkEnvelope => [{}, [[{ type }, {}]]];

test("waits for each service that mentions Sentry or OpenTelemetry", async () => {
  const wait = await waitFor(
    {
      node: 'require("@sentry/node")',
      dotnet: "SentrySdk.Init()",
      go: "go.opentelemetry.io/otel",
      front: "<h1>hi</h1>",
      off: "sentry",
    },
    [
      { name: "db" },
      { name: "named", sources: ["./plain"], namesSentry: true },
      { name: "remote", sources: ["https://github.com/a/b.git"] },
    ],
  );
  expect(wait.names).toEqual(["node", "dotnet", "go", "named", "remote"]);
  expect(wait.skippedNote).toBe(
    "Didn't wait for front (./front): no mention of Sentry or OpenTelemetry there.",
  );
});

test("is done when each has sent telemetry, and says who hasn't", async () => {
  const wait = await waitFor({
    api: "sentry",
    web: "sentry",
    worker: "sentry",
  });
  const done = vi.fn();
  const settled = wait.done.then(done);
  expect(wait.progress()).toBe("nothing arrived from api, web, and worker");
  wait.observe("web", sends("event"));
  wait.observe("web", sends("event"));
  wait.observe("other", sends("event"));
  wait.observe("api", sends("session"));
  expect(wait.progress()).toBe(
    "web sent events, but api connected but sent only session, and nothing arrived from worker",
  );
  wait.observe("api", sends("transaction"));
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  wait.observe("worker", sends("log"));
  await settled;
  expect(wait.progress()).toBe("api, web, and worker sent events");
});

test("waits for none when no code mentions them", async () => {
  const wait = await waitFor({ web: "hi" }, [{ name: "db" }]);
  expect(wait.names).toEqual([]);
});
