/**
 * Labels for the auto-labeled platform corpus: the Sentry platforms a
 * manifest's direct Sentry SDK dependencies set up.
 */

import { FRAMEWORKS } from "../../src/lib/platform-detect/detect.js";
import type { ParsedManifest } from "../../src/lib/platform-detect/manifests.js";
import { PLATFORM_SNAPSHOT } from "../../src/lib/platform-snapshot.js";

/** Registry package name → platforms it sets up */
const PLATFORMS_BY_PACKAGE = new Map<string, string[]>();
for (const p of PLATFORM_SNAPSHOT) {
  if (p.package) {
    PLATFORMS_BY_PACKAGE.set(p.package, [
      ...(PLATFORMS_BY_PACKAGE.get(p.package) ?? []),
      p.platform,
    ]);
  }
}

/**
 * npm SDKs another SDK in the same manifest already includes, from each
 * SDK's npm dependencies. Server SDKs such as `@sentry/node` don't include
 * `@sentry/browser`, so a manifest with both keeps both.
 */
const SUBSUMED_BY: Readonly<Record<string, readonly string[]>> = {
  "@sentry/browser": [
    "@sentry/react",
    "@sentry/vue",
    "@sentry/angular",
    "@sentry/svelte",
    "@sentry/solid",
    "@sentry/ember",
    "@sentry/gatsby",
    "@sentry/nextjs",
    "@sentry/remix",
    "@sentry/sveltekit",
    "@sentry/nuxt",
    "@sentry/astro",
    "@sentry/react-router",
    "@sentry/solidstart",
    "@sentry/tanstackstart-react",
    "@sentry/electron",
    "@sentry/capacitor",
    "@sentry/react-native",
  ],
  "@sentry/node": [
    "@sentry/nextjs",
    "@sentry/remix",
    "@sentry/sveltekit",
    "@sentry/nuxt",
    "@sentry/astro",
    "@sentry/react-router",
    "@sentry/solidstart",
    "@sentry/tanstackstart-react",
    "@sentry/nestjs",
    "@sentry/aws-serverless",
    "@sentry/google-cloud-serverless",
    "@sentry/bun",
    "@sentry/electron",
    "@sentry/hono",
  ],
  "@sentry/react": [
    "@sentry/nextjs",
    "@sentry/remix",
    "@sentry/react-router",
    "@sentry/gatsby",
    "@sentry/tanstackstart-react",
  ],
  "@sentry/vue": ["@sentry/nuxt"],
  "@sentry/svelte": ["@sentry/sveltekit"],
  "@sentry/solid": ["@sentry/solidstart"],
};

const PYTHON_FRAMEWORKS = new Set([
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
]);

export const DETECTABLE = new Set(FRAMEWORKS.map((f) => f.platform));

/** The label a manifest's direct Sentry dependencies give its directory. */
export type Label = {
  readonly platforms: string[];
  readonly sdks: string[];
  /** The SDK covers several platforms, so a person picks the label */
  readonly pending: boolean;
};

function npmLabel(manifest: ParsedManifest): Label | undefined {
  const deps = new Set([...manifest.dependencies, ...manifest.devDependencies]);
  const sdks = [...deps].filter((d) => PLATFORMS_BY_PACKAGE.has(`npm:${d}`));
  const kept = sdks.filter((sdk) => {
    const by = SUBSUMED_BY[sdk] ?? [];
    return !sdks.some((other) => other !== sdk && by.includes(other));
  });
  if (kept.length === 0) {
    return;
  }
  const platforms: string[] = [];
  let pending = false;
  for (const sdk of kept) {
    const options = PLATFORMS_BY_PACKAGE.get(`npm:${sdk}`) ?? [];
    if (sdk === "@sentry/react-native") {
      platforms.push(deps.has("expo") ? "expo" : "react-native");
    } else if (sdk === "@sentry/cloudflare") {
      platforms.push("node-cloudflare-workers");
    } else if (sdk === "@sentry/capacitor") {
      platforms.push(
        [...deps].some((d) => d.startsWith("@ionic/")) ? "ionic" : "capacitor",
      );
    } else if (options.length === 1 && options[0]) {
      platforms.push(options[0]);
    } else {
      pending = true;
      platforms.push(options.includes("node") ? "node" : (options[0] ?? ""));
    }
  }
  return {
    platforms: [...new Set(platforms)].sort(),
    sdks: kept.sort(),
    pending,
  };
}

