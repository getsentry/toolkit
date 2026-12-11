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
 * Gradle module metadata also lists each binary as a variant with the
 * `OperatingSystemFamily` and `MachineArchitecture` attributes, so a Gradle
 * configuration that requests them resolves `io.sentry:sentry-cli:4.9.0` to
 * the host's binary without a classifier. musl binaries add the
 * `io.sentry.cli.libc` attribute with the value `musl`. A configuration that
 * doesn't request it gets the glibc binary.
 *
 * Each file is the release's gzip-compressed binary, byte for byte, so its
 * SHA-256 matches the release registry. Gzip keeps downloads under a third of
 * the raw binary's size, and Java's `GZIPInputStream` unpacks it.
 *
 * Craft's `maven` target publishes the bundle. It is a ZIP with one directory,
 * named like the ZIP, holding `pom-default.xml`, the module metadata as
 * `<directory>.module`, and one `<directory>-<classifier>.gz` per binary.
 * Craft signs each file, and Maven writes the checksums, when it uploads them.
 */

import { createHash } from "node:crypto";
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

/** Gradle attribute that tells musl binaries apart. */
export const LIBC_ATTRIBUTE = "io.sentry.cli.libc";

/** `OperatingSystemFamily` value of each target OS. */
const GRADLE_OS: Record<string, string> = {
  darwin: "macos",
  linux: "linux",
  windows: "windows",
};

/** `MachineArchitecture` value of each target architecture. */
const GRADLE_ARCH: Record<string, string> = {
  arm64: "aarch64",
  x64: "x86-64",
};

/** File name of a target's gzip-compressed binary in `dist-bin/`. */
export function gzipBinaryName(target: string): string {
  const exe = target.startsWith("windows-") ? ".exe" : "";
  return `sentry-${target}${exe}.gz`;
}

/**
 * The POM. Maven Central requires the name, description, URL, license,
 * developers, and SCM. `pom` packaging means no main artifact, and no sources
 * or Javadoc JARs. The `do_not_remove` comment tells Gradle to read the module
 * metadata.
 */
export function buildPom(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <!-- do_not_remove: published-with-gradle-metadata -->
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

function binaryOf(
  binaries: Record<string, Uint8Array>,
  target: string,
): Uint8Array {
  const binary = binaries[target];
  if (!binary) {
    throw new Error(`Missing the gzip-compressed binary of ${target}`);
  }
  return binary;
}

function digest(algorithm: string, data: Uint8Array): string {
  return createHash(algorithm).update(data).digest("hex");
}

/**
 * The Gradle module metadata: one variant per binary, by OS, architecture,
 * and libc. File URLs are the Maven repository names of the classified files.
 * See https://github.com/gradle/gradle/blob/master/platforms/documentation/docs/src/docs/design/gradle-module-metadata-latest-specification.md
 */
export function buildModuleMetadata(
  version: string,
  binaries: Record<string, Uint8Array>,
): string {
  const variants = Object.entries(MAVEN_CLASSIFIERS).map(
    ([target, classifier]) => {
      const binary = binaryOf(binaries, target);
      const [os = "", arch = "", libc] = target.split("-");
      const name = `${MAVEN_ARTIFACT_ID}-${version}-${classifier}.gz`;
      return {
        name: classifier,
        attributes: {
          "org.gradle.native.architecture": GRADLE_ARCH[arch],
          "org.gradle.native.operatingSystem": GRADLE_OS[os],
          ...(libc ? { [LIBC_ATTRIBUTE]: libc } : {}),
        },
        files: [
          {
            name,
            url: name,
            size: binary.byteLength,
            sha512: digest("sha512", binary),
            sha256: digest("sha256", binary),
            sha1: digest("sha1", binary),
            md5: digest("md5", binary),
          },
        ],
      };
    },
  );
  const metadata = {
    formatVersion: "1.1",
    component: {
      group: MAVEN_GROUP_ID,
      module: MAVEN_ARTIFACT_ID,
      version,
      attributes: { "org.gradle.status": "release" },
    },
    variants,
  };
  return `${JSON.stringify(metadata, null, 2)}\n`;
}

/**
 * Builds the bundle ZIP from each target's gzip-compressed binary. The
 * binaries are stored, not deflated again.
 */
export function buildMavenBundle(options: {
  version: string;
  binaries: Record<string, Uint8Array>;
}): Uint8Array {
  const { version, binaries } = options;
  const dir = MAVEN_BUNDLE_NAME;
  const encoder = new TextEncoder();
  const files: Zippable = {
    [`${dir}/pom-default.xml`]: encoder.encode(buildPom(version)),
    [`${dir}/${dir}.module`]: encoder.encode(
      buildModuleMetadata(version, binaries),
    ),
  };
  for (const [target, classifier] of Object.entries(MAVEN_CLASSIFIERS)) {
    files[`${dir}/${dir}-${classifier}.gz`] = [
      binaryOf(binaries, target),
      { level: 0 },
    ];
  }
  return zipSync(files);
}
