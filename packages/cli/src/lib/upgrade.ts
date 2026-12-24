/**
 * Upgrade Module
 *
 * Detects how the CLI was installed and provides self-upgrade functionality.
 * Binary management helpers (download URLs, locking, replacement) live in
 * binary.ts and are shared with the setup --install flow.
 */

import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { Duplex } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { createZstdDecompress } from "node:zlib";
import { prerelease as semverPrerelease, valid as semverValid } from "semver";
import { sentry } from "./app-identity.js";
import {
  acquireLock,
  cleanupOldBinary,
  compareVersions,
  determineInstallDir,
  fetchUpgradeRelease,
  fetchWithUpgradeError,
  getBinaryDownloadUrl,
  getBinaryFilename,
  getBinaryPaths,
  getGitHubHeaders,
  getGitHubLatestReleaseUrl,
  getGitHubReleaseByTagUrl,
  getNpmPackageName,
  getPlatformBinaryName,
  type InstallationMethod,
  isHomebrewInstall,
  isNightlyVersion,
  KNOWN_CURL_DIRS,
  parseUpgradeJson,
  releaseLock,
  UPGRADE_SOURCE,
  UpgradeReleaseNotFoundError,
  type UpgradeSource,
} from "./binary.js";
import {
  CLI_VERSION,
  getUserAgent,
  NODE_MODULES_DIRNAME,
} from "./constants.js";
import { getInstallInfo, setInstallInfo } from "./db/install-info.js";
import type { ReleaseChannel } from "./db/release-channel.js";
import { attemptDeltaUpgrade, type DeltaResult } from "./delta-upgrade.js";
import { stringifyUnknown, UpgradeError } from "./errors.js";
import { formatBytes } from "./formatters/numbers.js";
import {
  downloadNightlyBlob,
  fetchManifest,
  fetchNightlyManifest,
  findLayerByFilename,
  GhcrManifestHttpError,
  getAnonymousToken,
  getNightlyVersion,
  type OciManifest,
} from "./ghcr.js";
import { logger } from "./logger.js";
import { clearPatchCache } from "./patch-cache.js";
import { makeByteProgress, type SetMessage } from "./progress.js";
import { RELEASE_REGISTRY_URL } from "./registry-platforms.js";
import { rethrow } from "./rethrow.js";
import { spawnUserCommand } from "./windows-spawn.js";

/** Scoped logger for upgrade operations */
const log = logger.withTag("upgrade");

// Re-export for backward compatibility — consumers that import
// InstallationMethod from upgrade.ts continue to work.
export type { InstallationMethod } from "./binary.js";
// backward-compat re-export, not a barrel
export { parseInstallationMethod } from "./binary.js";

/** Package managers that can be used for global installs */
type PackageManager = "npm" | "pnpm" | "bun" | "yarn";

/**
 * How the current upgrade reached the offline code path.
 *
 * - `false` — online upgrade (network available)
 * - `"explicit"` — user passed `--offline` flag
 * - `"network-fallback"` — network failed, auto-fell back to cache
 */
export type OfflineMode = false | "explicit" | "network-fallback";

// Constants

/** The git tag used for the rolling nightly GitHub release (stable fallback only). */
export const NIGHTLY_TAG = "nightly";

/** npm registry URL of the package the CLI runs from. */
function getNpmRegistryUrl(): string {
  return `https://registry.npmjs.org/${getNpmPackageName()}`;
}

/**
 * The CLI's app in Sentry's release registry, which Craft updates on every
 * stable release. The install script reads it too. Asking it first keeps
 * anonymous version lookups off the GitHub REST API's per-IP rate limit.
 */
const REGISTRY_APP_URL = `${RELEASE_REGISTRY_URL}/apps/sentry`;

/** How long to wait for the release registry before trying GitHub. */
const RELEASE_REGISTRY_TIMEOUT_MS = 10_000;

/** Regex to strip 'v' prefix from version strings */
export const VERSION_PREFIX_REGEX = /^v/;

/** GitHub pagination link for the next page. */
const NEXT_PAGE_LINK_REGEX = /<([^>]+)>;\s*rel="next"/;

/** Canonical GitHub REST repository release-list path. */
const CANONICAL_RELEASES_PATH_REGEX = /^\/repositories\/\d+\/releases$/;

/** Positive GitHub pagination page number. */
const PAGE_NUMBER_REGEX = /^[1-9]\d*$/;

/** A resolved standalone-binary version and the source that must serve it. */
export type ResolvedUpgradeVersion = {
  /** Version without the release tag prefix. */
  readonly version: string;
  /** Source that serves every later lookup and download in this operation. */
  readonly source: UpgradeSource;
};

function extractReleaseVersions(
  data: unknown,
  source: UpgradeSource,
): string[] {
  if (!Array.isArray(data)) {
    throw new UpgradeError(
      "network_error",
      "GitHub returned invalid release metadata",
    );
  }
  return data
    .filter(
      (release): release is Record<string, unknown> =>
        typeof release === "object" && release !== null,
    )
    .filter((release) => !(release["draft"] || release["prerelease"]))
    .map((release) => release["tag_name"])
    .filter(
      (tag): tag is string =>
        typeof tag === "string" && tag.startsWith(source.tagPrefix),
    )
    .map((tag) => tag.slice(source.tagPrefix.length))
    .filter((tag) => semverValid(tag) === tag && semverPrerelease(tag) === null)
    .sort((a, b) => compareVersions(b, a));
}

