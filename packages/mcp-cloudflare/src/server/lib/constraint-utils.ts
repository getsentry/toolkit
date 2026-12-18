import type { Constraints } from "@sentry/mcp-core/types";
import {
  SentryApiService,
  ApiError,
  getUpstreamAccessDenial,
  isUpstreamTokenRejected,
} from "@sentry/mcp-core/api-client";
import {
  ConstraintLookupTimeoutError,
  lookupConstraints,
} from "@sentry/mcp-core/constraint-lookup";
import { logIssue, logWarn } from "@sentry/mcp-core/telem/logging";

// Timeout for fetching project capabilities (5 seconds)
const CAPABILITIES_TIMEOUT_MS = 5000;

// Cache configuration
const CACHE_TTL_SECONDS = 900; // 15 minutes
const PROJECT_TIMEOUT_CACHE_TTL_SECONDS = 60;
const CACHE_KEY_VERSION = "v1";

/**
 * `ProjectCapabilities | null`, derived from `Constraints` instead of written
 * as a union: root lint runs before `@sentry/mcp-core` is built, and an
 * unresolved type in a union trips `no-redundant-type-constituents`.
 */
type NullableProjectCapabilities = Exclude<
  Constraints["projectCapabilities"],
  undefined
>;

/**
 * Cached constraints data stored in KV.
 */
export type CachedConstraints = {
  regionUrl: string | null;
  /**
   * The project's slug as Sentry returned it, so a numeric project ID in the
   * URL becomes the slug tools compare against. Null or absent for org-only
   * entries, a project verification timeout, and entries written before it.
   */
  projectSlug?: string | null;
  /** Null for org-only entries or a project verification timeout. */
  projectCapabilities: NullableProjectCapabilities;
  cachedAt: number;
};

/**
 * Options for caching constraints verification results.
 */
export type CacheOptions = {
  kv: KVNamespace;
  userId: string;
  waitUntil: (promise: Promise<void>) => void;
};

/**
 * Build a cache key for constraints verification.
 * Format: caps:v1:{userId}:{sentryHost}:{organizationSlug}:{scopeKey}
 * scopeKey is "org" for org-only entries or "project:{slug}" for project-scoped entries.
 * Timeouts use a separate timeout:{cacheKey} so late writes cannot overwrite verified data.
 */
function buildCacheKey(
  userId: string,
  sentryHost: string,
  organizationSlug: string,
  projectSlug: string | null | undefined,
): string {
  const normalizedProjectSlug = projectSlug?.trim();
  const scopeKey = normalizedProjectSlug
    ? `project:${normalizedProjectSlug}`
    : "org";
  return `caps:${CACHE_KEY_VERSION}:${userId}:${sentryHost}:${organizationSlug}:${scopeKey}`;
}

/**
 * Attempt to retrieve cached constraints from KV.
 * Returns null on cache miss or any error (fail-open).
 */
async function getCachedConstraints(
  kv: KVNamespace,
  key: string,
): Promise<CachedConstraints | null> {
  try {
    return await kv.get<CachedConstraints>(key, "json");
  } catch (error) {
    logWarn("Failed to read constraints cache", {
      loggerScope: ["cloudflare", "constraint-utils"],
      extra: { key, error: String(error) },
    });
    return null;
  }
}

/**
 * Store constraints in KV cache.
 * Registered with waitUntil by the caller; write errors do not fail requests.
 */
async function setCachedConstraints(
  kv: KVNamespace,
  key: string,
  data: CachedConstraints,
  ttlSeconds: number,
): Promise<void> {
  try {
    await kv.put(key, JSON.stringify(data), {
      expirationTtl: ttlSeconds,
    });
  } catch (error) {
    logWarn("Failed to write constraints cache", {
      loggerScope: ["cloudflare", "constraint-utils"],
      extra: { key, error: String(error) },
    });
  }
}

/**
 * The status to answer an upstream API error with. A 401 for a token Sentry
 * accepted (2FA required, member disabled) becomes a 403: the MCP client must
 * not treat it as an invalid token and re-authorize, since a new token gets
 * the same answer (RFC 6750 §3.1, MCP authorization "Error Handling").
 */
function upstreamFailure(error: ApiError): {
  status: number | undefined;
  message: string;
  upstreamTokenRejected?: true;
} {
  const denial = getUpstreamAccessDenial(error);
  if (denial) {
    return {
      status: 403,
      message: `Sentry denied access (${denial.code}): ${denial.detailMessage || denial.message}`,
    };
  }
  return {
    status: error.status,
    message: error.message,
    ...(isUpstreamTokenRejected(error) && { upstreamTokenRejected: true }),
  };
}

/**
 * Verify that provided org/project constraints exist and the user has access
 * by querying Sentry's API using the provided OAuth access token.
 *
 * Cache verified constraints for 15 minutes and project timeouts for 60 seconds
 * to reduce repeated request delays while periodically retrying verification.
 */
