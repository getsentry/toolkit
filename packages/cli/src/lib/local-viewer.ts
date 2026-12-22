/** `--web` for organization `@local`: the Sentry Local viewer. */

import { buildLocalUiUrl } from "../commands/local/ui.js";
import { getProject } from "./api-client.js";
import { openInBrowser } from "./browser.js";
import { ValidationError } from "./errors.js";
import {
  isLocalOrg,
  LOCAL_ORG,
  resolveLocalServerUrl,
} from "./local-server.js";

/**
 * Open the viewer on the session of a `@local/<session>` target.
 *
 * @param project - The session; the viewer has no page without one
 * @returns `false` when `org` isn't `@local`: its data is on Sentry, so the
 *   caller opens it there
 * @throws {ValidationError} When the target names no session
 */
export async function openLocalViewer(
  org: string,
  project: string | undefined,
): Promise<boolean> {
  if (!isLocalOrg(org)) {
    return false;
  }
  if (!project) {
    throw new ValidationError(
      `--web opens the Sentry Local viewer on one session. Name it in the target: ${LOCAL_ORG}/<session>/...`,
      "web",
    );
  }
  const daemon = await resolveLocalServerUrl();
  // The viewer selects a session by ID, which a session's project has as its ID.
  const { id } = await getProject(org, project);
  const stream = new URL(`/stream/${encodeURIComponent(id)}`, daemon);
  await openInBrowser(buildLocalUiUrl(stream.href), "session");
  return true;
}
