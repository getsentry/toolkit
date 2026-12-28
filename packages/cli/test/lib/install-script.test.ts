/**
 * Exercises the shell installer with a fake downloaded executable. Real PTYs
 * verify terminal reconnection for setup and the existing init handoff.
 */

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  applyScenario,
  INSTALL_SCENARIOS,
  LATEST_VERSION,
  registryTemplate,
  type ServedAsset,
  toolkitDownload,
} from "./install-scenarios.js";
import { CI_ENV_VARS } from "../../src/lib/ci.js";
import { SENTRY_CLI_SHIM_ARG } from "../../src/lib/sentry-cli-compat.js";
import { at } from "../helpers.js";

const installScript = join(import.meta.dirname, "..", "..", "install");
const downloadedExecutable = `#!/usr/bin/env bash
set -euo pipefail
record_tty() {
  for fd in 0 1 2; do
    if [[ -t "$fd" ]]; then
      printf '%s:true\\n' "$fd" >&3
    else
      printf '%s:false\\n' "$fd" >&3
    fi
  done
  if { : </dev/tty; } 2>/dev/null; then
    printf 'controlling:true\\n' >&3
  else
    printf 'controlling:false\\n' >&3
  fi
}
if [[ "$1" == "cli" && "$2" == "setup" ]]; then
  printf '%s\\n' "$@" > "$SENTRY_TEST_DIR/setup-args"
  printf '%s\\n' "$0" > "$SENTRY_TEST_DIR/setup-binary"
  printf '%s\\n' "\${SENTRY_HANDOFF:-}" > "$SENTRY_TEST_DIR/setup-handoff"
  record_tty 3> "$SENTRY_TEST_DIR/setup-tty"
  install_dir="\${SENTRY_INSTALL_DIR:-\${0%/*}}"
  mkdir -p "$install_dir"
  cp "$0" "$install_dir/sentry"
  if [[ "\${SENTRY_TEST_KEEP_TEMP_BINARY:-}" != "1" ]]; then
    rm "$0"
  fi
  exit "\${SENTRY_TEST_SETUP_EXIT:-0}"
fi
printf '%s\\n' "$@" >> "$SENTRY_TEST_DIR/post-args"
printf '%s\\n' "$0" >> "$SENTRY_TEST_DIR/post-binary"
exit "\${SENTRY_TEST_POST_EXIT:-0}"
`;

const OPT_OUT_CASES = ["SENTRY_CLI_NO_TELEMETRY", "DO_NOT_TRACK"].flatMap(
  (name) => [
    ...["1", "true", "TRUE", "yes", "on"].map((value) => ({
      name,
      value,
      reports: false,
    })),
    ...["0", "false", "FALSE", "no", "off", ""].map((value) => ({
      name,
      value,
      reports: true,
    })),
  ],
);

const hostAsset = `sentry-${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const served: ServedAsset = {
  name: hostAsset,
  gz: gzipSync(downloadedExecutable),
  raw: downloadedExecutable,
};

describe("install script", () => {
  let testDir: string;
  let binDir: string;
  let installDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), "sentry-install-test-"));
    binDir = join(testDir, "bin");
    installDir = join(testDir, "installed bin");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(testDir, "home"));
    env = {
      PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: join(testDir, "home"),
      SENTRY_INSTALL_DIR: installDir,
      SENTRY_CLI_NO_TELEMETRY: "1",
      SENTRY_TEST_DIR: testDir,
      SENTRY_TEST_INSTALL_SCRIPT: installScript,
      TMPDIR: testDir,
    };
    applyScenario(
      { ...at(INSTALL_SCENARIOS, 0), name: "default" },
      served,
      testDir,
      env,
    );

    writeFileSync(
      join(binDir, "curl"),
      `#!/usr/bin/env bash
set -euo pipefail
url="\${!#}"
out=""
write_out=""
data=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case "\${args[i]}" in
    -o) out="\${args[i + 1]}" ;;
    -w) write_out="\${args[i + 1]}" ;;
    -d) data="\${args[i + 1]}" ;;
  esac