function getNextGitHubReleasePage(
  response: Response,
  source: UpgradeSource,
): string | undefined {
  const link = response.headers.get("link");
  const match = link?.match(NEXT_PAGE_LINK_REGEX);
  if (!match?.[1]) {
    return;
  }
  if (!URL.canParse(match[1])) {
    throw new UpgradeError(
      "network_error",
      "GitHub returned an invalid release pagination URL",
    );
  }
  const url = new URL(match[1]);
  const isSelectedSourcePath =
    url.pathname === `/repos/${source.githubRepo}/releases`;
  const isCanonicalRepositoryPath = CANONICAL_RELEASES_PATH_REGEX.test(
    url.pathname,
  );
  const page = url.searchParams.get("page");
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.github.com" ||
    !(isSelectedSourcePath || isCanonicalRepositoryPath) ||
    page === null ||
    !PAGE_NUMBER_REGEX.test(page)
  ) {
    throw new UpgradeError(
      "network_error",
      "GitHub returned an invalid release pagination URL",
    );
  }
  const nextPage = new URL(getGitHubLatestReleaseUrl(source));
  nextPage.searchParams.set("page", page);
  return nextPage.href;
}

// Curl Binary Helpers

/**
 * Build the list of known curl install directories the binary may live in,
 * each with a trailing separator so `startsWith` matches a directory boundary
 * (e.g. `~/.local/bin/` won't match `~/.local/binaries/`). Pure — takes home
 * and env — so it can be unit-tested; `getKnownCurlPaths` memoizes the result.
 */
export function buildKnownCurlPaths(
  homeDir: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const paths = KNOWN_CURL_DIRS.map((dir) => join(homeDir, dir) + sep);
  // Honor an absolute XDG_BIN_HOME, matching determineInstallDir's precedence.
  const xdgBinHome = env["XDG_BIN_HOME"];
  if (xdgBinHome && isAbsolute(xdgBinHome)) {
    // join(dir, ".") strips any trailing separator so we don't emit a double
    // separator (e.g. `/custom/bin//`) that would break the startsWith checks.
    paths.push(join(xdgBinHome, ".") + sep);
  }
  return paths;
}

/**
 * Memoized known curl paths. Computed lazily (not at module load) to avoid TDZ
 * issues from circular imports — `KNOWN_CURL_DIRS` must be fully initialized
 * before access.
 */
let _knownCurlPaths: string[] | undefined;
function getKnownCurlPaths(): string[] {
  _knownCurlPaths ??= buildKnownCurlPaths(homedir(), process.env);
  return _knownCurlPaths;
}

/**
 * Get file paths for curl-installed binary.
 *
 * Priority for determining install path:
 * 1. Stored install path from DB (if method is curl AND its directory still
 *    exists — a stale path whose directory was purged is skipped)
 * 2. process.execPath if it's in a known curl install location
 * 3. Default to the XDG-aware install dir (fallback for fresh installs)
 *
 * @returns Object with install, temp, old, and lock file paths
 */
export function getCurlInstallPaths(): {
  installPath: string;
  tempPath: string;
  oldPath: string;
  lockPath: string;
} {
  // Check stored install path. Only trust it when its directory still exists:
  // a test install via SENTRY_INSTALL_DIR (e.g. /tmp/sentry-test-install) can
  // leave a DB row pointing at a directory that was later purged. Trusting it
  // blindly made the upgrade lock/install into a dead location, crashing with
  // `ENOENT ... open '.../sentry.lock'` (reported in #discuss-cli).
  //
  // existsSync also returns false on EACCES / a transiently-unmounted parent,
  // in which case we fall through to execPath / the default-install fallback
  // rather than erroring. That tradeoff is acceptable: the running binary's
  // own directory (execPath) is by definition accessible, so a genuine install
  // is still found; only an unreadable *stored hint* is ignored.
  const stored = getInstallInfo();
  if (
    stored?.path &&
    stored.method === "curl" &&
    existsSync(dirname(stored.path))
  ) {
    return getBinaryPaths(stored.path);
  }

  // Check if we're running from a known curl install location
  for (const dir of getKnownCurlPaths()) {
    if (process.execPath.startsWith(dir)) {
      return getBinaryPaths(process.execPath);
    }
  }

  // Fallback to default path (for fresh installs or non-curl runs like tests)
  const defaultPath = join(
    determineInstallDir(homedir(), process.env),
    getBinaryFilename(),
  );
  return getBinaryPaths(defaultPath);
}

/**
 * Start cleanup of the .old binary for this install.
 * Called on CLI startup. Fire-and-forget, non-blocking.
 */
export function startCleanupOldBinary(): void {
  const { oldPath } = getCurlInstallPaths();
  cleanupOldBinary(oldPath);
}

// Detection

/**
 * Run a command and capture stdout.
 *
 * On Windows, package managers (npm, pnpm, yarn) are `.cmd` batch files;
 * {@link spawnUserCommand} runs those through `cmd.exe` with each argument
 * quoted.
 *
 * @param command - Command to execute
 * @param args - Command arguments
 * @returns stdout content and exit code
 */
function runCommand(
  command: string,
  args: string[],
): Promise<{ stdout: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawnUserCommand(command, args, {
      env: process.env,
      resolveCwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";

    proc.stdout?.on("data", (data: Buffer) => {
      stdout += data.toString();
    });

    // Drain stderr to prevent blocking (content is intentionally discarded)
    proc.stderr?.resume();

    proc.on("close", (code) => {
      resolve({ stdout: stdout.trim(), exitCode: code ?? 1 });
    });

    proc.on("error", reject);
  });
}

/**
 * Check if a package is installed globally with a specific package manager.
 *
 * @param pm - Package manager to check
 * @returns true if sentry is installed globally via this package manager
 */
async function isInstalledWith(pm: PackageManager): Promise<boolean> {
  // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
  try {
    const args =
      pm === "yarn"
        ? ["global", "list", "--depth=0"]
        : ["list", "-g", "sentry"];

    const { stdout, exitCode } = await runCommand(pm, args);

    return exitCode === 0 && stdout.includes("sentry@");
  } catch {
    return false;
  }
}

