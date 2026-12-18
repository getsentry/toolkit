/**
 * Output schemas of the `sentry status` commands.
 */

import {
  array,
  description,
  object,
  picklist,
  pipe,
  readonly,
  string,
} from "valibot";

/** `status show`: Sentry's public status page. */
export const StatusShowOutputSchema = object({
  indicator: pipe(
    picklist(["none", "minor", "major", "critical", "maintenance"]),
    description("Overall status: none, minor, major, critical or maintenance"),
  ),
  description: pipe(string(), description("Overall status, in words")),
  url: pipe(string(), description("Status page URL")),
  components: pipe(
    array(
      object({
        name: string(),
        status: picklist([
          "operational",
          "degraded_performance",
          "partial_outage",
          "major_outage",
          "under_maintenance",
        ]),
      }),
    ),
    readonly(),
    description("Each service and its status"),
  ),
  incidents: pipe(
    array(
      object({
        name: string(),
        status: string(),
        impact: string(),
        shortlink: string(),
      }),
    ),
    readonly(),
    description("Unresolved incidents: name, status, impact and link"),
  ),
});