export async function verifyConstraintsAccess(
  { organizationSlug, projectSlug }: Constraints,
  {
    accessToken,
    sentryHost = "sentry.io",
    cache,
  }: {
    accessToken: string | undefined | null;
    sentryHost?: string;
    cache?: CacheOptions;
  },
): Promise<
  | {
      ok: true;
      constraints: Constraints;
    }
  | {
      ok: false;
      // Forwarded from ApiError.status and logIssue(), which may be
      // undefined; callers treat that as absent.
      status?: number | undefined;
      message: string;
      eventId?: string | undefined;
      // Sentry rejected the access token itself, so the grant behind it is
      // dead and the client must re-authorize.
      upstreamTokenRejected?: boolean;
    }
> {
  if (!organizationSlug) {
    // No constraints specified, nothing to verify
    return {
      ok: true,
      constraints: {
        organizationSlug: null,
        projectSlug: null,
        regionUrl: null,
      },
    };
  }

  if (!accessToken) {
    return {
      ok: false,
      status: 401,
      message: "Missing access token for constraint verification",
    };
  }

  // Check KV cache when available (org-only and org+project keys).
  // Cache key includes userId to ensure per-user isolation.
  let cacheKey: string | null = null;
  if (cache) {
    cacheKey = buildCacheKey(
      cache.userId,
      sentryHost,
      organizationSlug,
      projectSlug,
    );
    const cached =
      (await getCachedConstraints(cache.kv, cacheKey)) ??
      (projectSlug
        ? await getCachedConstraints(cache.kv, `timeout:${cacheKey}`)
        : null);
    if (cached) {
      return {
        ok: true,
        constraints: {
          organizationSlug,
          projectSlug: cached.projectSlug ?? (projectSlug || null),
          regionUrl: cached.regionUrl,
          projectCapabilities: cached.projectCapabilities,
        },
      };
    }
  }

  // Use shared API client for consistent behavior and error handling
  const api = new SentryApiService({ accessToken, host: sentryHost });

  const { organization, regionUrl, project } = await lookupConstraints(
    api,
    { organizationSlug, projectSlug: projectSlug ?? null },
    {
      // The region URL's host as given; an invalid URL fails as a 502.
      projectHost: (regionUrl) =>
        regionUrl ? new URL(regionUrl).host : undefined,
      // Only the project lookup has a time limit, to avoid blocking on slow
      // API responses.
      projectTimeoutMs: CAPABILITIES_TIMEOUT_MS,
      // Only `links.regionUrl` is used; skip serializing every project and
      // team in the organization.
      detailed: false,
    },
  );

  if (organization.status !== "ok") {
    const { error } = organization;
    if (error instanceof ApiError) {
      if (error.status === 404) {
        return {
          ok: false,
          status: 404,
          message: `Organization '${organizationSlug}' not found`,
        };
      }
      return { ok: false, ...upstreamFailure(error) };
    }
    const eventId = logIssue(error);
    return {
      ok: false,
      status: 502,
      message: "Failed to verify organization",
      eventId,
    };
  }

  // Verify project access if specified
  let projectCapabilities: NullableProjectCapabilities = null;
  // The URL may name the project by numeric ID. Tools compare the constraint
  // with each resource's `project.slug`, so carry the slug Sentry returned.
  let verifiedProjectSlug: string | null = null;
  if (project?.status === "ok") {
    verifiedProjectSlug = project.value.slug;
    // Extract capability flags from project response
    // If fields are missing, === true comparison safely defaults to false
    projectCapabilities = {
      profiles: project.value.hasProfiles === true,
      replays: project.value.hasReplays === true,
      logs: project.value.hasLogs === true,
      traces: project.value.firstTransactionEvent === true,
    };
  } else if (project) {
    const { error } = project;
    if (error instanceof ConstraintLookupTimeoutError) {
      // Fail open with unknown capabilities: tools still need the user's
      // token to read project data. A slow Sentry API is not an MCP fault,
      // so log a warning instead of creating an issue.
      logWarn("Project verification timed out", {
        loggerScope: ["cloudflare", "constraint-utils"],
        extra: {
          organizationSlug,
          projectSlug,
          regionUrl,
          timeoutMs: CAPABILITIES_TIMEOUT_MS,
        },
      });
    } else if (error instanceof ApiError) {
      // API errors (404, 401, 403, etc.) should fail verification
      if (error.status === 404) {
        return {
          ok: false,
          status: 404,
          message: `Project '${projectSlug}' not found in organization '${organizationSlug}'`,
        };
      }
      return { ok: false, ...upstreamFailure(error) };
    } else {
      const eventId = logIssue(error);
      return {
        ok: false,
        status: 502,
        message: "Failed to verify project",
        eventId,
      };
    }
  }

  if (cache && cacheKey) {
    const isProjectTimeout =
      Boolean(projectSlug) && projectCapabilities === null;
    cache.waitUntil(
      setCachedConstraints(
        cache.kv,
        isProjectTimeout ? `timeout:${cacheKey}` : cacheKey,
        {
          regionUrl: regionUrl || null,
          projectSlug: verifiedProjectSlug,
          projectCapabilities,
          cachedAt: Date.now(),
        },
        isProjectTimeout
          ? PROJECT_TIMEOUT_CACHE_TTL_SECONDS
          : CACHE_TTL_SECONDS,
      ),
    );
  }

  return {
    ok: true,
    constraints: {
      organizationSlug,
      projectSlug: verifiedProjectSlug ?? (projectSlug || null),
      regionUrl: regionUrl || null,
      projectCapabilities,
    },
  };
}
