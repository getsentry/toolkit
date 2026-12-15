import * as Sentry from "@sentry/react";
import { scrubBreadcrumb, scrubEvent } from "./lib/sentry-scrub.ts";

Sentry.init({
  // The `cli-local-website` project.
  dsn: "https://25f0e0d53b15dfe8a51642d6686bf878@o1.ingest.us.sentry.io/4512596707180544",
  // Only deployed builds report; `vite dev` and tests stay quiet.
  enabled: import.meta.env.PROD,
  // Vercel exposes these to Vite builds: production or preview, and the commit.
  environment: import.meta.env.VITE_VERCEL_ENV ?? import.meta.env.MODE,
  release: import.meta.env.VITE_VERCEL_GIT_COMMIT_SHA,
  // Errors only: no tracing or replay, so no captured telemetry or receiver
  // traffic leaves the browser.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    urlQueryParams: false,
  },
  allowUrls: [window.location.origin],
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSend: scrubEvent,
});
