import { buildRouteMap } from "../../../lib/route-map.js";
import { downloadCommand } from "./download.js";
import { listCommand } from "./list.js";
import { viewCommand } from "./view.js";

export const attachmentRoute = buildRouteMap({
  routes: {
    list: listCommand,
    view: viewCommand,
    download: downloadCommand,
  },
  docs: {
    brief: "List, view and download event attachments",
    fullDescription:
      "List the files attached to an event, such as screenshots and " +
      "minidumps, show them in the terminal, and download them.\n\n" +
      "Commands:\n" +
      "  list      List an event's attachments\n" +
      "  view      Show an event attachment in the terminal\n" +
      "  download  Download an event attachment",
    hideRoute: {},
  },
});
