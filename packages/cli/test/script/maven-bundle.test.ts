import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { describe, expect, test } from "vitest";
import {
  buildMavenBundle,
  buildModuleMetadata,
  buildPom,
  gzipBinaryName,
  LIBC_ATTRIBUTE,
  MAVEN_CLASSIFIERS,
} from "../../script/lib/maven-bundle.js";
import { WHEEL_TARGETS } from "../../script/lib/python-wheel.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function binaries(): Record<string, Uint8Array> {
  return Object.fromEntries(
    Object.keys(MAVEN_CLASSIFIERS).map((target) => [
      target,
      encoder.encode(`gzip of ${target}`),
    ]),
  );
}

describe("MAVEN_CLASSIFIERS", () => {
  test("covers every binary target", () => {
    // WHEEL_TARGETS lists every target but the musl ones.
    expect(Object.keys(MAVEN_CLASSIFIERS).sort()).toEqual(
      [
        ...Object.keys(WHEEL_TARGETS),
        "linux-arm64-musl",
        "linux-x64-musl",
      ].sort(),
    );
  });
});

describe("gzipBinaryName", () => {
  test.each([
    ["linux-x64", "sentry-linux-x64.gz"],
    ["linux-arm64-musl", "sentry-linux-arm64-musl.gz"],
    ["windows-x64", "sentry-windows-x64.exe.gz"],
  ])("%s", (target, name) => {
    expect(gzipBinaryName(target)).toBe(name);
  });
});

describe("buildPom", () => {
  test("has the coordinates and the fields Maven Central requires", () => {
    const pom = buildPom("4.9.0");
    for (const field of [
      "<groupId>io.sentry</groupId>",
      "<artifactId>sentry-cli</artifactId>",
      "<version>4.9.0</version>",
      "<packaging>pom</packaging>",
      "<name>Sentry CLI</name>",
      "<description>",
      "<url>https://cli.sentry.dev</url>",
      "<name>FSL-1.1-Apache-2.0</name>",
      "<developer>",
      "<connection>scm:git:https://github.com/getsentry/toolkit.git</connection>",
      "<!-- do_not_remove: published-with-gradle-metadata -->",
    ]) {
      expect(pom).toContain(field);
    }
  });
});

describe("buildModuleMetadata", () => {
  const metadata = JSON.parse(buildModuleMetadata("4.9.0", binaries()));

  test("names the component", () => {
    expect(metadata.formatVersion).toBe("1.1");
    expect(metadata.component).toMatchObject({
      group: "io.sentry",
      module: "sentry-cli",
      version: "4.9.0",
    });
  });

  test("has one variant per classifier, by OS, architecture, and libc", () => {
    const byName = Object.fromEntries(
      metadata.variants.map((variant: { name: string; attributes: object }) => [
        variant.name,
        variant.attributes,
      ]),
    );
    expect(Object.keys(byName).sort()).toEqual(
      Object.values(MAVEN_CLASSIFIERS).sort(),
    );
    expect(byName["osx-aarch_64"]).toEqual({
      "org.gradle.native.architecture": "aarch64",
      "org.gradle.native.operatingSystem": "macos",
    });
    expect(byName["windows-x86_64"]).toEqual({
      "org.gradle.native.architecture": "x86-64",
      "org.gradle.native.operatingSystem": "windows",
    });
    expect(byName["linux-x86_64-musl"]).toEqual({
      "org.gradle.native.architecture": "x86-64",
      "org.gradle.native.operatingSystem": "linux",
      [LIBC_ATTRIBUTE]: "musl",
    });
  });

  test("points each variant at its classified file, with its checksums", () => {
    const variant = metadata.variants.find(
      (v: { name: string }) => v.name === "linux-aarch_64",
    );
    const binary = encoder.encode("gzip of linux-arm64");
    expect(variant.files).toEqual([
      {
        name: "sentry-cli-4.9.0-linux-aarch_64.gz",
        url: "sentry-cli-4.9.0-linux-aarch_64.gz",
        size: binary.byteLength,
        sha512: createHash("sha512").update(binary).digest("hex"),
        sha256: createHash("sha256").update(binary).digest("hex"),
        sha1: createHash("sha1").update(binary).digest("hex"),
        md5: createHash("md5").update(binary).digest("hex"),
      },
    ]);
  });
});

describe("buildMavenBundle", () => {
  test("holds the POM, the module metadata, and one file per classifier", () => {
    const input = binaries();
    const files = unzipSync(
      buildMavenBundle({ version: "4.9.0", binaries: input }),
    );

    expect(Object.keys(files).sort()).toEqual(
      [
        "maven-sentry-cli/pom-default.xml",
        "maven-sentry-cli/maven-sentry-cli.module",
        ...Object.values(MAVEN_CLASSIFIERS).map(
          (classifier) => `maven-sentry-cli/maven-sentry-cli-${classifier}.gz`,
        ),
      ].sort(),
    );
    expect(decoder.decode(files["maven-sentry-cli/pom-default.xml"])).toBe(
      buildPom("4.9.0"),
    );
    expect(
      decoder.decode(files["maven-sentry-cli/maven-sentry-cli.module"]),
    ).toBe(buildModuleMetadata("4.9.0", input));
    expect(
      files["maven-sentry-cli/maven-sentry-cli-windows-x86_64.gz"],
    ).toEqual(input["windows-x64"]);
    expect(files["maven-sentry-cli/maven-sentry-cli-osx-aarch_64.gz"]).toEqual(
      input["darwin-arm64"],
    );
  });

  test("fails when a binary is missing", () => {
    const input = binaries();
    delete input["linux-x64-musl"];
    expect(() =>
      buildMavenBundle({ version: "4.9.0", binaries: input }),
    ).toThrow("linux-x64-musl");
  });
});
