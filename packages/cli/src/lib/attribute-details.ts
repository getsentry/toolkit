/**
 * One attribute's details for `sentry attribute view`: the detailed view
 * from the details endpoint, or the basic view from the attributes list.
 */

import type { TraceItemAttributeDetails } from "../types/index.js";
import { paginate } from "./api/infrastructure.js";
import type {
  GetTraceItemAttributeDetailsOptions,
  TraceItemAttributeDataset,
  TraceItemAttributeDefinition,
} from "./api/traces.js";
import {
  getTraceItemAttributeDetails,
  isNotFoundApiError,
  listTraceItemAttributes,
} from "./api-client.js";
import { buildDatasetParser } from "./datasets.js";
import { logger } from "./logger.js";

const log = logger.withTag("attribute-details");

/** Datasets the details endpoint merges by default. */
export const ATTRIBUTE_DATASETS = [
  "spans",
  "logs",
  "tracemetrics",
] as const satisfies readonly TraceItemAttributeDataset[];

/** `--dataset` values of the attribute commands: {@link ATTRIBUTE_DATASETS}. */
export const ATTRIBUTE_DATASET_PARSER = buildDatasetParser(ATTRIBUTE_DATASETS);

/** Substring matches to scan per dataset for the exact name. */
const LIST_SCAN_LIMIT = 500;

/** An attribute from the list endpoint, with every dataset it was found in. */
export type BasicAttributeDetails = TraceItemAttributeDefinition & {
  datasets: TraceItemAttributeDataset[];
};

/** Full details from the details endpoint, or basic ones from the list. */
export type AttributeView =
  | {
      details: "full";
      attribute: TraceItemAttributeDetails;
      /** The typed key that was looked up, e.g. `tags[cart.total,number]` */
      key?: string;
    }
  | { details: "basic"; attribute: BasicAttributeDetails };

/** Options for {@link fetchAttributeView} */
export type FetchAttributeViewOptions = GetTraceItemAttributeDetailsOptions & {
  /**
   * The typed key the user passed, e.g. `tags[http.response_status_code,number]`.
   * A project's own attribute can share a name and type with a Sentry one, so
   * this looks for the `user` attribute first and matches the list on `key`.
   */
  key?: string | undefined;
};

/**
 * Fetch an attribute's detailed view, or its basic view from the attributes
 * list when the details endpoint doesn't return one.
 *
 * @returns The attribute, or `undefined` when the list doesn't have it or
 *   the lookup answers 404
 */
export async function fetchAttributeView(
  org: string,
  options: FetchAttributeViewOptions,
): Promise<AttributeView | undefined> {
  const { key, ...detailsOptions } = options;
  try {
    // Typed keys are usually custom attributes, but logs' non-string
    // `message.parameter.N` keys are `sentry`, so retry without the source.
    const details = key
      ? ((await getTraceItemAttributeDetails(org, {
          ...detailsOptions,
          attributeSource: "user",
        })) ?? (await getTraceItemAttributeDetails(org, detailsOptions)))
      : await getTraceItemAttributeDetails(org, detailsOptions);
    if (details) {
      return { details: "full", attribute: details, ...(key && { key }) };
    }
    const attribute = await findListedAttribute(org, options);
    return attribute && { details: "basic", attribute };
  } catch (error) {
    if (isNotFoundApiError(error)) {
      log.debug("Attribute lookup returned 404", error);
      return;
    }
    throw error;
  }
}

/**
 * Find the attribute in each dataset's list, with its `context` there. A
 * typed key matches the listed `key` exactly; otherwise, like the details
 * endpoint, prefers the `sentry` source when both exist.
 *
 * @returns Each dataset that has the attribute, with its listed match
 */
export async function findAttributeInEachDataset(
  org: string,
  options: FetchAttributeViewOptions,
): Promise<
  { dataset: TraceItemAttributeDataset; match: TraceItemAttributeDefinition }[]
> {
  const { attributeName, attributeType, key } = options;
  const hits = await Promise.all(
    (options.datasets?.length ? options.datasets : ATTRIBUTE_DATASETS).map(
      async (dataset) => {
        const { data } = await paginate(
          { limit: LIST_SCAN_LIMIT },
          (perPage, cursor) =>
            listTraceItemAttributes(org, {
              dataset,
              project: [options.project],
              attributeTypes: [attributeType],
              substringMatch: attributeName,
              context: true,
              statsPeriod: options.statsPeriod,
              start: options.start,
              end: options.end,
              perPage,
              cursor,
            }),
        );
        const matches = data.filter((a) =>
          key ? a.key === key : a.name === attributeName,
        );
        return { dataset, matches };
      },
    ),
  );
  const source = hits.some(({ matches }) =>
    matches.some((a) => a.attributeSource.source_type === "sentry"),
  )
    ? "sentry"
    : "user";
  return hits.flatMap(({ dataset, matches }) => {
    const match = matches.find((a) => a.attributeSource.source_type === source);
    return match ? [{ dataset, match }] : [];
  });
}

/** The attribute from each dataset's list, merged. */
async function findListedAttribute(
  org: string,
  options: FetchAttributeViewOptions,
): Promise<BasicAttributeDetails | undefined> {
  const found = await findAttributeInEachDataset(org, options);
  const first = found[0];
  return first && { ...first.match, datasets: found.map((hit) => hit.dataset) };
}
