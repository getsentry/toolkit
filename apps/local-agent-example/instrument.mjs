import * as Sentry from "@sentry/node";

// No DSN. `sentry local run` points the SDK
// at your machine.
Sentry.init({
  sendDefaultPii: true, // prompts and tool I/O
  enableLogs: true,
});
