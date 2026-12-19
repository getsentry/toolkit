#!/usr/bin/env node
/**
 * Sends user feedback for a release straight to a Sentry DSN, the way the
 * User Feedback widget does. By default it first sends an error from the same
 * release and links the feedback to it, so the agent has telemetry to dig
 * into.
 *
 *   SENTRY_DSN=... SENTRY_RELEASE=demo@1.0.0 node send-feedback.mjs "message" [--no-error]
 *
 * Environment: SENTRY_DSN (required), SENTRY_RELEASE (default demo@1.0.0),
 * SENTRY_ENVIRONMENT (default production).
 */
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const withError = !args.includes("--no-error");
const message =
  args.find((arg) => !arg.startsWith("--")) ??
  "I tapped Place order and nothing happened. The spinner just stops.";
const dsn = process.env.SENTRY_DSN;
const release = process.env.SENTRY_RELEASE ?? "demo@1.0.0";
const environment = process.env.SENTRY_ENVIRONMENT ?? "production";

if (!dsn) {
  console.error(
    "Set SENTRY_DSN to the project's DSN (setup-project.mjs prints it).",
  );
  process.exit(2);
}

const parsed = new URL(dsn);
const projectId = parsed.pathname.split("/").filter(Boolean).pop();
const pathPrefix = parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/"));
const endpoint = `${parsed.protocol}//${parsed.host}${pathPrefix}/api/${projectId}/envelope/?sentry_key=${parsed.username}&sentry_version=7&sentry_client=mcp-events-demo/1.0.0`;

const eventId = () => randomUUID().replaceAll("-", "");
const now = () => Date.now() / 1000;
const user = { id: "demo-user-1", email: "shopper@example.com" };

async function sendEnvelope(itemType, payload) {
  const body = [
    JSON.stringify({
      event_id: payload.event_id,
      sent_at: new Date().toISOString(),
    }),
    JSON.stringify({ type: itemType }),
    JSON.stringify(payload),
  ].join("\n");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body,
  });
  if (!response.ok) {
    throw new Error(
      `${itemType} rejected: ${response.status} ${await response.text()}`,
    );
  }
  return payload.event_id;
}

let associatedEventId;
if (withError) {
  associatedEventId = await sendEnvelope("event", {
    event_id: eventId(),
    timestamp: now(),
    platform: "javascript",
    level: "error",
    release,
    environment,
    user,
    transaction: "/checkout",
    request: { url: "https://shop.example.com/checkout" },
    exception: {
      values: [
        {
          type: "TypeError",
          value: "Cannot read properties of undefined (reading 'total')",
          mechanism: { type: "onunhandledrejection", handled: false },
          stacktrace: {
            frames: [
              {
                function: "onClick",
                filename: "app:///src/components/PlaceOrderButton.tsx",
                lineno: 31,
                colno: 9,
                in_app: true,
              },
              {
                function: "submitOrder",
                filename: "app:///src/checkout/submitOrder.ts",
                lineno: 48,
                colno: 27,
                in_app: true,
              },
            ],
          },
        },
      ],
    },
  });
  console.log(`error sent: ${associatedEventId}`);
}

const feedbackId = await sendEnvelope("feedback", {
  event_id: eventId(),
  timestamp: now(),
  type: "feedback",
  platform: "javascript",
  level: "info",
  release,
  environment,
  user,
  request: { url: "https://shop.example.com/checkout" },
  contexts: {
    feedback: {
      message,
      contact_email: user.email,
      name: "Demo Shopper",
      source: "api",
      url: "https://shop.example.com/checkout",
      ...(associatedEventId && { associated_event_id: associatedEventId }),
    },
  },
});
console.log(`feedback sent for ${release}: ${feedbackId}`);
