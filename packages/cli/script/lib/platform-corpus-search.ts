/**
 * GitHub code search queries that find manifests depending directly on a
 * Sentry SDK, for the auto-labeled part of the platform corpus.
 */

/** One code search query and how many result pages to read. */
export type CorpusQuery = {
  /** Code search text, such as `"@sentry/react" filename:package.json` */
  readonly q: string;
  /** Result pages of 100 to read; code search stops at 10 */
  readonly pages: number;
};

const NPM_SDKS: Readonly<Record<string, number>> = {
  // Common platforms get fewer pages so they don't swamp the corpus.
  "@sentry/nextjs": 3,
  "@sentry/react": 3,
  "@sentry/vue": 3,
  "@sentry/node": 3,
  "@sentry/browser": 2,
  "@sentry/angular": 4,
  "@sentry/svelte": 4,
  "@sentry/sveltekit": 6,
  "@sentry/nuxt": 6,
  "@sentry/remix": 6,
  "@sentry/astro": 6,
  "@sentry/react-router": 6,
  "@sentry/solid": 4,
  "@sentry/solidstart": 4,
  "@sentry/gatsby": 4,
  "@sentry/ember": 4,
  "@sentry/electron": 6,
  "@sentry/react-native": 6,
  "@sentry/capacitor": 6,
  "@sentry/bun": 4,
  "@sentry/deno": 3,
  "@sentry/cloudflare": 6,
  "@sentry/aws-serverless": 4,
  "@sentry/google-cloud-serverless": 3,
  "@sentry/nestjs": 6,
  "@sentry/hono": 4,
  "@sentry/tanstackstart-react": 4,
};

/** `sentry-sdk[extra]` extras that name a framework */
const PYTHON_EXTRAS = [
  "django",
  "flask",
  "fastapi",
  "starlette",
  "aiohttp",
  "sanic",
  "quart",
  "tornado",
  "falcon",
  "pyramid",
  "bottle",
  "litestar",
  "chalice",
  "celery",
];

/** `github.com/getsentry/sentry-go/<x>` integrations that name a framework */
export const GO_INTEGRATIONS = [
  "gin",
  "echo",
  "fiber",
  "fasthttp",
  "iris",
  "negroni",
  "martini",
  "http",
];

/**
 * Setup code that runs a framework SDK on a runtime the SDK covers, from
 * each framework's Cloudflare guide on docs.sentry.io. The app needs no
 * `@sentry/cloudflare` dependency, but its guide set includes the runtime.
 */
export const RUNTIME_MARKERS: readonly {
  readonly marker: string;
  readonly framework: string;
  readonly runtime: string;
}[] = [
  {
    marker: "initCloudflareSentryHandle",
    framework: "javascript-sveltekit",
    runtime: "node-cloudflare-workers",
  },
  {
    marker: "sentryCloudflareNitroPlugin",
    framework: "javascript-nuxt",
    runtime: "node-cloudflare-workers",
  },
  {
    marker: "@sentry/nextjs/cloudflare",
    framework: "javascript-nextjs",
    runtime: "node-cloudflare-workers",
  },
];

function q(text: string, pages: number): CorpusQuery {
  return { q: text, pages };
}

/** Queries for {@link RUNTIME_MARKERS} in source files. */
export function markerQueries(): CorpusQuery[] {
  return RUNTIME_MARKERS.flatMap(({ marker }) =>
    ["TypeScript", "JavaScript"].map((language) =>
      q(`"${marker}" language:${language}`, 3),
    ),
  );
}

/** The runtime marker a query searches for, if any. */
export function markerOf(
  query: string,
): (typeof RUNTIME_MARKERS)[number] | undefined {
  return RUNTIME_MARKERS.find(({ marker }) => query.startsWith(`"${marker}"`));
}

/** Every query the collector runs, in order. */
export function corpusQueries(): CorpusQuery[] {
  const queries: CorpusQuery[] = [...markerQueries()];
  for (const [pkg, pages] of Object.entries(NPM_SDKS)) {
    queries.push(q(`"${pkg}" filename:package.json`, pages));
  }
  for (const extra of PYTHON_EXTRAS) {
    queries.push(q(`"sentry-sdk[${extra}" filename:requirements.txt`, 3));
    queries.push(q(`"sentry-sdk[${extra}" filename:pyproject.toml`, 2));
  }
  queries.push(q(`"sentry-sdk" filename:requirements.txt`, 2));
  queries.push(q(`"sentry-rails" filename:Gemfile`, 6));
  queries.push(q(`"sentry-ruby" filename:Gemfile`, 1));
  queries.push(q(`"sentry/sentry-laravel" filename:composer.json`, 6));
  queries.push(q(`"sentry/sentry-symfony" filename:composer.json`, 6));
  queries.push(q(`"sentry/sentry" filename:composer.json`, 1));
  for (const integration of GO_INTEGRATIONS) {
    queries.push(
      q(`"github.com/getsentry/sentry-go/${integration}" language:Go`, 3),
    );
  }
  queries.push(q(`"github.com/getsentry/sentry-go" filename:go.mod`, 2));
  for (const file of ["build.gradle", "build.gradle.kts", "pom.xml"]) {
    queries.push(q(`"sentry-spring-boot" filename:${file}`, 3));
  }
  for (const file of ["build.gradle", "build.gradle.kts"]) {
    queries.push(q(`"io.sentry:sentry-android" filename:${file}`, 3));
    queries.push(q(`"io.sentry.android.gradle" filename:${file}`, 3));
  }
  queries.push(q(`"sentry_flutter" filename:pubspec.yaml`, 6));
  queries.push(q(`"Sentry.AspNetCore" extension:csproj`, 5));
  queries.push(q(`"Sentry.Maui" extension:csproj`, 4));
  queries.push(q(`"Sentry" extension:csproj`, 1));
  queries.push(q(`"getsentry/sentry-cocoa" filename:Package.swift`, 3));
  queries.push(q(`"pod 'Sentry" filename:Podfile`, 3));
  return queries;
}
