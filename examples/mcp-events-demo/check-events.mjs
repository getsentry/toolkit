#!/usr/bin/env node
/**
 * Smoke test for MCP Events: starts the Sentry MCP server over stdio,
 * negotiates protocol revision 2026-07-28, subscribes to an event type and
 * prints each event as it arrives. Run it before Claude Code to prove the
 * server, token and Sentry instance work together.
 *
 *   node check-events.mjs [--poll] -- <server command...>
 *
 * Environment: SENTRY_ORG (required), SENTRY_PROJECT, SENTRY_RELEASE,
 * EVENT_NAME (default feedback.created). The server command inherits the
 * environment, so SENTRY_URL and SENTRY_AUTH_TOKEN reach it.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const separator = process.argv.indexOf("--");
const flags =
  separator === -1 ? process.argv.slice(2) : process.argv.slice(2, separator);
const command = separator === -1 ? [] : process.argv.slice(separator + 1);
if (command.length === 0 || !process.env.SENTRY_ORG) {
  console.error(
    "usage: SENTRY_ORG=<org> node check-events.mjs [--poll] -- <server command...>",
  );
  process.exit(2);
}
const mode = flags.includes("--poll") ? "poll" : "push";
const eventName = process.env.EVENT_NAME ?? "feedback.created";
const subscriptionArguments = {
  organizationSlug: process.env.SENTRY_ORG,
  ...(process.env.SENTRY_PROJECT && {
    projectSlug: process.env.SENTRY_PROJECT,
  }),
  ...(process.env.SENTRY_RELEASE && { release: process.env.SENTRY_RELEASE }),
};

const envelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": {
    name: "check-events",
    version: "1.0.0",
  },
  "io.modelcontextprotocol/clientCapabilities": {
    extensions: { "io.modelcontextprotocol/events": {} },
  },
};

const server = spawn(command[0], command.slice(1), {
  stdio: ["pipe", "pipe", "inherit"],
});
server.on("exit", (code) => {
  console.error(`server exited with code ${code}`);
  process.exit(code ?? 1);
});

let nextId = 1;
const pending = new Map();
const listeners = [];

createInterface({ input: server.stdout }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id !== undefined && pending.has(message.id) && !message.method) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) {
      reject(new Error(`${message.error.code} ${message.error.message}`));
    } else {
      resolve(message.result);
    }
    return;
  }
  for (const listener of listeners) {
    listener(message);
  }
});

function request(method, params = {}) {
  const id = nextId++;
  server.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: envelope } })}\n`,
  );
  return {
    id,
    result: new Promise((resolve, reject) =>
      pending.set(id, { resolve, reject }),
    ),
  };
}

function printEvent(event) {
  console.log(`\n[${event.timestamp}] ${event.name} ${event.eventId}`);
  console.log(JSON.stringify(event.data, null, 2));
}

const discover = await request("server/discover").result;
const events =
  discover.capabilities?.extensions?.["io.modelcontextprotocol/events"];
console.log(`protocol: ${discover.supportedVersions.join(", ")}`);
if (!events) {
  console.error(
    "The server does not offer MCP Events. Start it with --experimental.",
  );
  process.exit(1);
}

const list = await request("events/list").result;
console.log(
  `event types: ${list.events.map((event) => event.name).join(", ")}`,
);
console.log(
  `subscribing to ${eventName} by ${mode} with ${JSON.stringify(subscriptionArguments)}`,
);

if (mode === "push") {
  const stream = request("events/stream", {
    name: eventName,
    arguments: subscriptionArguments,
    cursor: null,
  });
  stream.result.catch((error) => {
    console.error(`events/stream failed: ${error.message}`);
    process.exit(1);
  });
  listeners.push((message) => {
    const params = message.params ?? {};
    if (
      params._meta?.["io.modelcontextprotocol/subscriptionId"] !== stream.id
    ) {
      return;
    }
    switch (message.method) {
      case "notifications/events/active":
        console.log(
          `stream active (heartbeat ${params.heartbeatMs}ms). Waiting for events…`,
        );
        break;
      case "notifications/events/event":
        printEvent(params);
        break;
      case "notifications/events/error":
        console.error(`check failed: ${JSON.stringify(params.error)}`);
        break;
      case "notifications/events/terminated":
        console.error(`subscription ended: ${JSON.stringify(params.error)}`);
        process.exit(1);
    }
  });
} else {
  let cursor = null;
  console.log("polling. Waiting for events…");
  // oxlint-disable no-await-in-loop -- each poll sends the cursor the previous one returned
  for (;;) {
    const result = await request("events/poll", {
      name: eventName,
      arguments: subscriptionArguments,
      cursor,
    }).result;
    for (const event of result.events) {
      printEvent(event);
    }
    cursor = result.cursor;
    if (!result.hasMore) {
      await new Promise((resolve) => setTimeout(resolve, result.nextPollMs));
    }
  }
  // oxlint-enable no-await-in-loop
}
