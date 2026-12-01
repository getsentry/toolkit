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
  listTraceItemAttributes,
} from "./api-client.js";

/** Datasets the details endpoint merges by default. */
export const ATTRIBUTE_DATASETS = [
  "spans",
  "logs",
  "tracemetrics",
] as const satisfies readonly TraceItemAttributeDataset[];

/** Substring matches to scan per dataset for the exact name. */
const LIST_SCAN_LIMIT = 500;

/** An attribute from the list endpoint, with every dataset it was found in. */
export type BasicAttributeDetails = TraceItemAttributeDefinition & {
  datasets: TraceItemAttributeDataset[];
};

/** Full details from the details endpoint, or basic ones from the list. */
export type AttributeView =
  | { details: "full"; attribute: TraceItemAttributeDetails }
  | { details: "basic"; attribute: BasicAttributeDetails };

/**
 * Fetch an attribute's detailed view, or its basic view from the attributes
 * list when the details endpoint doesn't return one.
 *
 * @returns The attribute, or `undefined` when the list doesn't have it
 */
export async function fetchAttributeView(
  org: string,
  options: GetTraceItemAttributeDetailsOptions,
): Promise<AttributeView | undefined> {
  const details = await getTraceItemAttributeDetails(org, options);
  if (details) {
    return { details: "full", attribute: details };
  }
  const attribute = await findListedAttribute(org, options);
  return attribute && { details: "basic", attribute };
}

/**
 * Find the attribute in each dataset's list and merge the hits. Like the
 * details endpoint, prefers the `sentry` source when both exist.
 */
async function findListedAttribute(
  org: string,
  options: GetTraceItemAttributeDetailsOptions,
): Promise<BasicAttributeDetails | undefined> {
  const { attributeName, attributeType } = options;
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
        const matches = data.filter((a) => a.name === attributeName);
        return { dataset, matches };
      },
    ),
  );
  const source = hits.some(({ matches }) =>
    matches.some((a) => a.attributeSource.source_type === "sentry"),
  )
    ? "sentry"
    : "user";
  const found = hits.flatMap(({ dataset, matches }) => {
    const match = matches.find((a) => a.attributeSource.source_type === source);
    return match ? [{ dataset, match }] : [];
  });
  const first = found[0];
  return first && { ...first.match, datasets: found.map((hit) => hit.dataset) };
}
