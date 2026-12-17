/**
 * Sentry's release registry: the latest SDK versions the wizards pin, and the
 * SDK that sets up each Sentry platform. Responses go through the response
 * cache, so a repeat read within its TTL skips the network, and a stale copy
 * stands in when the registry can't be reached. Without either, the platforms
 * come from the snapshot this CLI was built with.
 */

import { nullable, object, optional, record, safeParse, string } from "valibot";
import { getUserAgent } from "./constants.js";
import { customFetch } from "./custom-ca.js";
import { logger } from "./logger.js";
import {
  OTHER_PLATFORM,
  type PlatformInfo,
  type RegistryPlatform,
} from "./platforms.js";
import { fetchPublicWithCache } from "./response-cache.js";
import { WIZARD_INTEGRATIONS, type WizardIntegration } from "./wizard/run.js";

const log = logger.withTag("release-registry");

/** Base URL of the release registry. */
export const RELEASE_REGISTRY_URL =
  "https://release-registry.services.sentry.io";

/** How long to wait for the registry before falling back. */
const REGISTRY_TIMEOUT_MS = 5000;

const RegistryPackageSchema = object({
  canonical: string(),
  version: string(),
  repo_url: optional(string()),
  main_docs_url: optional(string()),
});

/** `/platforms`: each Sentry platform ID, its SDK ID, and that SDK's latest release. */
const RegistryPlatformsSchema = record(
  string(),
  object({
    sdk: nullable(string()),
    latest: nullable(RegistryPackageSchema),
  }),
);

/** `/sdks`: each SDK ID and its latest release. */
const RegistrySdksSchema = record(string(), object({ version: string() }));

/**
 * GET a registry path through the response cache.
 *
 * @throws When the registry can't be reached or responds with an error
 */
async function fetchRegistryJson(path: string): Promise<unknown> {
  const url = `${RELEASE_REGISTRY_URL}${path}`;
  const response = await fetchPublicWithCache(
    url,
    async (headers) =>
      await customFetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": getUserAgent(),
          ...headers,
        },
        signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
      }),
  );
  if (!response.ok) {
    throw new Error(`Release registry responded with ${response.status}`);
  }
  return await response.json();
}

/**
 * The latest released version of `sdk` (a registry key such as
 * `sentry.dart.flutter`), or `undefined` when the registry can't be reached
 * or doesn't list it.
 */
export async function fetchSdkVersion(
  sdk: string,
): Promise<string | undefined> {
  try {
    const parsed = safeParse(
      RegistrySdksSchema,
      await fetchRegistryJson("/sdks"),
    );
    if (parsed.success) {
      return parsed.output[sdk]?.version;
    }
    log.debug("Release registry sent unexpected SDK data", parsed.issues);
  } catch (error) {
    // Callers fall back to a default version, so a failed lookup is fine.
    log.debug("Failed to fetch the latest SDK version", error);
  }
  return;
}

/**
 * Flatten the registry's `/platforms` response, sorted by platform ID.
 *
 * @throws When `data` isn't a `/platforms` response
 */
export function parseRegistryPlatforms(data: unknown): RegistryPlatform[] {
  const parsed = safeParse(RegistryPlatformsSchema, data);
  if (!parsed.success) {
    throw new Error("Release registry sent unexpected platform data");
  }
  return Object.entries(parsed.output)
    .map(([platform, { sdk, latest }]) => ({
      platform,
      sdk,
      package: latest?.canonical ?? null,
      version: latest?.version ?? null,
      repoUrl: latest?.repo_url ?? null,
      docsUrl: latest?.main_docs_url ?? null,
    }))
    .sort((a, b) => a.platform.localeCompare(b.platform));
}

/**
 * Every platform Sentry accepts for a project, with the SDK and wizard that
 * set it up, sorted by ID. Read from the registry, or from the snapshot this
 * CLI was built with when the registry can't be reached.
 */
export async function getPlatforms(): Promise<PlatformInfo[]> {
  let platforms: readonly RegistryPlatform[];
  try {
    platforms = parseRegistryPlatforms(await fetchRegistryJson("/platforms"));
  } catch (error) {
    log.debug("Using the bundled platform list", error);
    ({ PLATFORM_SNAPSHOT: platforms } = await import("./platform-snapshot.js"));
  }
  const wizards = new Map<string, WizardIntegration>(
    WIZARD_INTEGRATIONS.flatMap(({ id, platforms: covered }) =>
      covered.map((platform) => [platform, id] as const),
    ),
  );
  return [...platforms, OTHER_PLATFORM]
    .sort((a, b) => a.platform.localeCompare(b.platform))
    .map((info) => ({ ...info, wizard: wizards.get(info.platform) ?? null }));
}

/** The IDs of {@link getPlatforms}. */
export async function getPlatformIds(): Promise<string[]> {
  return (await getPlatforms()).map((info) => info.platform);
}