/**
 * Detect package manager from the script path in process.argv[1].
 *
 * When the CLI is installed via npm/pnpm/yarn/bun as a global package,
 * Node.js sets process.argv[1] to the script entry point inside
 * node_modules (e.g., ".../node_modules/sentry/dist/bin.cjs").
 * This is a fast, authoritative signal that avoids the slow and
 * fragile subprocess-based detection (which fails on Windows where
 * package manager executables are .cmd files not found by spawn()).
 *
 * pnpm is distinguished by its unique ".pnpm" directory inside node_modules.
 * bun global installs live under ~/.bun/ (detected via ".bun" segment).
 * All other node_modules layouts (npm, yarn) default to "npm".
 *
 * @returns Package manager name, or null if not running from node_modules
 */
export function detectPackageManagerFromPath(): PackageManager | null {
  const scriptPath = process.argv[1];
  if (!scriptPath) {
    return null;
  }

  const segments = scriptPath.split(sep);
  if (!segments.includes(NODE_MODULES_DIRNAME)) {
    return null;
  }

  // pnpm uses a distinctive .pnpm directory inside node_modules
  if (segments.includes(".pnpm")) {
    return "pnpm";
  }

  // bun global installs live under ~/.bun/install/global/node_modules/
  if (segments.includes(".bun")) {
    return "bun";
  }

  // Default to npm for other node_modules installations (npm, yarn classic)
  return "npm";
}

/**
 * Legacy detection for existing installs that don't have stored install info.
 * Checks known curl install paths and package managers.
 *
 * @returns Detected installation method, or "unknown" if unable to determine
 */
async function detectLegacyInstallationMethod(): Promise<InstallationMethod> {
  // Check known curl install paths
  for (const dir of getKnownCurlPaths()) {
    if (process.execPath.startsWith(dir)) {
      return "curl";
    }
  }

  // Check package managers in order of popularity
  const packageManagers: PackageManager[] = ["npm", "pnpm", "bun", "yarn"];

  for (const pm of packageManagers) {
    // oxlint-disable-next-line no-await-in-loop -- checks package managers in popularity order and stops at the first match
    if (await isInstalledWith(pm)) {
      return pm;
    }
  }

  // Fallback: if all subprocess calls failed (e.g. Windows ENOENT where
  // .cmd files aren't found by spawn()), detect from node_modules path.
  // Placed after subprocess calls so that yarn is correctly detected on
  // platforms where subprocess detection works (macOS/Linux).
  const pmFromPath = detectPackageManagerFromPath();
  if (pmFromPath) {
    return pmFromPath;
  }

  return "unknown";
}

/**
 * Detect how the CLI was installed.
 *
 * Priority:
 * 1. Homebrew — cheap realpath check, overrides stale stored info
 * 2. Stored install info in DB (fast path)
 * 3. Legacy detection: curl paths → subprocess calls → node_modules path
 * 4. Auto-save detected method for future runs
 *
 * @returns Detected installation method, or "unknown" if unable to determine
 */
export async function detectInstallationMethod(): Promise<InstallationMethod> {
  // Always check for Homebrew first — the stored install info may be stale
  // (e.g. user previously had a curl install recorded, then switched to
  // Homebrew). The realpath check is cheap and authoritative.
  if (isHomebrewInstall()) {
    return "brew";
  }

  // Check stored info (fast path for non-Homebrew installs)
  const stored = getInstallInfo();
  if (stored?.method) {
    return stored.method;
  }

  // Legacy detection for existing installs (pre-setup command)
  const legacyMethod = await detectLegacyInstallationMethod();

  // Auto-save detected method for future runs (best-effort —
  // a read-only or broken DB shouldn't block detection)
  if (legacyMethod !== "unknown") {
    try {
      setInstallInfo({
        method: legacyMethod,
        path: process.execPath,
        version: CLI_VERSION,
      });
    } catch {
      log.debug("Failed to persist install info (DB may be read-only)");
    }
  }

  return legacyMethod;
}

// Version Fetching

/**
 * Fetch the latest version from GitHub releases.
 *
 * @param signal - Optional AbortSignal to cancel the request
 * @returns Latest version string (without 'v' prefix)
 * @throws {UpgradeError} When fetch fails or response is invalid
 * @throws {Error} AbortError if signal is aborted
 */
export async function fetchLatestFromGitHubWithSource(
  signal?: AbortSignal,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<ResolvedUpgradeVersion> {
  const firstPage = getGitHubLatestReleaseUrl(source);
  let response = await fetchUpgradeRelease(firstPage, signal);
  const visitedPages = new Set([firstPage]);
  const versions: string[] = [];
  while (true) {
    // oxlint-disable-next-line no-await-in-loop -- each release page comes from the Link header of the page before
    const data = await parseUpgradeJson(
      response,
      signal,
      "GitHub returned invalid release metadata",
    );
    versions.push(...extractReleaseVersions(data, source));
    const nextPage = getNextGitHubReleasePage(response, source);
    if (!nextPage) {
      const version = versions.sort((a, b) => compareVersions(b, a))[0];
      if (!version) {
        throw new UpgradeError(
          "network_error",
          "No version found in GitHub release",
        );
      }
      return { version, source };
    }
    if (visitedPages.has(nextPage)) {
      throw new UpgradeError(
        "network_error",
        "GitHub returned cyclic release pagination",
      );
    }
    visitedPages.add(nextPage);
    // oxlint-disable-next-line no-await-in-loop -- each release page comes from the Link header of the page before
    response = await fetchWithUpgradeError(
      nextPage,
      { headers: getGitHubHeaders(), ...(signal && { signal }) },
      "GitHub",
    );
    if (!response.ok) {
      throw new UpgradeError(
        "network_error",
        `Failed to fetch from GitHub: HTTP ${response.status}`,
      );
    }
  }
}

/**
 * Read a stable version from Sentry's release registry.
 *
 * @param release - `latest`, or the pinned version to confirm
 * @returns The version, or undefined when the registry fails, times out, does
 *   not know the release, or answers with a different version. Callers then
 *   fall back to GitHub.
 * @throws The abort reason when `signal` aborts
 */
async function fetchRegistryVersion(
  release: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const timeout = AbortSignal.timeout(RELEASE_REGISTRY_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetchWithUpgradeError(
      `${REGISTRY_APP_URL}/${encodeURIComponent(release)}`,
      {
        headers: { Accept: "application/json", "User-Agent": getUserAgent() },
        signal: requestSignal,
      },
      "Sentry release registry",
    );
    if (!response.ok) {
      throw new UpgradeError("network_error", `HTTP ${response.status}`);
    }
    const data = await parseUpgradeJson(
      response,
      requestSignal,
      "invalid metadata",
    );
    const version =
      typeof data === "object" && data !== null && "version" in data
        ? data.version
        : undefined;
    if (release === "latest") {
      return validateStableVersion(
        typeof version === "string" ? version : undefined,
        "Sentry release registry",
      );
    }
    if (version !== release) {
      throw new UpgradeError(
        "network_error",
        `returned version ${stringifyUnknown(version)}`,
      );
    }
    return release;
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason;
    }
    log.debug(
      `Release registry lookup for ${release} failed, trying GitHub: ${stringifyUnknown(error)}`,
    );
    return;
  }
}

