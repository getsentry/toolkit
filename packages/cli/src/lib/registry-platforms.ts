/**
 * The release registry's URL and its `/platforms` response. Kept apart from
 * `release-registry.ts`, which fetches through the response cache, so the
 * build-time platform snapshot generator can parse the same response without
 * loading the rest of the CLI.
 */

import { nullable, object, optional, record, safeParse, string } from "valibot";
import type { RegistryPlatform } from "./platforms.js";

/** Base URL of the release registry. */
export const RELEASE_REGISTRY_URL =
  "https://release-registry.services.sentry.io";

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
