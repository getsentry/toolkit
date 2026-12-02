import { describe, expect, it } from "vitest";
import {
  normalizeCatalogAlias,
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
