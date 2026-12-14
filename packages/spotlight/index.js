// `@spotlightjs/spotlight` 5 only forwards the `spotlight` command to
// `sentry local`. Spotlight 4's Node API, such as `setupSpotlight` and
// `startServer`, has no replacement, so importing it fails right away.
throw new Error(
  "@spotlightjs/spotlight 5 has no Node API: `setupSpotlight`, `startServer` and `@spotlightjs/spotlight/sdk` were removed with Spotlight. Pin @spotlightjs/spotlight@4, or run `sentry local` instead: https://cli.sentry.dev/migrating-from-spotlight/",
);
