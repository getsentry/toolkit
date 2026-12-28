import type { SentryApiService } from "../../api-client";
import { logWarn } from "../../telem/logging";

/**
 * The organization's feature flags, such as `attribute-management`, or null
 * when Sentry can't list them. A failed lookup is logged, never thrown, so
 * each caller picks what null means: a tool that needs the feature treats it
 * as off, and one that only adjusts its output treats it as unknown.
 *
 * Sentry lists only organization features registered with `api_expose=True`,
 * evaluated for the calling user. A flag registered without it never appears.
 */
export async function getOrganizationFeatures({
  apiService,
  organizationSlug,
  loggerScope,
}: {
  apiService: SentryApiService;
  organizationSlug: string;
  loggerScope: readonly string[];
}): Promise<string[] | null> {
  try {
    // Sentry omits `features` unless explicitly requested.
    const organization = await apiService.getOrganization(organizationSlug, {
      includeFeatureFlags: true,
      detailed: false,
    });
    return organization.features ?? null;
  } catch (error) {
    logWarn(error, {
      loggerScope,
      extra: { action: "get_organization_features" },
    });
    return null;
  }
}