function pythonLabel(
  manifest: ParsedManifest,
  content: string,
): Label | undefined {
  const deps = new Set([...manifest.dependencies, ...manifest.devDependencies]);
  if (!deps.has("sentry-sdk")) {
    return;
  }
  const extras = [...content.matchAll(/sentry-sdk\s*\[([^\]]+)\]/gi)].flatMap(
    (m) => (m[1] ?? "").split(",").map((e) => e.trim().toLowerCase()),
  );
  const frameworks = new Set(extras.filter((e) => PYTHON_FRAMEWORKS.has(e)));
  // FastAPI runs on Starlette, and its extra pulls Starlette's in.
  if (frameworks.has("fastapi")) {
    frameworks.delete("starlette");
  }
  // One app runs one web framework; several extras leave it open.
  const [only] = frameworks;
  return {
    platforms: frameworks.size === 1 ? [`python-${only}`] : ["python"],
    sdks: ["sentry-sdk"],
    pending: frameworks.size !== 1,
  };
}

function simpleLabel(
  deps: ReadonlySet<string>,
  table: readonly [dependency: string | RegExp, platform: string][],
  generic: readonly [dependency: string, platform: string],
): Label | undefined {
  const matched = table.filter(([dep]) =>
    typeof dep === "string"
      ? deps.has(dep)
      : [...deps].some((d) => dep.test(d)),
  );
  if (matched.length > 0) {
    return {
      platforms: [...new Set(matched.map(([, p]) => p))].sort(),
      sdks: [...deps]
        .filter((d) =>
          matched.some(([dep]) =>
            typeof dep === "string" ? d === dep : dep.test(d),
          ),
        )
        .sort(),
      pending: false,
    };
  }
  return deps.has(generic[0])
    ? { platforms: [generic[1]], sdks: [generic[0]], pending: true }
    : undefined;
}

/** Label of one manifest, from its direct Sentry dependencies. */
export function labelManifest(
  manifest: ParsedManifest,
  content: string,
  goIntegration: string | undefined,
): Label | undefined {
  const deps = new Set([...manifest.dependencies, ...manifest.devDependencies]);
  switch (manifest.ecosystem) {
    case "javascript":
      return npmLabel(manifest);
    case "python":
      return pythonLabel(manifest, content);
    case "ruby":
      return simpleLabel(
        deps,
        [["sentry-rails", "ruby-rails"]],
        ["sentry-ruby", "ruby"],
      );
    case "php":
      return simpleLabel(
        deps,
        [
          ["sentry/sentry-laravel", "php-laravel"],
          ["sentry/sentry-symfony", "php-symfony"],
        ],
        ["sentry/sentry", "php"],
      );
    case "go":
      if (!deps.has("github.com/getsentry/sentry-go")) {
        return;
      }
      // `sentry-go/http` wraps net/http, which has no platform of its own.
      return goIntegration && DETECTABLE.has(`go-${goIntegration}`)
        ? {
            platforms: [`go-${goIntegration}`],
            sdks: [`sentry-go/${goIntegration}`],
            pending: false,
          }
        : {
            platforms: ["go"],
            sdks: [goIntegration ? `sentry-go/${goIntegration}` : "sentry-go"],
            pending: true,
          };
    case "java":
      return simpleLabel(
        deps,
        [
          [/^io\.sentry:sentry-spring-boot/, "java-spring-boot"],
          [/^io\.sentry:sentry-android/, "android"],
          ["plugin:io.sentry.android.gradle", "android"],
        ],
        ["io.sentry:sentry", "java"],
      );
    case "dart":
      return simpleLabel(
        deps,
        [["sentry_flutter", "flutter"]],
        ["sentry", "dart"],
      );
    case "dotnet":
      return simpleLabel(
        deps,
        [
          ["Sentry.AspNetCore", "dotnet-aspnetcore"],
          ["Sentry.Maui", "dotnet-maui"],
        ],
        ["Sentry", "dotnet"],
      );
    default:
      return;
  }
}
