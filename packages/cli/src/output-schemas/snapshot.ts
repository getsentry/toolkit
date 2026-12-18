/**
 * Output schemas of the `sentry snapshot` commands.
 */

import { vListOrganizationPreprodArtifactSnapshotsResponse } from "@sentry/api/valibot";

/** A snapshot in `snapshot list`, as the API returns it. */
export const SnapshotListItemSchema =
  vListOrganizationPreprodArtifactSnapshotsResponse.item;