done
# Like curl, exit 23 when the output file cannot be written.
emit() { if [[ -n "$out" ]]; then cat > "$out" || exit 23; else cat; fi; }
# Usage: nth <name>. Counts the requests of one kind.
nth() {
  local file="$SENTRY_TEST_DIR/count-$1" n
  n=$(( $(cat "$file" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$file"
  echo "$n"
}
printf '%s\\n' "$url" >> "$SENTRY_TEST_DIR/curl-urls"
printf '%s\\n' "$*" >> "$SENTRY_TEST_DIR/curl-args"
case "$url" in
  https://release-registry.services.sentry.io/apps/sentry/*)
    version="\${url##*/}"
    if [[ "$version" == "latest" ]]; then version="$SENTRY_TEST_LATEST_VERSION"; fi
    if [[ "$SENTRY_TEST_REGISTRY_STATUS" == "200" ]]; then
      sed "s/__VERSION__/$version/g" "$SENTRY_TEST_REGISTRY_BODY" | emit
    else
      : | emit
    fi
    printf "\${write_out//'%{http_code}'/$SENTRY_TEST_REGISTRY_STATUS}"
    ;;
  https://o1.ingest.us.sentry.io/api/*/envelope/)
    printf '%s\\n' "$data" > "$SENTRY_TEST_DIR/error-report"
    ;;
  https://github.com/*/releases/download/*.zst)
    emit < "$SENTRY_TEST_ZST_FILE"
    ;;
  https://github.com/*/releases/download/*.gz)
    if [[ "\${SENTRY_TEST_GZ_MISSING:-}" == "1" ]]; then exit 22; fi
    if (( $(nth gz) <= \${SENTRY_TEST_GZ_CORRUPT:-0} )); then
      head -c 100 "$SENTRY_TEST_GZ_FILE" | emit
      exit 0
    fi
    emit < "$SENTRY_TEST_GZ_FILE"
    ;;
  https://github.com/*/releases/download/*)
    emit < "$SENTRY_TEST_RAW_FILE"
    ;;
  https://sentry.io/get-cli/)
    # Records how the v3 installer was run.
    printf '%s\\n' 'printf "%s %s\\n" "$SENTRY_CLI_VERSION" "\${INSTALL_DIR:-}" > "$SENTRY_TEST_DIR/v3-install"' | emit
    ;;
  *)
    exit 91
    ;;
esac
`,
    );
    chmodSync(join(binDir, "curl"), 0o755);
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  test.each(INSTALL_SCENARIOS)("$name", (scenario) => {
    applyScenario(scenario, served, testDir, env);
    const result = spawnSync("bash", [installScript, "--no-modify-path"], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });

    const output = result.stdout + result.stderr;
    if (scenario.ok) {
      expect(result.status, output).toBe(0);
      expect(existsSync(join(installDir, "sentry"))).toBe(true);
    } else {
      expect(result.status, output).not.toBe(0);
      expect(output).not.toContain("Unexpected failure at line");
      expect(recorded("setup-args")).toEqual([]);
    }
    for (const expected of scenario.output ?? []) {
      expect(output).toContain(expected);
    }
    expect(recorded("curl-urls")).toEqual(scenario.requests(hostAsset));
    expect(installerTempFiles()).toEqual([]);
  });

  test.each([
    {
      name: "compact",
      format: (json: string) => JSON.stringify(JSON.parse(json)),
    },
    { name: "pretty-printed", format: (json: string) => json },
    {
      name: "large",
      format: (json: string) =>
        JSON.stringify(
          { description: "x".repeat(96 * 1024), ...JSON.parse(json) },
          null,
          2,
        ),
    },
  ])("parses $name registry metadata", ({ format }) => {
    writeFileSync(
      env["SENTRY_TEST_REGISTRY_BODY"] as string,
      format(registryTemplate(served, {})),
    );
    const result = spawnSync("bash", [installScript, "--no-modify-path"], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("curl-urls").at(-1)).toBe(
      toolkitDownload(LATEST_VERSION, `${hostAsset}.gz`),
    );
  });

  describe("zstd downloads", () => {
    // Stands in for the zstd CLI, so the test runs on hosts without it.
    // SENTRY_TEST_ZSTD_FAIL=1 makes every call fail, like a corrupt archive.
    function installFakeZstd(): void {
      writeFileSync(
        join(binDir, "zstd"),
        `#!${process.execPath}
const { readFileSync } = require("node:fs");
const { zstdDecompressSync } = require("node:zlib");
if (process.env.SENTRY_TEST_ZSTD_FAIL === "1") process.exit(1);
const out = zstdDecompressSync(readFileSync(process.argv.at(-1)));
if (!process.argv.includes("-tq")) process.stdout.write(out);
`,
      );
      chmodSync(join(binDir, "zstd"), 0o755);
    }

    function serveZst(): void {
      const zst = zstdCompressSync(downloadedExecutable);
      const zstFile = join(testDir, "served-asset.zst");
      writeFileSync(zstFile, zst);
      env["SENTRY_TEST_ZST_FILE"] = zstFile;
      writeFileSync(
        env["SENTRY_TEST_REGISTRY_BODY"] as string,
        registryTemplate({ ...served, zst }, {}),
      );
    }

    test("prefers the zstd asset when zstd is installed", () => {
      installFakeZstd();
      serveZst();
      const result = spawnSync("bash", [installScript, "--no-modify-path"], {
        env,
        encoding: "utf8",
        timeout: 10_000,
      });

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(recorded("curl-urls").slice(1)).toEqual([
        toolkitDownload(LATEST_VERSION, `${hostAsset}.zst`),
      ]);
      expect(readFileSync(join(installDir, "sentry"), "utf8")).toBe(
        downloadedExecutable,
      );
      expect(installerTempFiles()).toEqual([]);
    });

    test("falls back to the gzip asset when the zstd archive is unusable", () => {
      installFakeZstd();
      serveZst();
      env["SENTRY_TEST_ZSTD_FAIL"] = "1";
      const result = spawnSync("bash", [installScript, "--no-modify-path"], {
        env,
        encoding: "utf8",
        timeout: 10_000,
      });

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(recorded("curl-urls").slice(1)).toEqual([
        toolkitDownload(LATEST_VERSION, `${hostAsset}.zst`),
        toolkitDownload(LATEST_VERSION, `${hostAsset}.zst`),
        toolkitDownload(LATEST_VERSION, `${hostAsset}.gz`),
      ]);
      expect(existsSync(join(installDir, "sentry"))).toBe(true);
      expect(installerTempFiles()).toEqual([]);
    });
  });

  function recorded(name: string): string[] {
    const path = join(testDir, name);
    return existsSync(path)
      ? readFileSync(path, "utf8").trim().split("\n")
      : [];
  }

  /** Installer files left behind in the temp or install directory. */
  function installerTempFiles(): string[] {
    const installed = existsSync(installDir) ? readdirSync(installDir) : [];
    return [...readdirSync(testDir), ...installed].filter(
      (name) =>
        name.startsWith("sentry-install-") || name.endsWith(".download"),
    );
  }

  function configureNightlyDownload(redirect: boolean): void {
    const platform = process.platform === "darwin" ? "darwin" : "linux";
    const architecture = process.arch === "arm64" ? "arm64" : "x64";
    const assetName = `sentry-${platform}-${architecture}.gz`;
    const gzipPath = join(testDir, assetName);
    const manifest = JSON.stringify({
      version: "nightly-test",
      layers: [
        {
          mediaType: "application/vnd.oci.image.layer.v1.tar",
          digest: "sha256:test",
          annotations: { "org.opencontainers.image.title": assetName },
        },
      ],
    });

    writeFileSync(gzipPath, gzipSync(downloadedExecutable));
    env["SENTRY_TEST_GZIP"] = gzipPath;
    env["SENTRY_TEST_NIGHTLY_REDIRECT"] = redirect ? "1" : "0";
    writeFileSync(
      join(binDir, "curl"),
      `#!/usr/bin/env bash
set -euo pipefail
url="\${!#}"
printf '%s\\n' "$url" >> "$SENTRY_TEST_DIR/curl-urls"
case "$url" in
  *"/token?"*)
    if [[ "\${SENTRY_TEST_NIGHTLY_TOKEN_FAIL:-0}" != "0" ]]; then
      exit 22
    fi
    printf '{"token":"test-token"}'
    ;;
  *"/manifests/nightly")
    if [[ "\${SENTRY_TEST_NIGHTLY_MANIFEST_FAIL:-0}" != "0" ]]; then
      exit 22
    fi
    cat <<'JSON'
