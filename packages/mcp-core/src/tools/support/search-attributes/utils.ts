import type {
  SentryApiService,
  TraceItemAttributeDetails,
  TraceItemAttributeType,
} from "../../../api-client";

export async function fetchAttributeDetails(
  apiService: SentryApiService,
  organizationSlug: string,
  options: {
    attributeName: string;
    attributeType: TraceItemAttributeType;
  },
  projectId?: string,
  timeParams?: { statsPeriod?: string; start?: string; end?: string },
): Promise<TraceItemAttributeDetails> {
  const attributeDetails = await apiService.getTraceItemAttributeDetails({
    organizationSlug,
    attributeName: options.attributeName,
    attributeType: options.attributeType,
    projectId,
    statsPeriod: timeParams?.statsPeriod,
    start: timeParams?.start,
    end: timeParams?.end,
  });

  return attributeDetails;
}
