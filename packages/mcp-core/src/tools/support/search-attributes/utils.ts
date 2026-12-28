import type {
  SentryApiService,
  TraceItemAttributeDetails,
  TraceItemAttributeSource,
  TraceItemAttributeType,
} from "../../../api-client";
import { getOrganizationFeatures } from "../../../internal/tool-helpers/organization-features";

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
  const features = await getOrganizationFeatures({
    apiService,
    organizationSlug,
    loggerScope: ["tools", "search-attributes", "attribute-details"],
  });
  return features?.includes("attribute-management") ?? false;
}
