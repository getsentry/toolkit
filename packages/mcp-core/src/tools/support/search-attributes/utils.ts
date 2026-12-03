import type {
  SentryApiService,
  TraceItemAttributeDetails,
  TraceItemAttributeSource,
  TraceItemAttributeType,
} from "../../../api-client";
import { logWarn } from "../../../telem/logging";

export async function fetchAttributeDetails(
  apiService: SentryApiService,
  organizationSlug: string,
  options: {
    attributeName: string;
    attributeType: TraceItemAttributeType;
    attributeSource: TraceItemAttributeSource;
  },
  projectId?: string,
  timeParams?: { statsPeriod?: string; start?: string; end?: string },
): Promise<TraceItemAttributeDetails> {
  const attributeDetails = await apiService.getTraceItemAttributeDetails({
    organizationSlug,
    attributeName: options.attributeName,
    attributeType: options.attributeType,
    attributeSource: options.attributeSource,
    projectId,
    statsPeriod: timeParams?.statsPeriod,
    start: timeParams?.start,
    end: timeParams?.end,
  });

  return attributeDetails;
}

/**
 * Whether the organization/user has `organizations:attribute-management`,
 * which the details endpoint needs.
 */
export async function hasAttributeDetailsFeature(
  apiService: SentryApiService,
  organizationSlug: string,
): Promise<boolean> {
  try {
    const organization = await apiService.getOrganization(organizationSlug, {
      includeFeatureFlags: true,
      detailed: false,
    });
    return organization.features?.includes("attribute-management") ?? false;
  } catch (error) {
    logWarn(error, {
      loggerScope: ["tools", "search-attributes", "attribute-details"],
      extra: { action: "get_organization_features" },
    });
    return false;
  }
}
