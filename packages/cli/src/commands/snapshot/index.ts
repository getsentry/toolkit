/**
 * `sentry snapshot` — manage and compare preprod snapshot images.
 *
 * Exposes `list`, `upload`, `download`, and `diff`.
 */

import { buildRouteMap } from "../../lib/route-map.js";
import { topLevelBrief } from "../../top-level-briefs.js";
import { diffCommand } from "./diff.js";
import { downloadCommand } from "./download.js";
import { listCommand } from "./list.js";
import { uploadCommand } from "./upload.js";

export const snapshotRoute = buildRouteMap({
  routes: {
    diff: diffCommand,
    download: downloadCommand,
    list: listCommand,
    upload: uploadCommand,
  },
  docs: {
    brief: topLevelBrief("snapshot"),
  },
});