/**
 * Fetch the latest stable standalone version: Sentry's release registry
 * first, then GitHub releases when the registry cannot answer.
 */
export async function fetchLatestStableWithSource(
  signal?: AbortSignal,
): Promise<ResolvedUpgradeVersion> {
  const version = await fetchRegistryVersion("latest", signal);
  if (version) {
    return { version, source: UPGRADE_SOURCE };
  }
  return await fetchLatestFromGitHubWithSource(signal);
}

/**
 * Fetch the latest version from npm registry.
 *
 * @returns Latest version string
 * @throws {UpgradeError} When fetch fails or response is invalid
 */
export async function fetchLatestFromNpm(): Promise<string> {
  const response = await fetchWithUpgradeError(
    `${getNpmRegistryUrl()}/latest`,
    { headers: { Accept: "application/json" } },
    "npm registry",
  );

  if (!response.ok) {
    throw new UpgradeError(
      "network_error",
      `Failed to fetch from npm: ${response.status}`,
    );
  }

  const data = await parseUpgradeJson(
    response,
    undefined,
    "npm registry returned invalid metadata",
  );
  if (
    typeof data !== "object" ||
    data === null ||
    Array.isArray(data) ||
    !("version" in data) ||
    typeof data.version !== "string"
  ) {
    throw new UpgradeError(
      "network_error",
      "npm registry returned invalid metadata",
    );
  }

  return validateStableVersion(data.version, "npm registry");
}

function validateStableVersion(
  version: string | undefined,
  source: string,
): string {
  if (!version) {
    throw new UpgradeError("network_error", `No version found in ${source}`);
  }
  if (semverValid(version) !== version || semverPrerelease(version) !== null) {
    throw new UpgradeError(
      "network_error",
      `${source} returned an invalid stable version`,
    );
  }
  return version;
}

/**
 * Fetch the latest nightly version from GHCR.
 *
 * Performs an anonymous token exchange then fetches the OCI manifest for the
 * `:nightly` tag. The version is extracted from the manifest annotation —
 * only 2 HTTP requests total (token + manifest), no blob download needed.
 *
 * @param signal - Optional AbortSignal to cancel the requests
 * @returns Latest nightly version string (e.g., "0.13.0-dev.1740000000")
 * @throws {UpgradeError} When fetch fails or the version annotation is missing
 */
