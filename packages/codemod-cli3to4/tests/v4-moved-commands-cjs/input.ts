const { createSentrySDK: make } = require("sentry");
const Sentry = require("sentry");
const a = make();
const b = Sentry.createSentrySDK();
const c = require("sentry").default();
await a.proguard.upload({});
await b["wasm-split"]({});
await c["react-native"].gradle({});
