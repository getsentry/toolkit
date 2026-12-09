import assert from "node:assert/strict";
import test from "node:test";
import { smokeTestImage } from "./cli-docker-smoke-test.mjs";

const IMAGE = "ghcr.io/getsentry/toolkit/sentry-cli:abc123";
const HEAD = "abc123";
const PLATFORMS = ["linux/amd64", "linux/arm64"];

/**
 * A fake `docker` that records its calls and answers like a working image.
 * `scripts` overrides what a script run with `sh -c` prints, keyed by the
 * script, with `--entrypoint ""` appended to the key when it is cleared.
 */
function fakeDocker({
  version = "4.0.0",
  mountedHead = HEAD,
  scripts = {},
} = {}) {
  const calls = [];
  const docker = (args) => {
    calls.push(args);
    const sh = args.indexOf("sh");
    if (sh !== -1) {
      const script = args[sh + 2];
      const key = args.includes("--entrypoint")
        ? `${script} --entrypoint ""`
        : script;
      if (key in scripts) {
        return scripts[key];
      }
      return script.includes("propose-version") ? `${HEAD}\n` : `${version}\n`;
    }
    return args.includes("--version")
      ? `${version}\n`
      : JSON.stringify({ version: mountedHead, source: "git" });
  };
  return { calls, docker };
}

function smokeTest(docker) {
  return smokeTestImage({
    image: IMAGE,
    platforms: PLATFORMS,
    checkout: "/repo",
    head: HEAD,
    docker,
  });
}

const V3_SCRIPT = "sentry-cli releases propose-version --auth-token smoke-test";

test("runs the CLI and reads the mounted checkout on every platform", () => {
  const { calls, docker } = fakeDocker();

  const versions = smokeTest(docker);

  assert.deepEqual([...versions.keys()], PLATFORMS);
  assert.deepEqual(
    calls,
    PLATFORMS.flatMap((platform) => {
      const run = ["run", "--rm", "--platform", platform];
      const mount = ["--volume", "/repo:/work"];
      const shell = (entrypoint) => [
        [...run, ...entrypoint, IMAGE, "sh", "-c", "sentry --version"],
        [...run, ...entrypoint, IMAGE, "sh", "-c", "sentry-cli --version"],
        [...run, ...entrypoint, ...mount, IMAGE, "sh", "-c", V3_SCRIPT],
      ];
      return [
        [...run, IMAGE, "--version"],
        ...shell([]),
        ...shell(["--entrypoint", ""]),
        [
          ...run,
          "--env",
          "SENTRY_AUTH_TOKEN=smoke-test",
          ...mount,
          IMAGE,
          "release",
          "propose-version",
          "--json",
        ],
      ];
    }),
  );
});

test("fails when propose-version in /work reads another commit", () => {
  const { docker } = fakeDocker({ mountedHead: "def456" });

  assert.throws(
    () =>
      smokeTestImage({
        image: IMAGE,
        platforms: PLATFORMS,
        checkout: "/repo",
        head: HEAD,
        docker,
      }),
    /linux\/amd64: propose-version in \/work read def456, expected abc123/,
  );
});

test("fails when the CLI prints no version", () => {
  const { docker } = fakeDocker({ version: "" });

  assert.throws(
    () =>
      smokeTestImage({
        image: IMAGE,
        platforms: PLATFORMS,
        checkout: "/repo",
        head: HEAD,
        docker,
      }),
    /linux\/amd64: sentry --version printed nothing/,
  );
});

test("fails when a script run with sh can't run the CLI", () => {
  const { docker } = fakeDocker({ scripts: { "sentry --version": "" } });

  assert.throws(
    () =>
      smokeTestImage({
        image: IMAGE,
        platforms: PLATFORMS,
        checkout: "/repo",
        head: HEAD,
        docker,
      }),
    /linux\/amd64: sh -c "sentry --version" printed "", expected 4\.0\.0/,
  );
});

test("fails when a script can't run the CLI with the entrypoint cleared", () => {
  const { docker } = fakeDocker({
    scripts: { 'sentry --version --entrypoint ""': "" },
  });

  assert.throws(
    () =>
      smokeTestImage({
        image: IMAGE,
        platforms: PLATFORMS,
        checkout: "/repo",
        head: HEAD,
        docker,
      }),
    /linux\/amd64: sh -c "sentry --version" with --entrypoint "" printed "", expected 4\.0\.0/,
  );
});

test("fails when a script can't run sentry-cli", () => {
  const { docker } = fakeDocker({
    scripts: { "sentry-cli --version": "" },
  });

  assert.throws(
    () => smokeTest(docker),
    /linux\/amd64: sh -c "sentry-cli --version" printed "", expected 4\.0\.0/,
  );
});

test("fails when sentry-cli doesn't run v3 syntax with the entrypoint cleared", () => {
  const { docker } = fakeDocker({
    scripts: { [`${V3_SCRIPT} --entrypoint ""`]: "" },
  });

  assert.throws(
    () => smokeTest(docker),
    new RegExp(
      `linux/amd64: sh -c "${V3_SCRIPT}" with --entrypoint "" printed "", expected abc123`,
    ),
  );
});
