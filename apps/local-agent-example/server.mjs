import * as Sentry from "@sentry/node";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { generateText, tool, isStepCount } from "ai";
import { z } from "zod";
import { model } from "./model.mjs";

const port = Number(process.env.PORT ?? 3000);
const carrierPort = Number(process.env.CARRIER_PORT ?? 4000);

const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT, tracking_id TEXT, shipped_at TEXT);
  INSERT INTO orders VALUES (1042, 'Mechanical keyboard', 'ZX-88213', 'May 2'),
                            (1077, 'USB-C dock', 'ZX-90514', 'May 4');`);

function query(sql, ...params) {
  return Sentry.startSpan(
    { op: "db.query", name: sql, attributes: { "db.system": "sqlite" } },
    () => db.prepare(sql).get(...params),
  );
}

const tools = {
  lookupOrder: tool({
    description: "Look up an order by its number.",
    inputSchema: z.object({ orderId: z.number() }),
    execute: async ({ orderId }) => {
      const row = query("SELECT * FROM orders WHERE id = ?", orderId);
      return {
        id: row.id,
        item: row.item,
        trackingId: row.tracking_id,
        shippedAt: row.shipped_at,
      };
    },
  }),
  trackShipment: tool({
    description: "Get live tracking for a shipment from the carrier.",
    inputSchema: z.object({ trackingId: z.string() }),
    execute: async ({ trackingId }) => {
      const res = await fetch(
        `http://localhost:${carrierPort}/track/${trackingId}`,
      );
      if (!res.ok)
        throw new Error(`Carrier API returned ${res.status} for ${trackingId}`);
      return await res.json();
    },
  }),
};

// The support agent: one HTTP request, several model calls and tool calls.
async function chat(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/chat") return res.writeHead(404).end();
  const question = url.searchParams.get("q") ?? "Where is my order #1042?";
  Sentry.logger.info("support chat started", { question });
  const result = await generateText({
    model,
    system:
      "You are Acme's support agent. Use tools to answer questions about orders.",
    prompt: question,
    tools,
    stopWhen: isStepCount(6),
    telemetry: { functionId: "support-agent" },
  });
  Sentry.logger.info("support chat finished", { steps: result.steps.length });
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ answer: result.text }));
}

http
  .createServer((req, res) => void chat(req, res))
  .listen(port, () =>
    console.log(`support agent listening on http://localhost:${port}/chat`),
  );

// Start the fake carrier API next to the app. It has no Sentry SDK.
const carrier = spawn(
  process.execPath,
  [fileURLToPath(new URL("carrier.mjs", import.meta.url))],
  {
    stdio: "inherit",
    env: { ...process.env, CARRIER_PORT: String(carrierPort) },
  },
);
process.on("exit", () => carrier.kill());
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => process.exit());
