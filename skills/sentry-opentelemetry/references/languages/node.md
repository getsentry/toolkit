# Node.js

Check the major version of the `@opentelemetry/*` packages already installed
before you copy code. OpenTelemetry JS v2 and v3 differ, for example in where
`BatchSpanProcessor` comes from and how it takes its exporter.

## Native OTel

Zero-code, driven by the environment variables in SKILL.md:

```bash
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
export OTEL_LOGS_EXPORTER="otlp"
node --require @opentelemetry/auto-instrumentations-node/register app.js
```

Or install `@opentelemetry/sdk-node` too and start the SDK in code, before
anything else is imported. With no exporter passed, `NodeSDK` reads the same
variables:

```typescript
// instrumentation.ts, loaded first: node --import ./instrumentation.js app.js
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";

const sdk = new NodeSDK({
  instrumentations: [getNodeAutoInstrumentations()],
});

sdk.start();
process.on("SIGTERM", () => sdk.shutdown());
```

- The JS exporters default to `http/protobuf`.
- ES modules also need OTel's ESM loader hook. See
  <https://opentelemetry.io/docs/zero-code/js/>.
- The auto-instrumentations include bridges for `pino`, `winston`, and
  `bunyan`, so their logs export with trace context.
- A bundler can break the `require` hooks that auto-instrumentation uses.
  Mark instrumented packages as externals.

## With a Sentry SDK

Sentry SDK v11. OTel owns spans and exports them over OTLP.
`openTelemetryIntegration()` sends no spans; it attaches Sentry errors, logs,
and metrics to the active OTel span. Initialize OTel first:

```javascript
// instrument.mjs (OpenTelemetry JS v2)
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import * as Sentry from "@sentry/node";

const dsn = "<dsn>";
const endpoint = Sentry.getOtlpTracesEndpoint(dsn); // { url, headers }
if (!endpoint) throw new Error("Could not parse the Sentry DSN");

const provider = new NodeTracerProvider({
  spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter(endpoint))],
});
provider.register();

Sentry.init({
  dsn,
  enableOpenTelemetrySetup: false,
  // No tracesSampleRate or tracesSampler: OpenTelemetry owns tracing.
  integrations: [Sentry.openTelemetryIntegration()],
});
```

With OpenTelemetry JS v3 and `NodeSDK`, pass
`new BatchSpanProcessor({ exporter: new OTLPTraceExporter(endpoint) })` from
`@opentelemetry/sdk-trace` in `spanProcessors`.

- If the app already has a provider, add the exporter to it. Do not register
  a second provider.
- Set `enableOpenTelemetrySetup: false` explicitly. It defaults to on in
  `@sentry/nextjs` and `@sentry/sveltekit`.
- Sampling goes on the OTel provider. Sentry's sample options do not affect
  OTLP spans.
- The v11 SDK no longer reads `OTEL_SERVICE_NAME` or
  `OTEL_RESOURCE_ATTRIBUTES`. Set them on the OTel side.
- To keep traces elsewhere and use Sentry only for errors, drop the Sentry
  exporter and keep `openTelemetryIntegration()`.

Docs:
<https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/opentelemetry/>,
<https://docs.sentry.io/platforms/javascript/guides/node/opentelemetry/custom-setup/>