${manifest}
JSON
    ;;
  "https://objects.example/nightly.gz")
    output=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        Authorization:*) exit 90 ;;
        -o) output="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    cp "$SENTRY_TEST_GZIP" "$output" 2>/dev/null || exit 23
    ;;
  *"/blobs/"*)
    headers=""
    output=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -D) headers="$2"; shift 2 ;;
        -o) output="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    # The installer reads the headers from stdout.
    if [[ "$headers" != "-" ]]; then exit 92; fi
    if [[ "$SENTRY_TEST_NIGHTLY_REDIRECT" == "1" ]]; then
      : 2>/dev/null > "$output" || exit 23
      printf 'HTTP/1.1 307 Temporary Redirect\\r\\nLocation: https://objects.example/nightly.gz\\r\\n\\r\\n'
      printf '307'
    else
      cp "$SENTRY_TEST_GZIP" "$output" 2>/dev/null || exit 23
      printf 'HTTP/1.1 200 OK\\r\\n\\r\\n'
      printf '200'
    fi
    ;;
  *)
    exit 91
    ;;
esac
`,
    );
    chmodSync(join(binDir, "curl"), 0o755);
    writeFileSync(
      join(binDir, "gunzip"),
      `#!/usr/bin/env bash
set -euo pipefail
if [[ $# -gt 0 && "$1" != "-c" && "$1" != "-t" ]]; then
  exit 64
fi
exec /usr/bin/gunzip "$@"
`,
    );
    chmodSync(join(binDir, "gunzip"), 0o755);
  }

  /** Run curl-style piped installation in a real controlling terminal. */
  function runInTerminal(
    options: { redirect?: string; detached?: boolean } = {},
  ) {
    const launcher = join(testDir, "piped-install.cjs");
    const command =
      'cat "$SENTRY_TEST_INSTALL_SCRIPT" | bash -s -- --version 0.31.0' +
      (options.redirect ?? "");
    writeFileSync(
      launcher,
      `const { spawnSync } = require("node:child_process");
const result = spawnSync("bash", ["-c", ${JSON.stringify(command)}], {
  stdio: "inherit", detached: ${options.detached ?? false}
});
process.exitCode = result.status ?? 1;
`,
    );
    // script(1) has different argument syntax on BSD and util-linux. A
    // detached shell retains its PTY output but cannot open /dev/tty.
    const args =
      process.platform === "darwin"
        ? ["-q", "/dev/null", process.execPath, launcher]
        : [
            "-q",
            "-e",
            "-c",
            '"$SENTRY_TEST_NODE" "$SENTRY_TEST_LAUNCHER"',
            "/dev/null",
          ];
    return spawnSync("script", args, {
      env: {
        ...env,
        SENTRY_TEST_NODE: process.execPath,
        SENTRY_TEST_LAUNCHER: launcher,
      },
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 10_000,
    });
  }

  test("passes setup environment and flags through without a terminal", () => {
    const handoffCode = `sntryh_${"a".repeat(43)}`;
    env["SENTRY_HANDOFF"] = handoffCode;

    const result = spawnSync(
      "bash",
      [
        installScript,
        "--version",
        "0.31.0",
        "--no-modify-path",
        "--no-completions",
        "--no-agent-skills",
      ],
      { env, encoding: "utf8", timeout: 10_000 },
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("setup-args")).toEqual([
      "cli",
      "setup",
      "--install",
      "--method",
      "curl",
      "--channel",
      "stable",
      "--no-modify-path",
      "--no-completions",
      "--no-agent-skills",
    ]);
    expect(recorded("setup-handoff")).toEqual([handoffCode]);
    expect(recorded("setup-tty").slice(0, 3)).toEqual([
      "0:false",
      "1:false",
      "2:false",
    ]);
    expect(recorded("post-args")).toEqual([]);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
    expect(installerTempFiles()).toEqual([]);
    expect(recorded("curl-urls").at(-1)).toBe(
      toolkitDownload("0.31.0", `${hostAsset}.gz`),
    );
  });

  test.each([
    { response: "direct HTTP 200 response", redirect: false },
    { response: "HTTP redirect", redirect: true },
  ])("installs nightly from a $response", ({ redirect }) => {
    configureNightlyDownload(redirect);
    const result = spawnSync(
      "bash",
      [installScript, "--version", "nightly", "--no-modify-path"],
      { env, encoding: "utf8", timeout: 10_000 },
    );

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("setup-args")).toEqual([
      "cli",
      "setup",
      "--install",
      "--method",
      "curl",
      "--channel",
      "nightly",
      "--no-modify-path",
    ]);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
    expect(installerTempFiles()).toEqual([]);
    expect(recorded("curl-urls").slice(0, 3)).toEqual([
      "https://ghcr.io/token?scope=repository:getsentry/toolkit:pull",
      "https://ghcr.io/v2/getsentry/toolkit/manifests/nightly",
      "https://ghcr.io/v2/getsentry/toolkit/blobs/sha256:test",
    ]);
  });

  test.each([
    { response: "direct HTTP 200 response", redirect: false },
    { response: "HTTP redirect", redirect: true },
  ])(
    "downloads nightly from a $response into the install directory",
    ({ redirect }) => {
      configureNightlyDownload(redirect);
      env["TMPDIR"] = join(testDir, "deleted");
      const result = spawnSync(
        "bash",
        [installScript, "--version", "nightly", "--no-modify-path"],
        { env, encoding: "utf8", timeout: 10_000 },
      );

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(recorded("setup-binary")).toEqual([
        join(installDir, "sentry.download"),
      ]);
      expect(readdirSync(installDir)).toEqual(["sentry", "sentry-cli"]);
    },
  );

  test.each([
    { failure: "token", flag: "SENTRY_TEST_NIGHTLY_TOKEN_FAIL" },
    { failure: "manifest", flag: "SENTRY_TEST_NIGHTLY_MANIFEST_FAIL" },
  ])(
    "does not fall back to legacy GHCR when Toolkit $failure fails",
    ({ flag }) => {
      configureNightlyDownload(false);
      env[flag] = "1";
      const result = spawnSync(
        "bash",
        [installScript, "--version", "nightly"],
        {
          env,
          encoding: "utf8",
          timeout: 10_000,
        },
      );

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        flag === "SENTRY_TEST_NIGHTLY_TOKEN_FAIL"
          ? "Failed to get GHCR token"
          : "Failed to fetch nightly manifest from GHCR",
      );
      expect(result.stderr).not.toContain("Unexpected failure at line");
      expect(recorded("curl-urls")).toEqual(
        flag === "SENTRY_TEST_NIGHTLY_TOKEN_FAIL"
          ? ["https://ghcr.io/token?scope=repository:getsentry/toolkit:pull"]
          : [
              "https://ghcr.io/token?scope=repository:getsentry/toolkit:pull",
              "https://ghcr.io/v2/getsentry/toolkit/manifests/nightly",
            ],
      );
      expect(recorded("setup-args")).toEqual([]);
      expect(existsSync(join(installDir, "sentry"))).toBe(false);
    },
  );

  /**
   * Make `uname` report this platform. On musl, `ldd` reports musl when asked
   * for its version, and the libraries in SENTRY_TEST_MISSING_LIBS as missing
   * when asked about a binary, as the musl loader does; `apk` does nothing.
   */
  function fakePlatform(system: string, machine: string, libc?: "musl") {
    writeFileSync(
      join(binDir, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo ${system} ;; -m) echo ${machine} ;; esac\n`,
      { mode: 0o700 },
    );
    if (libc === "musl") {
      writeFileSync(
        join(binDir, "ldd"),
        `#!/bin/sh
if [ "$1" = --version ]; then
  # Like the real musl ldd: version on stderr, non-zero exit.
  printf 'musl libc (x86_64)\\n' >&2
  exit 1
fi
[ -n "\${SENTRY_TEST_MISSING_LIBS:-}" ] || exit 0
for lib in $SENTRY_TEST_MISSING_LIBS; do
  printf 'Error loading shared library %s: No such file or directory (needed by %s)\\n' "$lib" "$1" >&2
done
printf 'Error relocating %s: _Znwm: symbol not found\\n' "$1" >&2
exit 127
`,
        { mode: 0o700 },
      );
      writeFileSync(join(binDir, "apk"), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
    }
  }

  /** Serve `name` as this platform's release file. */
  function serve(name: string) {
    applyScenario(
      { ...at(INSTALL_SCENARIOS, 0), name },
      { ...served, name },
      testDir,
      env,
    );
  }

  const MUSL_MACHINES = [
    ["x86_64", "sentry-linux-x64-musl"],
    ["aarch64", "sentry-linux-arm64-musl"],
  ] as const;

  // Which libraries a musl build links depends on the release and the
  // architecture, so the installer names only the ones ldd reports missing.
  test.each(MUSL_MACHINES)(
    "names the apk packages for the libraries the musl binary is missing on %s",
    (machine, asset) => {
      fakePlatform("Linux", machine, "musl");
      serve(asset);
      env["SENTRY_TEST_MISSING_LIBS"] = "libstdc++.so.6 libgcc_s.so.1";

      const result = install();

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        "sentry needs libstdc++.so.6 libgcc_s.so.1, which this system does not have. Run: apk add libstdc++ libgcc, then run the installer again.",
      );
      expect(result.stderr).toContain("npm install -g sentry");
      expect(recorded("setup-args")).toEqual([]);
      expect(installerTempFiles()).toEqual([]);
    },
  );

  test.each(MUSL_MACHINES)(
    "installs the musl build on musl %s",
    (machine, asset) => {
      fakePlatform("Linux", machine, "musl");
      serve(asset);

      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(recorded("curl-urls").at(-1)).toBe(
        toolkitDownload(LATEST_VERSION, `${asset}.gz`),
      );
    },
  );

  // glibc < 2.28 can't run the v4 binary, so install v3 before any v4
  // download, unless v4 was asked for. --retry-connrefused also needs curl
  // 7.52 or later.
  describe("on glibc older than 2.28", () => {
    beforeEach(() => {
      fakePlatform("Linux", "x86_64");
      writeFileSync(join(binDir, "getconf"), "#!/bin/sh\necho 'glibc 2.17'\n", {
        mode: 0o700,
      });
    });

    test("installs v3 with get-cli into the install directory", () => {
      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(result.stderr).toContain(
        "Sentry CLI v4 needs glibc 2.28 or later, and this system has glibc 2.17. Installing the last v3 release",
      );
      expect(recorded("curl-urls")).toEqual(["https://sentry.io/get-cli/"]);
      expect(recorded("v3-install")).toEqual([`3 ${installDir}`]);
      expect(recorded("setup-args")).toEqual([]);
    });

    test("does not write the sentry-cli that runs sentry", () => {
      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(existsSync(join(installDir, "sentry-cli"))).toBe(false);
    });

    test("points a v4 version to v3 instead of installing it", () => {
      env["SENTRY_VERSION"] = LATEST_VERSION;

      const result = install();

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        "curl -sL https://sentry.io/get-cli/ | SENTRY_CLI_VERSION=3 sh",
      );
      expect(recorded("curl-urls")).toEqual([]);
    });
  });

  // The macOS builds are known to run on macOS 12 and later, so the installer
  // stops before any download on older versions.
  describe("on macOS", () => {
    function fakeMacOS(version: string) {
      fakePlatform("Darwin", "x86_64");
      writeFileSync(join(binDir, "sw_vers"), `#!/bin/sh\necho '${version}'\n`, {
        mode: 0o700,
      });
    }

    test.each(["10.15.7", "11.7.11"])(
      "points macOS %s to the npm package",
      (version) => {
        fakeMacOS(version);

        const result = install();

        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(
          `Sentry CLI v4 needs macOS 12 or later, and this Mac runs macOS ${version}. Install Node.js 22 and run: npm install -g sentry`,
        );
        expect(recorded("curl-urls")).toEqual([]);
        expect(recorded("setup-args")).toEqual([]);
      },
    );

    test.each(["12.0.1", "13.4.1"])("installs on macOS %s", (version) => {
      fakeMacOS(version);
      serve("sentry-darwin-x64");

      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(recorded("curl-urls").at(-1)).toBe(
        toolkitDownload(LATEST_VERSION, "sentry-darwin-x64.gz"),
      );
    });
  });

  test("reports the registry status and curl exit code", () => {
    applyScenario(
      { ...at(INSTALL_SCENARIOS, 0), registry: { status: 503 } },
      served,
      testDir,
      env,
    );
    delete env["SENTRY_CLI_NO_TELEMETRY"];

    const result = install();

    expect(result.status).not.toBe(0);
    const [, , event] = recorded("error-report");
    const report = JSON.parse(event ?? "{}");
    expect(report.tags.step).toBe("resolve-version");
    expect(report.tags["registry.status"]).toBe("503");
    expect(report.tags["registry.curl_exit"]).toBe("0");
  });

  test.each(OPT_OUT_CASES)(
    "$name=$value sends the error report: $reports",
    ({ name, value, reports }) => {
      applyScenario(
        { ...at(INSTALL_SCENARIOS, 0), registry: { status: 503 } },
        served,
        testDir,
        env,
      );
      delete env["SENTRY_CLI_NO_TELEMETRY"];
      env[name] = value;

      const result = install();

      expect(result.status).not.toBe(0);
      expect(existsSync(join(testDir, "error-report"))).toBe(reports);
    },
  );

  const shIsBash =
    spawnSync("sh", ["-c", 'echo "${BASH_VERSION:-}"'], {
      encoding: "utf8",
    }).stdout.trim() !== "";

  const runWithSh = () =>
    spawnSync("/bin/sh", [installScript, "--no-modify-path"], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });

  test.skipIf(shIsBash)("installs when run with sh", () => {
    const result = runWithSh();

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
    expect(recorded("setup-args")).toEqual([
      "cli",
      "setup",
      "--install",
      "--method",
      "curl",
      "--channel",
      "stable",
      "--no-modify-path",
    ]);
  });

  // The ERR trap exists only in bash, so sh reports from the EXIT trap.
  test.skipIf(shIsBash)(
    "reports an unexpected failure when run with sh",
    async () => {
      writeFileSync(join(binDir, "chmod"), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      delete env["SENTRY_CLI_NO_TELEMETRY"];
      const result = runWithSh();

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Unexpected failure (exit 1)");
      // dash runs the last command of the report subshell in place of the
      // subshell, so the report can still be in flight when sh exits.
      await vi.waitFor(() =>
        expect(existsSync(join(testDir, "error-report"))).toBe(true),
      );
      const [, , event] = recorded("error-report");
      const report = JSON.parse(event ?? "{}");
      expect(report.tags.step).toBe("exit");
      expect(report.contexts.runtime.name).toBe("sh");
      expect(installerTempFiles()).toEqual([]);
    },
  );

  test("installs the arm64 build on Windows ARM64", () => {
    fakePlatform("MINGW64_NT-10.0-26100", "aarch64");
    serve("sentry-windows-arm64.exe");

    const result = install();

    expect(result.status, result.output).toBe(0);
    expect(recorded("curl-urls").at(-1)).toBe(
      toolkitDownload(LATEST_VERSION, "sentry-windows-arm64.exe.gz"),
    );
  });

  function install() {
    const result = spawnSync("bash", [installScript, "--no-modify-path"], {
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    return { ...result, output: `${result.stdout}${result.stderr}` };
  }

  // CLI-BJ: transient network errors used to end the install.
  test("retries transient registry errors with the real curl", async () => {
    const realCurl = spawnSync("sh", ["-c", "command -v curl"], {
      encoding: "utf8",
    }).stdout.trim();
    let registryRequests = 0;
    const server = createServer((request, response) => {
      const path = request.url ?? "";
      if (path.startsWith("/release-registry.services.sentry.io/")) {
        registryRequests++;
        if (registryRequests <= 2) {
          response.writeHead(503).end();
          return;
        }
        response.end(
          registryTemplate(served, {}).replaceAll(
            "__VERSION__",
            LATEST_VERSION,
          ),
        );
      } else if (path.endsWith(`/${hostAsset}.gz`)) {
        response.end(served.gz);
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    // Send every https:// URL to the local server.
    writeFileSync(
      join(binDir, "curl"),
      `#!/usr/bin/env bash
args=()
for arg in "$@"; do
  case "$arg" in https://*) arg="http://127.0.0.1:${port}/\${arg#https://}" ;; esac
  args+=("$arg")
done
exec ${realCurl} "\${args[@]}"
`,
      { mode: 0o755 },
    );
    try {
      const child = spawn("bash", [installScript, "--no-modify-path"], { env });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      const status = await new Promise((resolve) => child.on("close", resolve));
      expect(status, output).toBe(0);
    } finally {
      server.close();
    }
    expect(registryRequests).toBe(3);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
  }, 30_000);

  test("downloads a corrupt archive again", () => {
    env["SENTRY_TEST_GZ_CORRUPT"] = "1";
    const result = install();

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("Downloading it again");
    expect(
      recorded("curl-urls").filter((url) => url.endsWith(".gz")),
    ).toHaveLength(2);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
  });

  test("downloads into the install directory as setup's own temp file", () => {
    const result = install();

    expect(result.status, result.output).toBe(0);
    // Setup renames sentry.download into place instead of copying it.
    expect(recorded("setup-binary")).toEqual([
      join(installDir, "sentry.download"),
    ]);
    expect(readdirSync(installDir)).toEqual(["sentry", "sentry-cli"]);
  });

  test("does not need the temp directory", () => {
    env["TMPDIR"] = join(testDir, "deleted");
    const result = install();

    expect(result.status, result.output).toBe(0);
    expect(readdirSync(installDir)).toEqual(["sentry", "sentry-cli"]);
  });

  describe("sentry-cli", () => {
    const shim = () => join(installDir, "sentry-cli");

    /** Run the installed `sentry-cli`, and the arguments it ran `sentry` with. */
    function runShim(args: string[]) {
      rmSync(join(testDir, "post-args"), { force: true });
      rmSync(join(testDir, "post-binary"), { force: true });
      const run = spawnSync(shim(), args, { encoding: "utf8", env });
      return {
        status: run.status,
        args: recorded("post-args"),
        binary: recorded("post-binary"),
      };
    }

    test("runs the sentry next to it as sentry-cli", () => {
      const result = install();
      expect(result.status, result.output).toBe(0);

      expect(
        runShim(["debug-files", "upload", "--include-sources", "my dSYMs"]),
      ).toEqual({
        status: 0,
        args: [
          SENTRY_CLI_SHIM_ARG,
          "debug-files",
          "upload",
          "--include-sources",
          "my dSYMs",
        ],
        binary: [join(installDir, "sentry")],
      });
    });

    test("exits with the exit code of sentry", () => {
      install();
      env["SENTRY_TEST_POST_EXIT"] = "3";

      expect(runShim(["--version"]).status).toBe(3);
    });

    test("replaces its own sentry-cli on a later install", () => {
      install();
      writeFileSync(
        shim(),
        readFileSync(shim(), "utf8").replace(
          SENTRY_CLI_SHIM_ARG,
          "an-older-argument",
        ),
      );

      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(runShim([]).args).toEqual([SENTRY_CLI_SHIM_ARG]);
    });

    test("keeps a sentry-cli in the install directory that it did not write", () => {
      mkdirSync(installDir);
      writeFileSync(shim(), "#!/bin/sh\necho sentry-cli 3.8.2\n");

      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(readFileSync(shim(), "utf8")).toBe(
        "#!/bin/sh\necho sentry-cli 3.8.2\n",
      );
    });

    test("does not shadow a sentry-cli elsewhere on PATH", () => {
      writeFileSync(join(binDir, "sentry-cli"), "#!/bin/sh\n", {
        mode: 0o755,
      });

      const result = install();

      expect(result.status, result.output).toBe(0);
      expect(readdirSync(installDir)).toEqual(["sentry"]);
    });
  });

  test("downloads into a home bin directory listed in PATH with a trailing slash", () => {
    const homeBin = join(testDir, "home", "bin");
    mkdirSync(homeBin);
    delete env["SENTRY_INSTALL_DIR"];
    env["PATH"] = `${env["PATH"]}:${homeBin}/`;
    env["TMPDIR"] = join(testDir, "deleted");
    const result = install();

    expect(result.status, result.output).toBe(0);
    // Setup's determineInstallDir picks the same directory, so it can rename
    // the download instead of copying it.
    expect(recorded("setup-binary")).toEqual([
      join(homeBin, "sentry.download"),
    ]);
  });

  test("names a full install directory", () => {
    writeFileSync(
      join(binDir, "gunzip"),
      `#!/usr/bin/env bash
if [[ "$1" == "-c" ]]; then
  echo 'gzip: stdout: No space left on device' >&2
  exit 1
fi
exec /usr/bin/gunzip "$@"
`,
      { mode: 0o755 },
    );
    const result = install();

    expect(result.status).not.toBe(0);
    expect(result.output).toContain(
      "There is not enough room to download sentry",
    );
    expect(result.output).not.toContain("Unexpected failure");
    expect(recorded("setup-args")).toEqual([]);
    expect(installerTempFiles()).toEqual([]);
    expect(readdirSync(installDir)).toEqual([]);
  });

  // CLI-BJ: the trap reported only a line number, which bash 3.2 sets to the
  // closing `fi` of the enclosing block.
  test("reports the failing command of an unexpected failure without local paths", () => {
    writeFileSync(
      join(binDir, "chmod"),
      "#!/bin/sh\necho 'chmod: Operation not permitted' >&2\nexit 1\n",
      { mode: 0o755 },
    );
    delete env["SENTRY_CLI_NO_TELEMETRY"];
    const result = install();

    const failure = '(exit 1): chmod +x "$binary"';
    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(
      /Unexpected failure at line \d+ in main\(\) \(exit 1\)/,
    );
    expect(result.output).toContain(failure);
    // spawnSync returns only after the backgrounded report_error subshell
    // exits, because it keeps the installer's stdout and stderr open.
    const [, , event] = recorded("error-report");
    const report = JSON.parse(event ?? "{}");
    expect(report.message.formatted).toContain(failure);
    expect(report.tags.step).toBe("trap");
    expect(event).not.toContain(testDir);
    expect(recorded("setup-args")).toEqual([]);
  });

  test("connects setup to the controlling terminal and cleans up after setup", () => {
    env["SENTRY_TEST_KEEP_TEMP_BINARY"] = "1";
    const result = runInTerminal();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("setup-tty")).toEqual([
      "0:true",
      "1:true",
      "2:true",
      "controlling:true",
    ]);
    expect(recorded("post-args")).toEqual([]);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
    expect(installerTempFiles()).toEqual([]);
  });

  test.each([
    {
      name: "stdout is redirected",
      redirect: " >/dev/null",
      expected: ["0:false", "1:false", "2:true", "controlling:true"],
    },
    {
      name: "stderr is redirected",
      redirect: " 2>/dev/null",
      expected: ["0:false", "1:true", "2:false", "controlling:true"],
    },
    {
      name: "terminal output has no controlling terminal",
      detached: true,
      expected: ["0:false", "1:true", "2:true", "controlling:false"],
    },
  ])("skips login when $name", ({ redirect, detached, expected }) => {
    const result = runInTerminal({
      ...(redirect !== undefined && { redirect }),
      ...(detached !== undefined && { detached }),
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("setup-tty")).toEqual(expected);
    expect(recorded("post-args")).toEqual([]);
  });

  // CI jobs often run in a PTY, where setup must not start a device login.
  test.each(CI_ENV_VARS)(
    "keeps the terminal from setup when %s is set",
    (name) => {
      env[name] = "true";
      const result = runInTerminal();
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(recorded("setup-tty")).toEqual([
        "0:false",
        "1:true",
        "2:true",
        "controlling:true",
      ]);
    },
  );

  test("connects setup to the terminal when CI is false", () => {
    env["CI"] = "false";
    const result = runInTerminal();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("setup-tty")).toEqual([
      "0:true",
      "1:true",
      "2:true",
      "controlling:true",
    ]);
  });

  test("runs init after setup, which keeps the terminal, when SENTRY_INIT is set", () => {
    env["SENTRY_INIT"] = "1";
    env["SENTRY_TEST_POST_EXIT"] = "7";
    const result = runInTerminal();
    expect(result.status, result.stdout + result.stderr).toBe(7);
    expect(recorded("setup-tty")).toEqual([
      "0:true",
      "1:true",
      "2:true",
      "controlling:true",
    ]);
    expect(recorded("post-args")).toEqual(["init"]);
    expect(installerTempFiles()).toEqual([]);
  });

  test("runs init without a terminal when SENTRY_INIT is set", () => {
    env["SENTRY_INIT"] = "1";
    const result = spawnSync("bash", [installScript, "--version", "0.31.0"], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("post-args")).toEqual(["init"]);
    expect(installerTempFiles()).toEqual([]);
  });

  test("initializes the downloaded binary even after setup deletes it", () => {
    // A stale install that is not where setup puts the new binary must not be
    // the one that runs init.
    const staleDir = join(env["HOME"]!, ".local", "bin");
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, "sentry"), downloadedExecutable);
    chmodSync(join(staleDir, "sentry"), 0o755);
    env["PATH"] = `${staleDir}:${env["PATH"]}`;
    env["SENTRY_INIT"] = "1";

    const result = runInTerminal();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(recorded("setup-args")).toContain("setup");
    expect(recorded("post-args")).toEqual(["init"]);
    const [initBinary] = recorded("post-binary");
    expect(
      initBinary?.startsWith(join(installDir, "sentry-install-init-")),
    ).toBe(true);
    expect(installerTempFiles()).toEqual([]);
  });

  test.each([1, 130])(
    "preserves setup failure or interruption exit %i",
    (exitCode) => {
      env["SENTRY_TEST_SETUP_EXIT"] = String(exitCode);
      const result = runInTerminal();
      expect(result.status, result.stdout + result.stderr).toBe(exitCode);
      expect(recorded("post-args")).toEqual([]);
      expect(existsSync(join(installDir, "sentry"))).toBe(true);
    },
  );

  test.each([1, 130])("preserves non-interactive setup exit %i", (exitCode) => {
    env["SENTRY_TEST_SETUP_EXIT"] = String(exitCode);
    const result = spawnSync("bash", [installScript, "--version", "0.31.0"], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.status, result.stdout + result.stderr).toBe(exitCode);
    expect(recorded("post-args")).toEqual([]);
    expect(existsSync(join(installDir, "sentry"))).toBe(true);
  });
});
