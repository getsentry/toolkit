/**
 * Maven Central bundle of the standalone binaries.
 *
 * Every CLI release publishes `io.sentry:sentry-cli:<version>` to Maven
 * Central, so Gradle and Maven builds resolve the CLI like any other
 * dependency, through the repositories they already declare. Like
 * `com.google.protobuf:protoc`, the POM has `pom` packaging and each binary is
 * a file with a platform classifier:
 *
 *   io.sentry:sentry-cli:4.9.0:linux-x86_64@gz
 *
 * Each file is the release's gzip-compressed binary, byte for byte, so its
 * SHA-256 matches the release registry. Gzip keeps downloads under a third of
 * the raw binary's size, and Java's `GZIPInputStream` unpacks it.
 *
 * Craft's `maven` target publishes the bundle. It is a ZIP with one directory,
 * named like the ZIP, holding `pom-default.xml` and one
 * `<directory>-<classifier>.gz` per binary. Craft signs each file, and Maven
 * writes the checksums, when it uploads them.
 */

import { type Zippable, zipSync } from "fflate";

const MAVEN_GROUP_ID = "io.sentry";
const MAVEN_ARTIFACT_ID = "sentry-cli";

/**
 * Name of the bundle's ZIP and of its directory. It doesn't start with
 * `sentry-`, so the `.craft.yml` patterns for binaries skip it.
 */
export const MAVEN_BUNDLE_NAME = "maven-sentry-cli";

/**
 * Maven classifier of each binary target. The names follow protoc and
 * os-maven-plugin's `${os.detected.classifier}`: `osx`, `linux`, `windows`,
 * and `x86_64`, `aarch_64`. musl binaries add `-musl`, since those names have
 * no libc part.
 */
export const MAVEN_CLASSIFIERS: Record<string, string> = {
  "darwin-arm64": "osx-aarch_64",
  "darwin-x64": "osx-x86_64",
  "linux-arm64": "linux-aarch_64",
  "linux-arm64-musl": "linux-aarch_64-musl",
  "linux-x64": "linux-x86_64",
  "linux-x64-musl": "linux-x86_64-musl",
  "windows-arm64": "windows-aarch_64",
  "windows-x64": "windows-x86_64",
};

/** File name of a target's gzip-compressed binary in `dist-bin/`. */
export function gzipBinaryName(target: string): string {
  const exe = target.startsWith("windows-") ? ".exe" : "";
  return `sentry-${target}${exe}.gz`;
}

/**
 * The POM. Maven Central requires the name, description, URL, license,
 * developers, and SCM. `pom` packaging means no main artifact, and no sources
 * or Javadoc JARs.
 */
export function buildPom(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${MAVEN_GROUP_ID}</groupId>
  <artifactId>${MAVEN_ARTIFACT_ID}</artifactId>
  <version>${version}</version>
  <packaging>pom</packaging>
  <name>Sentry CLI</name>
  <description>The Sentry command-line interface. One gzip-compressed executable per platform, by classifier.</description>
  <url>https://cli.sentry.dev</url>
  <licenses>
    <license>
      <name>FSL-1.1-Apache-2.0</name>
      <url>https://github.com/getsentry/toolkit/blob/main/packages/cli/LICENSE.md</url>
      <distribution>repo</distribution>
    </license>
  </licenses>
  <developers>
    <developer>
      <id>getsentry</id>
      <name>Sentry Team and Contributors</name>
      <url>https://github.com/getsentry/</url>
    </developer>
  </developers>
  <scm>
    <connection>scm:git:https://github.com/getsentry/toolkit.git</connection>
    <developerConnection>scm:git:ssh://git@github.com/getsentry/toolkit.git</developerConnection>
    <url>https://github.com/getsentry/toolkit</url>
  </scm>
</project>
`;
}

/**
 * Builds the bundle ZIP from each target's gzip-compressed binary. The files
 * are stored, not deflated again.
 */
export function buildMavenBundle(options: {
  version: string;
  binaries: Record<string, Uint8Array>;
}): Uint8Array {
  const dir = MAVEN_BUNDLE_NAME;
  const files: Zippable = {
    [`${dir}/pom-default.xml`]: new TextEncoder().encode(
      buildPom(options.version),
    ),
  };
  for (const [target, classifier] of Object.entries(MAVEN_CLASSIFIERS)) {
    const binary = options.binaries[target];
    if (!binary) {
      throw new Error(`Missing the gzip-compressed binary of ${target}`);
    }
    files[`${dir}/${dir}-${classifier}.gz`] = [binary, { level: 0 }];
  }
  return zipSync(files);
}
