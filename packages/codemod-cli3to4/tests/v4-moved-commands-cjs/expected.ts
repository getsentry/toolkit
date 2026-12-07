const { createSentrySDK: make } = require("sentry");
const Sentry = require("sentry");
const a = make();
const b = Sentry.createSentrySDK();
const c = require("sentry").default();
await a["debug-files"].proguard.upload({});
await b["debug-files"]["wasm-split"]({});
await c.sourcemap["react-native"].gradle({});
