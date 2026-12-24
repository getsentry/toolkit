import * as Sentry from "@sentry/cloudflare";
import { logWarn } from "@sentry/mcp-core/telem/logging";

/**
 * Measures how long sessions last before people sign in again.
 *
 * Each sign-in records when it started and its grant, per user and client
 * family. The next sign-in of the same user in the same family reports the
 * age of the previous one as `app.oauth.relogin_session_age` (seconds), and
 * whether its grant was still `live` (the client dropped working
 * credentials, or a second install signed in) or had `ended` (expired or
 * revoked). A grant lasts 30 days, like the Sentry tokens behind it, so
 * `ended` sign-ins well under 30 days point at sessions ending before they
 * should.
 */

// Long enough to see a full 30-day session and the sign-in after it.
const HISTORY_TTL_SECONDS = 90 * 24 * 60 * 60;

export const SESSION_PREVIOUS_GRANT_ATTRIBUTE =
  "app.access.previous_grant" as const;

type PreviousGrant = "none" | "live" | "ended";

interface SessionRecord {
  startedAt: number;
  grantId: string;
}

function historyKey(userId: string, clientFamily: string): string {
  return `session-history:${userId}:${clientFamily}`;
}

/** The grant ID in an authorization code (`userId:grantId:secret`). */
export function grantIdFromRedirect(redirectTo: string): string | undefined {
  try {
    const code = new URL(redirectTo).searchParams.get("code");
    const parts = code?.split(":");
    return parts?.length === 3 ? parts[1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reports the age of the user's previous session in this client family and
 * records the one that just started. Never throws: it only feeds telemetry.
 */
export async function recordSessionStart({
  kv,
  userId,
  grantId,
  clientFamily,
  attributes,
}: {
  kv: KVNamespace;
  userId: string;
  grantId: string;
  clientFamily: string;
  attributes: Record<string, string>;
}): Promise<void> {
  try {
    const key = historyKey(userId, clientFamily);
    const previous = await kv.get<SessionRecord>(key, { type: "json" });
    const now = Date.now();
    let previousGrant: PreviousGrant = "none";
    if (previous) {
      // The provider's grant record; KV drops it when the grant expires.
      const live =
        (await kv.get(`grant:${userId}:${previous.grantId}`)) !== null;
      previousGrant = live ? "live" : "ended";
      Sentry.metrics.distribution(
        "app.oauth.relogin_session_age",
        Math.max(0, Math.round((now - previous.startedAt) / 1000)),
        {
          unit: "second",
          attributes: {
            ...attributes,
            [SESSION_PREVIOUS_GRANT_ATTRIBUTE]: previousGrant,
          },
        },
      );
    }
    Sentry.metrics.count("app.oauth.session_started", 1, {
      attributes: {
        ...attributes,
        [SESSION_PREVIOUS_GRANT_ATTRIBUTE]: previousGrant,
      },
    });
    await kv.put(key, JSON.stringify({ startedAt: now, grantId }), {
      expirationTtl: HISTORY_TTL_SECONDS,
    });
  } catch (error) {
    logWarn("Failed to record the session start", {
      loggerScope: ["cloudflare", "oauth", "callback"],
      extra: {
        "app.client.family": clientFamily,
        "error.type": error instanceof Error ? error.name : typeof error,
      },
    });
  }
}
