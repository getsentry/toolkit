import {
  array,
  boolean,
  description,
  type InferOutput,
  literal,
  nullish,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";
import { AccountSummarySchema } from "./account.js";

/** Safe authentication result exposed to command output and field discovery. */
export const BootstrapResultSchema = object({
  method: literal("oauth"),
  configPath: pipe(string(), description("Path to the stored CLI credentials")),
  user: optional(
    object({
      id: optional(string()),
      name: optional(string()),
      email: optional(string()),
      username: optional(string()),
    }),
  ),
  expiresIn: optional(number()),
  refreshEnabled: boolean(),
});

/** Public result of successful setup-code authentication. */
export type BootstrapResult = InferOutput<typeof BootstrapResultSchema>;

/** The user behind a credential, as far as the CLI knows it. */
const UserIdentitySchema = object({
  id: optional(pipe(string(), description("User ID"))),
  name: optional(pipe(string(), description("Display name"))),
  email: optional(pipe(string(), description("Email"))),
  username: optional(pipe(string(), description("Username"))),
});

/** `auth login`. */
export const AuthLoginOutputSchema = object({
  method: pipe(
    picklist(["oauth", "token"]),
    description("How you logged in: oauth, or a pasted token"),
  ),
  user: pipe(optional(UserIdentitySchema), description("Logged-in user")),
  configPath: pipe(string(), description("Path to the stored credentials")),
  expiresIn: pipe(
    optional(number()),
    description("Token lifetime in seconds, if known"),
  ),
  refreshEnabled: pipe(
    optional(boolean()),
    description("Whether the token refreshes automatically"),
  ),
});

/** `auth logout`. */
export const AuthLogoutOutputSchema = object({
  loggedOut: pipe(boolean(), description("Whether credentials were removed")),
  message: pipe(optional(string()), description("Why nothing was removed")),
  configPath: pipe(
    optional(string()),
    description("Path the credentials were stored in"),
  ),
  removed: pipe(
    optional(array(AccountSummarySchema)),
    description("Accounts removed"),
  ),
  activeAccount: pipe(
    optional(AccountSummarySchema),
    description("Account in use afterwards, if any remain"),
  ),
  all: pipe(optional(boolean()), description("Set when all was given")),
});

/** `auth refresh`. */
export const AuthRefreshOutputSchema = object({
  success: pipe(boolean(), description("Whether the command succeeded")),
  refreshed: pipe(boolean(), description("Whether a new token was issued")),
  message: pipe(string(), description("What happened")),
  expiresIn: pipe(
    optional(number()),
    description("Seconds until the token expires"),
  ),
  expiresAt: pipe(
    optional(string()),
    description("When the token expires (ISO 8601)"),
  ),
});

/** `auth status`. */
export const AuthStatusOutputSchema = object({
  authenticated: pipe(boolean(), description("Whether you are logged in")),
  source: pipe(
    string(),
    description("Credential source: oauth, or env:<VARIABLE>"),
  ),
  configPath: pipe(
    optional(string()),
    description("Path to the stored credentials (stored credentials only)"),
  ),
  user: pipe(optional(UserIdentitySchema), description("Logged-in user")),
  host: pipe(
    optional(string()),
    description("Server of the active stored account"),
  ),
  accounts: pipe(optional(number()), description("Number of stored accounts")),
  token: pipe(
    optional(
      object({
        display: pipe(
          string(),
          description("The token, masked unless --show-token"),
        ),
        expiresAt: pipe(
          optional(number()),
          description("Expiry (Unix milliseconds)"),
        ),
        refreshEnabled: pipe(
          boolean(),
          description("Whether the token refreshes automatically"),
        ),
      }),
    ),
    description("The token in use"),
  ),
  scopes: pipe(
    optional(array(string())),
    description("Scopes the API grants the token"),
  ),
  defaults: pipe(
    optional(
      object({
        organization: optional(
          pipe(string(), description("Default organization")),
        ),
        project: optional(pipe(string(), description("Default project"))),
      }),
    ),
    description("Default organization and project"),
  ),
  verification: pipe(
    optional(
      object({
        success: pipe(boolean(), description("Whether the API accepted it")),
        organizations: pipe(
          optional(array(object({ name: string(), slug: string() }))),
          description("Organizations the token can access"),
        ),
        error: pipe(optional(string()), description("Why it failed")),
      }),
    ),
    description("Result of checking the credentials against the API"),
  ),
  envToken: pipe(
    optional(
      object({
        envVar: pipe(string(), description("Variable holding the token")),
        active: pipe(
          boolean(),
          description("Whether commands use it instead of stored credentials"),
        ),
        host: pipe(
          optional(string()),
          description("Server the token belongs to, when known"),
        ),
        user: pipe(
          optional(UserIdentitySchema),
          description("The token's user (not for organization tokens)"),
        ),
      }),
    ),
    description("Token from SENTRY_AUTH_TOKEN or SENTRY_TOKEN, when set"),
  ),
});

/** `auth switch`. */
export const AuthSwitchOutputSchema = object({
  switched: pipe(
    boolean(),
    description("False when the account was already active"),
  ),
  account: pipe(AccountSummarySchema, description("The active account")),
});

/**
 * `auth whoami`: the user, or for an organization auth token, the
 * organization it belongs to (with `type: "org-auth-token"`).
 */
export const AuthWhoamiOutputSchema = object({
  id: pipe(optional(string()), description("User ID")),
  email: pipe(optional(nullish(string())), description("Email")),
  username: pipe(optional(nullish(string())), description("Username")),
  name: pipe(optional(nullish(string())), description("Display name")),
  type: pipe(
    optional(literal("org-auth-token")),
    description("Set for an organization auth token"),
  ),
  organization: pipe(
    optional(string()),
    description("Organization of an organization auth token"),
  ),
  url: pipe(
    optional(string()),
    description("Server of an organization auth token"),
  ),
  regionUrl: pipe(
    optional(string()),
    description("Region URL of an organization auth token"),
  ),
});

/** `auth token`: the access token, as a JSON string. */
export const AuthTokenOutputSchema = pipe(
  string(),
  description("The access token"),
);
