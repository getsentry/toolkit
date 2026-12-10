import { buildRouteMap } from "../../../lib/route-map.js";
import { downloadCommand } from "./download.js";
import { listCommand } from "./list.js";

export const attachmentRoute = buildRouteMap({
  routes: {
    list: listCommand,
    download: downloadCommand,
  },
  docs: {
    brief: "List and download event attachments",
    fullDescription:
      "List the files attached to an event, such as screenshots and " +
      "minidumps, and download them.\n\n" +
      "Commands:\n" +
      "  list      List an event's attachments\n" +
      "  download  Download an event attachment",
    hideRoute: {},
  },
});
