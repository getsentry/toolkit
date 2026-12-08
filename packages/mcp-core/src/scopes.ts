// https://docs.sentry.io/api/permissions/
export const SCOPES = {
  "org:read": "Read organization data",
  "project:write": "Write project data",
  "team:write": "Write team data",
  "event:write": "Write event data",
  "alerts:write": "Write alert rules",
  // Sentry's granular scopes: inbox:write does not grant inbox:read.
  "inbox:read": "Read your personal Inbox",
  "inbox:write": "Mark and remove items in your personal Inbox",
};
