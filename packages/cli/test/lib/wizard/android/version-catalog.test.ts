import { describe, expect, it } from "vitest";
import {
  normalizeCatalogAlias,
  readCatalogLibraries,
  readCatalogPluginIds,
} from "../../../../src/lib/wizard/android/version-catalog.js";

describe("normalizeCatalogAlias", () => {
  it.each([
    ["android-application", "android.application"],
    ["android_application", "android.application"],
    ["android.application", "android.application"],
    ["androidApplication", "androidApplication"],
  ])("normalizes %s to %s", (alias, expected) => {
    expect(normalizeCatalogAlias(alias)).toBe(expected);
  });
});

describe("readCatalogPluginIds", () => {
  it("reads the catalog Android Studio generates", () => {
    const toml = `[versions]
agp = "9.0.0"
kotlin = "2.2.0"

[libraries]
androidx-core-ktx = { group = "androidx.core", name = "core-ktx", version.ref = "coreKtx" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
`;

    expect(readCatalogPluginIds(toml)).toEqual(
      new Map([
        ["android.application", "com.android.application"],
        ["kotlin.compose", "org.jetbrains.kotlin.plugin.compose"],
      ]),
    );
  });

  it("reads the table form of a plugin", () => {
    const toml = `[plugins.androidApplication]
id = "com.android.application"
version.ref = "agp"

[plugins."android-library"]
id = 'com.android.library'
`;

    expect(readCatalogPluginIds(toml)).toEqual(
      new Map([
        ["androidApplication", "com.android.application"],
        ["android.library", "com.android.library"],
      ]),
    );
  });

  it("reads dotted keys and id:version strings", () => {
    const toml = `[plugins]
android-application.id = "com.android.application"
android-application.version.ref = "agp"
kotlin-android = "org.jetbrains.kotlin.android:2.2.0"
`;

    expect(readCatalogPluginIds(toml)).toEqual(
      new Map([
        ["android.application", "com.android.application"],
        ["kotlin.android", "org.jetbrains.kotlin.android"],
      ]),
    );
  });

  it("skips comments and entries outside the plugins table", () => {
    const toml = `[libraries]
android-application = { id = "com.android.application" }

[plugins]
# android-application = { id = "com.android.application" }
android-library = { id = "com.android.library" } # not an app
`;

    expect(readCatalogPluginIds(toml)).toEqual(
      new Map([["android.library", "com.android.library"]]),
    );
  });

  it("returns an empty map without a plugins table", () => {
    expect(readCatalogPluginIds(`[versions]\nagp = "9.0.0"\n`).size).toBe(0);
  });
});

describe("readCatalogLibraries", () => {
  it("reads each library notation and resolves version.ref", () => {
    const catalog = `[versions]
sentry = "8.60.0" # pinned

[libraries]
sentry-android = { module = "io.sentry:sentry-android", version.ref = "sentry" }
sentry-core = { group = "io.sentry", name = "sentry-android-core", version = "8.40.0" }
sentry-bom = "io.sentry:sentry-bom:8.61.0"
sentry-timber = { module = "io.sentry:sentry-android-timber" }
sentry-okhttp.module = "io.sentry:sentry-okhttp"
sentry-okhttp.version = "8.62.0"

[libraries.sentry-compose]
module = "io.sentry:sentry-compose-android"
version.ref = "sentry"
`;

    expect(readCatalogLibraries(catalog)).toEqual([
      { module: "io.sentry:sentry-android", version: "8.60.0" },
      { module: "io.sentry:sentry-android-core", version: "8.40.0" },
      { module: "io.sentry:sentry-bom", version: "8.61.0" },
      { module: "io.sentry:sentry-android-timber", version: undefined },
      { module: "io.sentry:sentry-okhttp", version: "8.62.0" },
      { module: "io.sentry:sentry-compose-android", version: "8.60.0" },
    ]);
  });

  it("gives null for versions it can't read as a string", () => {
    const catalog = `[versions]
rich = { strictly = "8.60.0" }

[libraries]
inline-rich = { module = "a:inline-rich", version = { strictly = "8.60.0" } }
dotted-rich = { module = "a:dotted-rich", version.prefer = "8.60.0" }
ref-to-rich = { module = "a:ref-to-rich", version.ref = "rich" }
missing-ref = { module = "a:missing-ref", version.ref = "missing" }
`;

    expect(readCatalogLibraries(catalog)).toEqual([
      { module: "a:inline-rich", version: null },
      { module: "a:dotted-rich", version: null },
      { module: "a:ref-to-rich", version: null },
      { module: "a:missing-ref", version: null },
    ]);
  });

  it("skips plugins, comments and entries without coordinates", () => {
    const catalog = `[plugins]
android-application = { id = "com.android.application", version = "9.0.0" }

[libraries]
# old = "io.sentry:sentry-android:7.0.0"
nameless = { group = "io.sentry", version = "8.60.0" }
`;

    expect(readCatalogLibraries(catalog)).toEqual([]);
  });
});
