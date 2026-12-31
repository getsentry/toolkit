/**
 * Tests for the auto labels in script/lib/platform-corpus-labels.ts.
 */

import { describe, expect, test } from "vitest";
import { labelManifest } from "../../script/lib/platform-corpus-labels.js";
import { parseManifest } from "../../src/lib/platform-detect/manifests.js";

function label(path: string, content: string, goIntegration?: string) {
  const manifest = parseManifest(path, content);
  if (!manifest) {
    throw new Error(`not a manifest: ${path}`);
  }
  return labelManifest(manifest, content, goIntegration);
}

function packageJson(dependencies: Record<string, string>): string {
  return JSON.stringify({ dependencies });
}

describe("labelManifest", () => {
  test("a framework SDK labels its platform and drops the SDKs it includes", () => {
    expect(
      label(
        "package.json",
        packageJson({
          "@sentry/nextjs": "1",
          "@sentry/react": "1",
          "@sentry/node": "1",
        }),
      ),
    ).toEqual({
      platforms: ["javascript-nextjs"],
      sdks: ["@sentry/nextjs"],
      pending: false,
    });
  });

  test("two SDKs that don't include each other give two platforms", () => {
    expect(
      label(
        "package.json",
        packageJson({ "@sentry/sveltekit": "1", "@sentry/cloudflare": "1" }),
      ),
    ).toMatchObject({
      platforms: ["javascript-sveltekit", "node-cloudflare-workers"],
      pending: false,
    });
  });

  test("a Java SDK row records the artifact it depends on", () => {
    expect(
      label(
        "build.gradle",
        'dependencies {\n  implementation "io.sentry:sentry-spring-boot-starter-jakarta:8.0.0"\n}\n',
      ),
    ).toEqual({
      platforms: ["java-spring-boot"],
      sdks: ["io.sentry:sentry-spring-boot-starter-jakarta"],
      pending: false,
    });
  });

  test("a server SDK doesn't absorb the browser SDK beside it", () => {
    expect(
      label(
        "package.json",
        packageJson({ "@sentry/node": "1", "@sentry/browser": "1" }),
      )?.sdks,
    ).toEqual(["@sentry/browser", "@sentry/node"]);
    expect(
      label(
        "package.json",
        packageJson({ "@sentry/react": "1", "@sentry/browser": "1" }),
      )?.sdks,
    ).toEqual(["@sentry/react"]);
  });

  test("an SDK for a family of platforms waits for a person", () => {
    expect(
      label("package.json", packageJson({ "@sentry/node": "1", express: "4" })),
    ).toEqual({
      platforms: ["node"],
      sdks: ["@sentry/node"],
      pending: true,
    });
    expect(
      label("requirements.txt", "sentry-sdk==2.0\ndjango\n"),
    ).toMatchObject({
      platforms: ["python"],
      pending: true,
    });
  });

  test("Python extras and Go integrations name the framework", () => {
    expect(
      label("requirements.txt", "sentry-sdk[flask]==2.0\nflask\n"),
    ).toMatchObject({
      platforms: ["python-flask"],
      pending: false,
    });
    expect(
      label(
        "go.mod",
        "module x\n\nrequire github.com/getsentry/sentry-go v0.30.0\n",
        "gin",
      ),
    ).toMatchObject({ platforms: ["go-gin"], pending: false });
    // net/http has no platform of its own, so the row waits for a person.
    expect(
      label(
        "go.mod",
        "module x\n\nrequire github.com/getsentry/sentry-go v0.30.0\n",
        "http",
      ),
    ).toEqual({ platforms: ["go"], sdks: ["sentry-go/http"], pending: true });
  });

  test("React Native with Expo is Expo", () => {
    expect(
      label(
        "package.json",
        packageJson({ "@sentry/react-native": "1", expo: "51" }),
      ),
    ).toMatchObject({ platforms: ["expo"] });
  });

  test("a manifest without a Sentry SDK has no label", () => {
    expect(label("package.json", packageJson({ react: "18" }))).toBeUndefined();
  });
});
