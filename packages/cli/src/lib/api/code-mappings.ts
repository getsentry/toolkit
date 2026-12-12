/**
 * Code Mappings Bulk Upload API
 *
 * Uploads code mappings (stack trace root → source code root) via the
 * bulk code-mappings endpoint. Code mappings enable source context,
 * suspect commits, and stack trace linking in Sentry.
 *
 * Endpoint: `POST /api/0/organizations/{org}/code-mappings/bulk/`
 * Auth: requires `org:ci` scope.
 */

import { bulkUpsertOrganizationCodeMappings } from "@sentry/api";
import {
  array,
  type InferOutput,
  minLength,
  nullish,
  number,
  object,
  pipe,
  string,
} from "valibot";

import { mapBounded } from "../fan-out.js";
import { logger } from "../logger.js";
import { omitUndefined } from "../omit-undefined.js";
import {
  getOrgSdkConfig,
  ORG_FANOUT_CONCURRENCY,
  unwrapValidatedResult,
} from "./infrastructure.js";

const log = logger.withTag("api.code-mappings");

// Schemas

/** A single code mapping entry. */
export const CodeMappingSchema = object({
  stackRoot: pipe(string(), minLength(1)),
  sourceRoot: pipe(string(), minLength(1)),
});

export type CodeMapping = InferOutput<typeof CodeMappingSchema>;

/** Per-mapping result from the server. */
const CodeMappingResultSchema = object({
  stackRoot: string(),
  sourceRoot: string(),
  status: string(),
  detail: nullish(string()),
});

/** Bulk upload response from the server. */
const BulkCodeMappingsResponseSchema = object({
  created: number(),
  updated: number(),
  errors: number(),
  mappings: array(CodeMappingResultSchema),
});

export type BulkCodeMappingsResponse = InferOutput<
  typeof BulkCodeMappingsResponseSchema
>;

export type CodeMappingResult = InferOutput<typeof CodeMappingResultSchema>;

// Constants

/** Maximum mappings per API request. */
const BATCH_SIZE = 300;

// Types

/** Options for {@link uploadCodeMappings}. */
export type CodeMappingsUploadOptions = {
  org: string;
  project: string;
  repository: string;
  /** Branch the mappings point at. Sentry infers it from the integration when omitted. */
  defaultBranch?: string | undefined;
  /** Repository provider, such as `github`, to find the repository by. */
  provider?: string | undefined;
  mappings: CodeMapping[];
};

/** Merged response across batches. */
export type MergedCodeMappingsResponse = {
  created: number;
  updated: number;
  errors: number;
  mappings: CodeMappingResult[];
};

// API Function

/**
 * Upload code mappings to Sentry via the bulk endpoint.
 *
 * Sends mappings in batches of 300, up to `ORG_FANOUT_CONCURRENCY` at a
 * time, and merges the per-batch responses in batch order.
 *
 * @param options - Upload configuration
 * @returns Merged response with created/updated/errors counts
 */
export async function uploadCodeMappings(
  options: CodeMappingsUploadOptions,
): Promise<MergedCodeMappingsResponse> {
  const { org, project, repository, defaultBranch, provider, mappings } =
    options;
  const config = getOrgSdkConfig();
  const endpoint = `organizations/${org}/code-mappings/bulk/`;

  const batches: CodeMapping[][] = [];
  for (let i = 0; i < mappings.length; i += BATCH_SIZE) {
    batches.push(mappings.slice(i, i + BATCH_SIZE));
  }

  const responses = await mapBounded(
    batches,
    async (batch, index) => {
      if (batches.length > 1) {
        log.debug(
          `Uploading batch ${index + 1}/${batches.length} (${batch.length} mappings)`,
        );
      }
      const result = await bulkUpsertOrganizationCodeMappings({
        ...config,
        path: { organization_id_or_slug: org },
        body: {
          ...omitUndefined({ provider, default_branch: defaultBranch }),
          project,
          repository,
          mappings: batch.map((mapping) => ({
            stack_root: mapping.stackRoot,
            source_root: mapping.sourceRoot,
          })),
        },
      });
      return unwrapValidatedResult(
        result,
        "Failed to upload code mappings",
        BulkCodeMappingsResponseSchema,
        endpoint,
      );
    },
    ORG_FANOUT_CONCURRENCY,
  );

  const merged: MergedCodeMappingsResponse = {
    created: 0,
    updated: 0,
    errors: 0,
    mappings: [],
  };
  for (const data of responses) {
    merged.created += data.created;
    merged.updated += data.updated;
    merged.errors += data.errors;
    merged.mappings.push(...data.mappings);
  }

  return merged;
}
