import { z } from "zod";
import { UserInputError } from "../../errors";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { structuredResult } from "../../internal/tool-helpers/results";
import {
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import type { ServerContext } from "../../types";

export const createDsnOutputSchema = z.object({
  dsn: z.object({
    id: z.string(),
    name: z.string(),
    dsn: z.string(),
  }),
});

type CreateDsnResult = {
  structuredContent: {
    dsn: {
      id: string;
      name: string;
      dsn: string;
    };
  };
};

type IdempotencyRecord = {
  fingerprint: string;
  result?: CreateDsnResult;
  pending?: Promise<CreateDsnResult>;
};

// Process-local. A restart drops these records, and Sentry has no idempotency
// key of its own for client-key creation.
const idempotencyRecords = new Map<string, IdempotencyRecord>();
const inflightCreates = new Map<string, Promise<CreateDsnResult>>();
const MAX_IDEMPOTENCY_RECORDS = 1000;

function remember(key: string, record: IdempotencyRecord) {
  idempotencyRecords.delete(key);
  idempotencyRecords.set(key, record);
  if (idempotencyRecords.size > MAX_IDEMPOTENCY_RECORDS) {
    const oldest = idempotencyRecords.keys().next().value;
    if (oldest !== undefined) {
      idempotencyRecords.delete(oldest);
    }
  }
}

function argumentFingerprint(params: {
  organizationSlug: string;
  regionUrl: string | null;
  projectSlug: string;
  name: string;
}): string {
  return JSON.stringify([
    params.organizationSlug,
    params.regionUrl,
    params.projectSlug,
    params.name,
  ]);
}

function callerScope(context: ServerContext, regionUrl: string | null): string {
  return JSON.stringify([
    context.accessToken,
    context.sentryHost ?? "",
    regionUrl,
  ]);
}

export default defineTool({
  name: "create_dsn",
  title: "Create DSN",
  access: ["project-management"], // Only available in project-management access
  requiredScopes: ["project:write"],
  description:
    "Create an additional DSN (client key) for an existing Sentry project, such as a separate production key. Returns the new key's ID, name, and DSN. create_project already provisions a DSN for a new project.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    projectSlug: ParamProjectSlug,
    name: z.string().trim().describe("Key name, such as `Production`."),
    idempotencyKey: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Optional key that makes a retry return the client key created by the first call with this value. Reusing it with different arguments is an error.",
      ),
  },
  undo: {
    irreversible: "No tool deletes a client key; update_dsn can deactivate it.",
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
  },
  outputSchema: createDsnOutputSchema,
  async handler(params, context: ServerContext) {
    const apiService = apiServiceFromContext(context, {
      regionUrl: params.regionUrl ?? undefined,
    });
    const organizationSlug = params.organizationSlug;

    setTargetTagsAndAttributes(params);

    const create = async (): Promise<CreateDsnResult> => {
      const clientKey = await apiService.createClientKey({
        organizationSlug,
        projectSlug: params.projectSlug,
        name: params.name,
      });
      return structuredResult({
        dsn: {
          id: String(clientKey.id),
          name: clientKey.name,
          dsn: clientKey.dsn.public,
        },
      });
    };

    const fingerprint = argumentFingerprint(params);
    const scope = callerScope(context, params.regionUrl);

    if (params.idempotencyKey !== undefined) {
      const recordKey = JSON.stringify([scope, params.idempotencyKey]);
      const existing = idempotencyRecords.get(recordKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          // oxlint-disable-next-line toolkit/no-handler-input-checks -- mismatch is against an earlier call with this idempotencyKey, which the schema cannot see
          throw new UserInputError(
            "idempotencyKey was already used with different arguments.",
          );
        }
        if (existing.result) {
          return existing.result;
        }
        if (existing.pending) {
          return await existing.pending;
        }
      }

      const pending = create();
      remember(recordKey, { fingerprint, pending });
      try {
        const result = await pending;
        remember(recordKey, { fingerprint, result });
        return result;
      } catch (error) {
        idempotencyRecords.delete(recordKey);
        throw error;
      }
    }

    // Without an idempotency key, only collapse calls that are still in flight.
    // A later call with the same arguments is a new request and creates another key.
    const inflightKey = JSON.stringify([scope, fingerprint]);
    const inflight = inflightCreates.get(inflightKey);
    if (inflight) {
      return await inflight;
    }
    const pending = create();
    inflightCreates.set(inflightKey, pending);
    try {
      return await pending;
    } finally {
      inflightCreates.delete(inflightKey);
    }
  },
});
