// https://docs.sentry.io/api/permissions/
export const SCOPES = {
  "org:read": "Read organization data",
  "project:write": "Write project data",
  "team:write": "Write team data",
  "event:write": "Write event data",
  "alerts:write": "Write alert rules",
  "dashboard:read": "Read dashboards",
  "dashboard:write": "Write dashboards",
};

/**
 * Scopes that only experimental tools use. The hosted server asks Sentry for
 * them only on `?experimental=1` connections. Move a scope to
 * {@link SCOPES} when its tools leave experimental mode.
 */
export const EXPERIMENTAL_SCOPES = {
  "inbox:read": "Read your personal Inbox",
  "inbox:write": "Mark and remove items in your personal Inbox",
};