export async function fetchLatestNightlyVersionWithSource(
  signal?: AbortSignal,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<ResolvedUpgradeVersion> {
  if (signal?.aborted) {
    throw signal.reason;
  }
  const manifest = await fetchNightlyManifestByTag("nightly", signal, source);
  return { version: getNightlyVersion(manifest), source };
}

/** Fetch a nightly OCI manifest; HTTP 404 throws UpgradeReleaseNotFoundError. */
async function fetchNightlyManifestByTag(
  tag: string,
  signal: AbortSignal | undefined,
  source: UpgradeSource,
): Promise<OciManifest> {
  const token = await getAnonymousToken(source, signal);
  try {
    return await fetchManifest(token, tag, signal, source);
  } catch (error) {
    if (error instanceof GhcrManifestHttpError && error.status === 404) {
      throw new UpgradeReleaseNotFoundError();
    }
    throw error;
  }
}

/** Fetch the latest nightly version from GHCR. */
export async function fetchLatestNightlyVersion(
  signal?: AbortSignal,
  source?: UpgradeSource,
): Promise<string> {
  return (await fetchLatestNightlyVersionWithSource(signal, source)).version;
}

/**
 * Fetch the latest available version based on installation method and channel.
 *
 * - nightly channel: fetches version from GHCR manifest annotation
 * - curl/brew on stable: checks Sentry's release registry, then GitHub releases
 * - package managers on stable: checks npm registry
 *
 * @param method - How the CLI was installed
 * @param channel - Release channel ("stable" or "nightly"), defaults to "stable"
 * @returns Latest version string (without 'v' prefix)
 * @throws {UpgradeError} When version fetch fails
 */
export function fetchLatestVersion(
  method: InstallationMethod,
  channel: ReleaseChannel = "stable",
): Promise<string> {
  if (channel === "nightly") {
    return fetchLatestNightlyVersion();
  }
  return method === "curl" || method === "brew"
    ? fetchLatestStableWithSource().then((resolved) => resolved.version)
    : fetchLatestFromNpm();
}

/** Resolve the latest version and selected source for a standalone upgrade. */
export function resolveLatestUpgradeVersion(
  channel: ReleaseChannel,
  signal?: AbortSignal,
): Promise<ResolvedUpgradeVersion> {
  return channel === "nightly"
    ? fetchLatestNightlyVersionWithSource(signal)
    : fetchLatestStableWithSource(signal);
}

function validateNightlyManifestVersion(
  manifest: OciManifest,
  expectedVersion: string,
): void {
  const manifestVersion = getNightlyVersion(manifest);
  if (manifestVersion !== expectedVersion) {
    throw new UpgradeError(
      "network_error",
      `Nightly manifest version ${manifestVersion} does not match requested version ${expectedVersion}`,
    );
  }
}

async function validatePinnedGitHubRelease(
  response: Response,
  version: string,
  source: UpgradeSource,
): Promise<void> {
  const release = await parseUpgradeJson(
    response,
    undefined,
    `GitHub returned invalid metadata for version ${version}`,
  );
  const expectedTag = `${source.tagPrefix}${version}`;
  if (
    typeof release !== "object" ||
    release === null ||
    !("tag_name" in release) ||
    release.tag_name !== expectedTag ||
    ("draft" in release && release.draft === true) ||
    ("prerelease" in release && release.prerelease === true)
  ) {
    throw new UpgradeError(
      "network_error",
      `GitHub returned invalid metadata for version ${version}`,
    );
  }
}

/**
 * Resolve and validate a pinned standalone version.
 *
 * Nightly versions are checked against GHCR, where they are published as
 * versioned tags like `nightly-0.14.0-dev.1772661724`; stable versions against
 * GitHub releases. Returns null only when the lookup returns HTTP 404. Every
 * other HTTP or network failure throws an UpgradeError.
 */
export async function resolveExistingUpgradeVersion(
  version: string,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<ResolvedUpgradeVersion | null> {
  try {
    if (isNightlyVersion(version)) {
      const manifest = await fetchNightlyManifestByTag(
        `nightly-${version}`,
        undefined,
        source,
      );
      validateNightlyManifestVersion(manifest, version);
      return { version, source };
    }
    validateStableVersion(version, "Requested standalone version");
    // The registry has no entries for the oldest releases, so a miss there
    // still checks GitHub.
    if (
      source === UPGRADE_SOURCE &&
      (await fetchRegistryVersion(version)) === version
    ) {
      return { version, source };
    }
    const response = await fetchUpgradeRelease(
      getGitHubReleaseByTagUrl(version, source),
    );
    await validatePinnedGitHubRelease(response, version, source);
    return { version, source };
  } catch (error) {
    if (error instanceof UpgradeReleaseNotFoundError) {
      return null;
    }
    throw error;
  }
}

/**
 * Check if a specific version exists in the appropriate registry.
 *
 * Nightly versions are checked against GHCR (where they are published as
 * versioned tags like `nightly-0.14.0-dev.1772661724`). Stable versions
 * are checked against GitHub Releases (curl/brew) or npm (package managers).
 *
 * @param method - How the CLI was installed
 * @param version - Version to check (without 'v' prefix)
 * @returns true if the version exists
 * @throws {UpgradeError} When unable to connect to registry
 */
export async function versionExists(
  method: InstallationMethod,
  version: string,
  source?: UpgradeSource,
): Promise<boolean> {
  if (isNightlyVersion(version) || method === "curl" || method === "brew") {
    return (await resolveExistingUpgradeVersion(version, source)) !== null;
  }

  validateStableVersion(version, "Requested package version");

  const response = await fetchWithUpgradeError(
    `${getNpmRegistryUrl()}/${version}`,
    { method: "HEAD" },
    "npm registry",
  );
  if (response.ok) {
    return true;
  }
  if (response.status === 404) {
    return false;
  }
  throw new UpgradeError(
    "network_error",
    `Failed to fetch from npm: ${response.status}`,
  );
}

// Upgrade Execution

/** Result from downloadBinaryToTemp — includes both the binary path and lock path */
export type DownloadResult = {
  /** Path to the downloaded temporary binary */
  tempBinaryPath: string;
  /** Path to the lock file held during download (caller must release after child exits) */
  lockPath: string;
  /** Size of delta patch in bytes, when delta upgrade was used instead of full download */
  patchBytes?: number | undefined;
};

/**
 * Write `chunk` to `fd` in full, looping to handle short writes
 * (interrupted syscalls, partial writes under memory pressure).
 *
 * Throws on a 0-byte return — that's the kernel telling us the fd is
 * unwritable and no further progress is possible, so we surface it
 * rather than spin forever.
 */
function writeChunkSync(fd: number, chunk: Uint8Array): void {
  let written = 0;
  while (written < chunk.byteLength) {
    const n = writeSync(fd, chunk, written, chunk.byteLength - written);
    if (n <= 0) {
      throw new Error(
        `writeSync returned ${n} for chunk of ${chunk.byteLength - written} bytes`,
      );
    }
    written += n;
  }
}

/** Creates a fresh web-stream decompressor for one download. */
type Decompressor = () => ReadableWritablePair<
  Uint8Array<ArrayBuffer>,
  Uint8Array<ArrayBuffer>
>;

const gunzip: Decompressor = () => new DecompressionStream("gzip");

/**
 * zstd decompressor, or `undefined` on runtimes without zstd in `node:zlib`
 * (Node < 22.15), where downloads use gzip instead.
 */
const unzstd: Decompressor | undefined =
  typeof createZstdDecompress === "function"
    ? () => {
        const { readable, writable } = Duplex.toWeb(createZstdDecompress());
        return {
          readable: readable as ReadableStream<Uint8Array<ArrayBuffer>>,
          writable,
        };
      }
    : undefined;

/**
 * Drain a decompressed body into `fd`, awaiting the underlying stream
 * pipeline. Returns the terminal stream error (if any) and any error
 * raised by the synchronous write loop. The fd is owned by the caller —
 * this function never closes it.
 */
async function drainBodyToFd(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  fd: number,
  onBytes: (n: number) => void,
  decompress: Decompressor,
): Promise<{
  streamError: Error | undefined;
  writeError: Error | undefined;
}> {
  let writeError: Error | undefined;
  let streamError: Error | undefined;
  try {
    for await (const chunk of body.pipeThrough(decompress())) {
      if (writeError) {
        break;
      }
      try {
        writeChunkSync(fd, chunk);
        onBytes(chunk.byteLength);
      } catch (err) {
        writeError = err instanceof Error ? err : new Error(String(err));
        break;
      }
    }
  } catch (err) {
    streamError = err instanceof Error ? err : new Error(String(err));
  }
  return { streamError, writeError };
}

/**
 * Stream a response body through a decompression transform and write to disk.
 *
 * Uses `fs.openSync` + `fs.writeSync` + `fs.closeSync` (NOT
 * `fs.createWriteStream`) so the output fd is released synchronously
 * before this function returns. Node's `writer.end()` callback fires on
 * the `'finish'` event — data flushed, not fd released — and a
 * subsequent `spawn` of the output file on Linux then fails with
 * `ETXTBSY` ("text file busy") in a small but reproducible race window.
 * `fs.writeFile` (used for the raw fallback path) does not exhibit the
 * bug because it closes the fd synchronously; this function used to be
 * inconsistent with that behavior — full-download fallbacks hit ETXTBSY
 * while direct full-downloads succeeded. Closing synchronously makes
 * both paths race-free.
 *
 * @param body - Readable stream from a fetch response
 * @param destPath - File path to write the decompressed output
 * @param decompress - Decompressor for the body's format (gzip by default)
 */
async function streamDecompressToFile(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  destPath: string,
  setMessage?: SetMessage,
  decompress: Decompressor = gunzip,
): Promise<void> {
  // Indeterminate byte counter: the decompressed size isn't known ahead of
  // time (Content-Length covers only the compressed stream), so we show a live
  // byte count rather than a misleading fraction. Feeds the surrounding
  // spinner via setMessage — cosmetic, never aborts.
  const progress = makeByteProgress("Downloading", null, setMessage);
  const fd = openSync(destPath, "w", 0o644);

  // Drain the body to the fd. Awaited so we know before closeSync whether
  // the drain terminated with an error.
  const { streamError, writeError } = await drainBodyToFd(
    body,
    fd,
    (n) => progress.onProgress(n),
    decompress,
  );
  progress.done();

  // Synchronous close — guarantees the fd is released before this function
  // returns, so the caller can `spawn` the output file immediately. If a
  // write error already exists, the close error is moot — surface the write.
  try {
    closeSync(fd);
  } catch (err) {
    if (!writeError) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  if (writeError) {
    throw writeError;
  }

  if (streamError !== undefined) {
    rethrow(streamError);
  }
}

/**
 * Build the gzip filename for the current platform binary.
 *
 * Nightly builds are stored in GHCR as `sentry-<os>-<arch>[-musl].gz` (or
 * `sentry-windows-<arch>.exe.gz` on Windows). This filename is the
 * `org.opencontainers.image.title` annotation on the matching OCI layer.
 *
 * @returns Filename of the gzip-compressed binary for this platform
 */
function getNightlyGzFilename(): string {
  return `${getPlatformBinaryName()}.gz`;
}

/**
 * Download a nightly binary from GHCR and decompress it to `destPath`.
 *
 * Fetches an anonymous token, retrieves the OCI manifest, finds the layer
 * matching this platform's `.gz` filename, then downloads and decompresses
 * the blob in-stream.
 *
 * When `version` is provided, fetches the pinned versioned tag
 * (`nightly-{version}`). Otherwise fetches the rolling `:nightly` tag.
 *
 * @param destPath - File path to write the decompressed binary
 * @param version - Specific nightly version to download (omit for latest)
 * @throws {UpgradeError} When GHCR fetch or blob download fails
 */
async function downloadNightlyToPath(
  destPath: string,
  version?: string,
  setMessage?: SetMessage,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<void> {
  const token = await getAnonymousToken(source);
  const manifest = version
    ? await fetchManifest(token, `nightly-${version}`, undefined, source)
    : await fetchNightlyManifest(token, undefined, source);
  if (version) {
    validateNightlyManifestVersion(manifest, version);
  }
  const filename = getNightlyGzFilename();
  const layer = findLayerByFilename(manifest, filename);
  const response = await downloadNightlyBlob(
    token,
    layer.digest,
    undefined,
    source,
  );

  if (!response.body) {
    throw new UpgradeError(
      "execution_failed",
      "GHCR blob response had no body",
    );
  }
  await streamDecompressToFile(response.body, destPath, setMessage);
}

/**
 * Download a stable binary from GitHub Releases and write it to `destPath`.
 *
 * Tries the compressed URLs first, zstd (`{url}.zst`) when the runtime
 * supports it and then gzip (`{url}.gz`), falling back to the raw binary
 * URL when both fail. Compressed downloads are streamed through a
 * decompressor for minimal memory usage.
 *
 * @param version - Stable version string (without 'v' prefix)
 * @param destPath - File path to write the binary (decompressed if compressed)
 * @throws {UpgradeError} When every download attempt fails
 */
async function downloadStableToPath(
  version: string,
  destPath: string,
  setMessage?: SetMessage,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<void> {
  const url = getBinaryDownloadUrl(version, source);
  const headers = getGitHubHeaders();

  /** Downloads `{url}{ext}` into `destPath`; false when it is unavailable. */
  const tryCompressed = async (
    ext: string,
    decompress: Decompressor,
  ): Promise<boolean> => {
    try {
      const response = await fetchWithUpgradeError(
        `${url}${ext}`,
        { headers },
        "GitHub",
      );
      if (response.ok && response.body) {
        await streamDecompressToFile(
          response.body,
          destPath,
          setMessage,
          decompress,
        );
        return true;
      }
      log.debug(`${ext} download returned HTTP ${response.status}`);
    } catch (error) {
      log.debug(`${ext} download failed, trying the next format`, error);
    }
    return false;
  };

  // Try compressed downloads first: zstd is ~28% smaller than gzip, and
  // gzip is ~60% smaller than the raw binary. Releases published before an
  // asset existed return 404 for it and fall through to the next one.
  if (unzstd && (await tryCompressed(".zst", unzstd))) {
    return;
  }
  if (await tryCompressed(".gz", gunzip)) {
    return;
  }

  // Fall back to raw (uncompressed) binary
  const response = await fetchWithUpgradeError(url, { headers }, "GitHub");

  if (!response.ok) {
    throw new UpgradeError(
      "execution_failed",
      `Failed to download binary: HTTP ${response.status}`,
    );
  }

  // Fully consume the response body before writing to disk.
  // Bun.write(path, Response) with a large streaming body can exit the
  // process before the download completes (Bun event-loop bug).
  // See: https://github.com/oven-sh/bun/issues/13237
  const body = await response.arrayBuffer();
  await writeFile(destPath, new Uint8Array(body));
}

/**
 * Max probe attempts before giving up. Six probes run with five sleeps
 * in between, yielding ~3.1s total wall-clock budget (see backoff table
 * on {@link waitForBinaryVisible}).
 */
const VERIFY_MAX_ATTEMPTS = 6;

/** Base delay (ms) between verify attempts. Doubles each retry. */
const VERIFY_BASE_DELAY_MS = 100;

/**
 * Stat the downloaded file, tolerating absence.
 *
 * Returns the file size when the path is present, a regular file, and
 * has non-zero size. Returns `null` otherwise so the caller can poll.
 */
function probeBinaryFile(path: string): number | null {
  const stats = statSync(path, { throwIfNoEntry: false });
  if (stats?.isFile() && stats.size > 0) {
    return stats.size;
  }
  return null;
}

/**
 * Wait for a freshly written binary to become visible by path.
 *
 * On Windows + Bun 1.3.9 (CLI-1D3), streaming writes via `Bun.file().writer()`
 * can return from `writer.end()` before the OS surfaces the file by path.
 * A subsequent `Bun.spawn` then fails with `Executable not found in $PATH`.
 * Polling with exponential backoff lets the transient visibility race
 * self-heal without prompting the user to manually retry.
 *
 * Backoff table (6 probes, 5 sleeps, cumulative worst case 3.1s):
 *
 * | Attempt | Probe at | Sleep after |
 * |---------|----------|-------------|
 * | 1       | 0 ms     | 100 ms      |
 * | 2       | 100 ms   | 200 ms      |
 * | 3       | 300 ms   | 400 ms      |
 * | 4       | 700 ms   | 800 ms      |
 * | 5       | 1500 ms  | 1600 ms     |
 * | 6       | 3100 ms  | —           |
 *
 * @param path - Absolute path to the downloaded binary
 * @returns Size of the verified file in bytes
 * @throws {UpgradeError} When the file never becomes visible or stays empty
 */
async function waitForBinaryVisible(path: string): Promise<number> {
  for (let attempt = 1; attempt <= VERIFY_MAX_ATTEMPTS; attempt++) {
    const size = probeBinaryFile(path);
    if (size !== null) {
      if (attempt > 1) {
        log.debug(`Binary became visible after ${attempt} attempts`);
      }
      return size;
    }
    if (attempt === VERIFY_MAX_ATTEMPTS) {
      break;
    }
    const delay = VERIFY_BASE_DELAY_MS * 2 ** (attempt - 1);
    log.debug(
      `Downloaded binary not yet visible at ${path}, retrying in ${delay}ms (attempt ${attempt}/${VERIFY_MAX_ATTEMPTS})`,
    );
    // oxlint-disable-next-line no-await-in-loop -- retries one attempt at a time, with a backoff between attempts
    await setTimeout(delay);
  }
  throw new UpgradeError(
    "execution_failed",
    `Downloaded binary is missing or empty at ${path}. ` +
      `This is usually transient — rerun \`${sentry`cli upgrade`}\` to retry.`,
  );
}

/**
 * Download the new binary to a temporary path and return its location.
 * Used by the upgrade command to download before spawning setup --install.
 *
 * For **nightly** versions (detected via {@link isNightlyVersion}), downloads
 * from GHCR using the OCI blob download protocol via {@link downloadNightlyToPath}.
 *
 * For **stable** versions, downloads from GitHub Releases via
 * {@link downloadStableToPath}.
 *
 * The lock is held on success so concurrent upgrades are blocked during the
 * download→spawn→install pipeline. The caller MUST release the lock after the
 * child process exits (the child may use a different install directory and
 * therefore a different lock file, so it cannot reliably release this one).
 *
 * If the child resolves to the same install path, it takes over the lock via
 * process.ppid recognition in acquireLock — the parent's subsequent release
 * is then a harmless no-op.
 *
 * @param version - Target version to download (used for display and comparison)
 * @param downloadTag - Git tag to use in the download URL. Defaults to `version`.
 *   Pass `NIGHTLY_TAG` ("nightly") when installing from the rolling nightly release
 *   so the URL points to the prerelease assets regardless of the version string.
 * @returns The downloaded binary path and lock path to release
 * @throws {UpgradeError} When download fails
 */
export async function downloadBinaryToTemp(
  version: string,
  downloadTag?: string,
  offline?: OfflineMode,
  setMessage?: SetMessage,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<DownloadResult> {
  const { tempPath, lockPath } = getCurlInstallPaths();

  acquireLock(lockPath);

  try {
    // Clean up any leftover temp file from interrupted download
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore if doesn't exist
    }

    // Try delta upgrade first — downloads tiny patches instead of full binary.
    // Falls back to full download on any failure (missing patches, hash mismatch, etc.)
    const deltaResult = await tryDeltaUpgrade(
      version,
      tempPath,
      !!offline,
      setMessage,
      source,
    );
    let patchBytes: number | undefined;
    if (deltaResult) {
      patchBytes = deltaResult.patchBytes;
    } else if (offline) {
      throw new UpgradeError(
        "offline_cache_miss",
        offline === "explicit"
          ? `Cannot upgrade to ${version} in offline mode — no pre-downloaded update is available. ` +
              `Run \`${sentry`cli upgrade`}\` without \`--offline\` to download the update directly.`
          : `Cannot upgrade to ${version} — the network is unavailable and no pre-downloaded update was found. ` +
              "Check your internet connection and try again.",
      );
    } else {
      log.debug("Downloading full binary");
      await downloadFullBinary(
        version,
        downloadTag,
        tempPath,
        setMessage,
        source,
      );
    }

    // Verify the download produced a real, non-empty file before the caller
    // spawns it. Seen on Windows + Bun 1.3.9 (CLI-1D3): streaming writes via
    // `Bun.file(path).writer()` can return without surfacing the file by
    // path, leaving `Bun.spawn` to fail with an opaque
    // `Executable not found in $PATH: "...sentry.exe.download"`. Poll with
    // exponential backoff so a transient filesystem-visibility race
    // self-heals without asking the user to rerun.
    const verifiedSize = await waitForBinaryVisible(tempPath);
    log.debug(`Binary verified (${formatBytes(verifiedSize)})`);

    // Clear consumed patch cache — patches for the old version are useless
    // after the binary has been updated (whether via delta or full download).
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    clearPatchCache().catch(() => {
      /* best-effort — don't fail the upgrade if cache cleanup fails */
    });

    // Set executable permission (Unix only)
    if (process.platform !== "win32") {
      chmodSync(tempPath, 0o755);
    }

    return { tempBinaryPath: tempPath, lockPath, patchBytes };
  } catch (error) {
    releaseLock(lockPath);
    throw error;
  }
}

/**
 * Attempt delta upgrade using binary patches.
 *
 * Uses the currently running binary as the base for patching.
 * Returns null silently on any failure so the caller can fall back.
 *
 * @param version - Target version to upgrade to
 * @param destPath - Path to write the patched binary
 * @returns Delta result with SHA-256 and size info, or null if delta is unavailable
 */
async function tryDeltaUpgrade(
  version: string,
  destPath: string,
  offline?: boolean,
  setMessage?: SetMessage,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<DeltaResult | null> {
  return await attemptDeltaUpgrade(
    version,
    process.execPath,
    destPath,
    offline,
    setMessage,
    source,
  );
}

/**
 * Download the full binary (non-delta path).
 *
 * @param version - Target version
 * @param downloadTag - Git tag override for the download URL
 * @param destPath - Path to write the binary
 */
async function downloadFullBinary(
  version: string,
  downloadTag: string | undefined,
  destPath: string,
  setMessage?: SetMessage,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<void> {
  if (isNightlyVersion(version)) {
    await downloadNightlyToPath(destPath, version, setMessage, source);
  } else {
    await downloadStableToPath(
      downloadTag ?? version,
      destPath,
      setMessage,
      source,
    );
  }
}

/**
 * Execute upgrade via Homebrew.
 *
 * Runs `brew upgrade getsentry/tools/sentry` which fetches the latest
 * formula from the tap and installs the new version. The version argument
 * is intentionally ignored: Homebrew manages versioning through the formula
 * file in the tap and does not support pinning to an arbitrary release.
 *
 * @throws {UpgradeError} When brew upgrade fails
 */
function executeUpgradeHomebrew(): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawnUserCommand(
      "brew",
      ["upgrade", "getsentry/tools/sentry"],
      {
        env: process.env,
        resolveCwd: process.cwd(),
        stdio: "inherit",
      },
    );

    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new UpgradeError(
            "execution_failed",
            `brew upgrade failed with exit code ${code}`,
          ),
        );
      }
    });

    proc.on("error", (err) => {
      reject(
        new UpgradeError("execution_failed", `brew failed: ${err.message}`),
      );
    });
  });
}

