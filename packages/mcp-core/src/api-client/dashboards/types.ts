/**
 * Dashboard types for the API client. Response types come from the Zod
 * schemas in `../schema`; write types describe the request bodies the
 * dashboard endpoints accept.
 */
import type { z } from "zod";
import type {
  DashboardListItemSchema,
  DashboardSchema,
  DashboardWidgetSchema,
} from "../schema";

export type Dashboard = z.infer<typeof DashboardSchema>;
export type DashboardListItem = z.infer<typeof DashboardListItemSchema>;
export type DashboardWidget = z.infer<typeof DashboardWidgetSchema>;

/** A widget query as the dashboard write endpoints accept it. */
export type DashboardWidgetQueryWrite = {
  id?: string;
  name?: string;
  fields?: string[];
  fieldAliases?: string[];
  aggregates?: string[];
  columns?: string[];
  conditions?: string;
  orderby?: string;
};

/**
 * A widget as the dashboard write endpoints accept it. On update, a widget
 * with an `id` keeps every field it omits, and one without an `id` is created.
 */
export type DashboardWidgetWrite = {
  id?: string;
  title?: string;
  description?: string | null;
  displayType?: string;
  widgetType?: string;
  limit?: number | null;
  layout?: { x: number; y: number; w: number; h: number; minH: number };
  queries?: DashboardWidgetQueryWrite[];
};

/** Body of a dashboard create or full update; omitted filters stay unchanged. */
export type DashboardWrite = {
  title: string;
  widgets: DashboardWidgetWrite[];
  projects?: number[];
  environment?: string[];
  period?: string;
  /** Labels the saved revision as an agent edit. Update only. */
  revisionSource?: "edit-with-agent";
};
