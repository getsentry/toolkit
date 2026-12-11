// Runs the agent the way `sentry local run` does, against a stand-in receiver,
// and checks that its telemetry still tells the story in the README.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("..", import.meta.url));

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  server.close();
  return port;
}

/** Parse a Sentry envelope into its items. */
function items(body) {
  const lines = body.split("\n").filter(Boolean);
  const result = [];
  for (let i = 1; i < lines.length; i += 2) {
    result.push({
      header: JSON.parse(lines[i]),
      payload: JSON.parse(lines[i + 1]),
    });
  }
  return result;
}

const op = (span) => span.attributes["sentry.op"]?.value;

test(
  "a failing carrier shows up as three tool calls and one error",
  { timeout: 60_000 },
  async (t) => {
    const received = [];
    const spans = () =>
      received
        .filter((item) => item.header.type === "span")
        .flatMap((item) => item.payload.items);
    const errors = () =>
      received
        .filter((item) => item.header.type === "event")
        .map((item) => item.payload);

    // The SDK streams spans in batches, so wait for the request's root span.
    const delivered = Promise.withResolvers();
    const receive = async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push(...items(body));
      res.end();
      if (
        spans().some((span) => op(span) === "http.server") &&
        errors().length > 0
      ) {
        delivered.resolve();
      }
    };
    const receiver = http.createServer((req, res) => void receive(req, res));
    const receiverPort = await listen(receiver);
    t.after(() => receiver.close());

    const port = await freePort();
    const app = spawn(
      process.execPath,
      ["--import", "./instrument.mjs", "server.mjs"],
      {
        cwd: appDir,
        env: {
          ...process.env,
          PORT: String(port),
          CARRIER_PORT: String(await freePort()),
          // What `sentry local run` sets for a Node.js app.
          SENTRY_SPOTLIGHT: `http://127.0.0.1:${receiverPort}/stream`,
          SENTRY_TRACES_SAMPLE_RATE: "1",
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    t.after(() => app.kill());
    const [ready] = await once(app.stdout, "data");
    assert.match(String(ready), /listening/);

    const question = encodeURIComponent("Where is my order #1077?");
    const res = await fetch(`http://localhost:${port}/chat?q=${question}`);
    assert.equal(res.status, 200);
    assert.match((await res.json()).answer, /couldn't reach the carrier/);

    await Promise.race([
      delivered.promise,
      new Promise((resolve) => {
        setTimeout(resolve, 20_000).unref();
      }),
    ]);

    const root = spans().find((span) => op(span) === "http.server");
    assert.ok(root, "the request's root span never reached the receiver");
    const trace = spans().filter((span) => span.trace_id === root.trace_id);
    const tracking = trace.filter(
      (span) =>
        op(span) === "gen_ai.execute_tool" &&
        span.attributes["gen_ai.tool.name"]?.value === "trackShipment",
    );
    assert.equal(tracking.length, 3);
    assert.ok(trace.some((span) => op(span) === "db.query"));

    const [error] = errors();
    assert.ok(error, "no error event reached the receiver");
    assert.equal(
      error.exception.values.at(-1).value,
      "Carrier API returned 503 for ZX-90514",
    );
    assert.equal(error.contexts.trace.trace_id, root.trace_id);
  },
);