/**
 * Execute upgrade via package manager global install of the package the CLI
 * runs from (`sentry` or `@sentry/cli`).
 *
 * @param pm - Package manager to use
 * @param version - Target version to install
 * @throws {UpgradeError} When installation fails
 */
function executeUpgradePackageManager(
  pm: PackageManager,
  version: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const spec = `${getNpmPackageName()}@${version}`;
    const args =
      pm === "yarn" ? ["global", "add", spec] : ["install", "-g", spec];

    // npm/pnpm/yarn are .cmd batch files on Windows; spawnUserCommand runs
    // them through cmd.exe with each argument quoted.
    const proc = spawnUserCommand(pm, args, {
      env: process.env,
      resolveCwd: process.cwd(),
      stdio: "inherit",
    });

    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new UpgradeError(
            "execution_failed",
            `${pm} install failed with exit code ${code}`,
          ),
        );
      }
    });

    proc.on("error", (err) => {
      reject(
        new UpgradeError("execution_failed", `${pm} failed: ${err.message}`),
      );
    });
  });
}

/**
 * Execute the upgrade using the appropriate method.
 *
 * For curl installs, downloads the new binary to a temp path and returns a
 * DownloadResult with the binary path and lock path. The caller should spawn
 * `setup --install` on the new binary, then release the lock.
 *
 * For package manager installs, runs the package manager's global install
 * command (which replaces the binary in-place). The caller should then
 * spawn `setup` on the new binary for completions/agent skills.
 *
 * @param method - How the CLI was installed
 * @param version - Target version to install (used for display)
 * @param downloadTag - Git tag to download from. Defaults to `version`.
 *   Pass `NIGHTLY_TAG` for nightly installs so the URL uses the "nightly" tag.
 * @returns Download result with paths (curl), or null (package manager)
 * @throws {UpgradeError} When method is unknown or installation fails
 */
// oxlint-disable-next-line max-params -- established 4-param shape; setMessage is a defaulted spinner-progress extension
export async function executeUpgrade(
  method: InstallationMethod,
  version: string,
  downloadTag?: string,
  offline?: OfflineMode,
  setMessage?: SetMessage,
  source: UpgradeSource = UPGRADE_SOURCE,
): Promise<DownloadResult | null> {
  switch (method) {
    case "curl":
      return await downloadBinaryToTemp(
        version,
        downloadTag,
        offline,
        setMessage,
        source,
      );
    case "brew":
      await executeUpgradeHomebrew();
      return null;
    case "npm":
    case "pnpm":
    case "bun":
    case "yarn":
      await executeUpgradePackageManager(method, version);
      return null;
    default:
      throw new UpgradeError("unknown_method");
  }
}
