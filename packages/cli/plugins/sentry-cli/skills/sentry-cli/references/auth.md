---
name: sentry-cli-auth
version: 4.10.0-dev.0
description: Authenticate with Sentry
requires:
  bins: ["sentry"]
  auth: true
---

# Auth Commands

Authenticate with Sentry

### `sentry auth list`

List stored accounts

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Account ID |
| `active` | boolean | Whether commands use this account |
| `host` | string | Sentry server URL |
| `userId` | string | User ID |
| `email` | string | User email |
| `username` | string | Username |
| `name` | string | User display name |
| `usable` | boolean | Whether the credential can still be used or refreshed |
| `expiresAt` | number | Token expiry (Unix milliseconds) |
| `envVar` | string | Env var providing the token, if not stored |

**Examples:**

```bash
# Show stored accounts (* marks the active one)
sentry auth list
```

### `sentry auth login [<email>]`

Authenticate with Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<email>]` | Email of the account to add or log in to again (&lt;email&gt;:&lt;server&gt; also sets --url); the login is refused if you approve it as someone else |

**Flags:**
- `--token <value> - Authenticate using an API token instead of OAuth`
- `--timeout <value> - Timeout for OAuth flow in seconds - (default: "900")`
- `--force - Replace the stored login for this server without prompting, instead of adding another account`
- `--url <value> - Sentry instance URL to authenticate against (e.g. https://sentry.example.com). Required for self-hosted; defaults to SaaS (https://sentry.io).`
- `--read-only - Request only read-only OAuth scopes (project:read, org:read, event:read, member:read, team:read). Useful for handing tokens to AI agents or CI jobs that should not be able to mutate Sentry state.`
- `-s, --scope <value>... - Request specific OAuth scopes (repeatable, comma-separated). E.g. --scope project:read --scope org:read. Overrides the default scope set.`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `method` | string | How you logged in: oauth, or a pasted token |
| `user` | object | Logged-in user |
| `configPath` | string | Path to the stored credentials |
| `expiresIn` | number | Token lifetime in seconds, if known |
| `refreshEnabled` | boolean | Whether the token refreshes automatically |

**Examples:**

```bash
# Log in with OAuth (device flow)
sentry auth login

# Log in with an API token
sentry auth login --token YOUR_SENTRY_API_TOKEN

# Request only read-only scopes
sentry auth login --read-only

# Request specific scopes (repeatable or comma-separated)
sentry auth login --scope project:read --scope org:read

# Log in to a self-hosted instance
sentry auth login --url https://sentry.example.com

# Log in to a self-hosted instance with a token
sentry auth login --token YOUR_TOKEN --url https://sentry.example.com

# Add (or log in again to) a specific account without prompting
sentry auth login jane@example.com

# Add an account on a specific server
sentry auth login jane@example.com --url https://sentry.example.com

# Same as --url, using the account notation
sentry auth login jane@example.com:sentry.example.com
```

### `sentry auth bootstrap`

Authenticate using a one-time setup code

**Flags:**
- `--force - Replace the stored login`
- `--url <value> - Explicit issuing Sentry instance URL`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `method` | string |  |
| `configPath` | string | Path to the stored CLI credentials |
| `user` | object |  |
| `expiresIn` | number |  |
| `refreshEnabled` | boolean |  |

### `sentry auth logout <account...>`

Log out of Sentry

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<account...>` | Accounts to log out of (email, username, user ID, or account ID; comma-separated), or 'all' |

**Flags:**
- `--url <value> - Only match accounts on this server (disambiguates the same email on several servers)`

**JSON Fields** (use `--json --fields` to select specific fields):

`name[].field` rows are fields of each item in the `name` array; select one with `--fields name.field`.

| Field | Type | Description |
|-------|------|-------------|
| `loggedOut` | boolean | Whether credentials were removed |
| `message` | string | Why nothing was removed |
| `configPath` | string | Path the credentials were stored in |
| `removed` | array | Accounts removed |
| `removed[].id` | string | Account ID |
| `removed[].active` | boolean | Whether commands use this account |
| `removed[].host` | string | Sentry server URL |
| `removed[].userId` | string | User ID |
| `removed[].email` | string | User email |
| `removed[].username` | string | Username |
| `removed[].name` | string | User display name |
| `removed[].usable` | boolean | Whether the credential can still be used or refreshed |
| `removed[].expiresAt` | number | Token expiry (Unix milliseconds) |
| `removed[].envVar` | string | Env var providing the token, if not stored |
| `activeAccount` | object | Account in use afterwards, if any remain |
| `all` | boolean | Set when all was given |

**Examples:**

```bash
# Log out of the active account (the most recently used other account becomes active)
sentry auth logout

# Log out of a specific account
sentry auth logout jane@example.com

# Log out of several accounts (space- or comma-separated)
sentry auth logout jane@example.com,jane@personal.dev

# Pick the account on one server when the same email is stored twice
sentry auth logout jane@example.com --url https://sentry.example.com

# Log out of every stored account
sentry auth logout all
```

### `sentry auth refresh`

Refresh your OAuth access token

**Flags:**
- `--force - Force refresh even if the access token is still valid`
- `--read-only - Re-authenticate with read-only OAuth scopes (project:read, org:read, event:read, member:read, team:read)`
- `-s, --scope <value>... - Re-authenticate with specific OAuth scopes (repeatable, comma-separated). E.g. --scope project:read --scope org:read`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `success` | boolean | Whether the command succeeded |
| `refreshed` | boolean | Whether a new token was issued |
| `message` | string | What happened |
| `expiresIn` | number | Seconds until the token expires |
| `expiresAt` | string | When the token expires (ISO 8601) |

**Examples:**

```bash
# Refresh the OAuth access token when it is close to expiring
sentry auth refresh

# Refresh even if the token is still valid
sentry auth refresh --force

# Re-authenticate with specific scopes
sentry auth refresh --scope project:read --scope org:read

# Re-authenticate with read-only scopes
sentry auth refresh --read-only

# Output the refresh result as JSON
sentry auth refresh --json
```

### `sentry auth signup start [<email>]`

Start a signup

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<email>]` | Email for the new account (default: git config user.email) |

**Flags:**
- `--name <value> - Your name`
- `--org <value> - Name of the organization to create`
- `--region <value> - Where Sentry stores your data: us (United States) or de (European Union)`
- `--agree-terms - Agree to Sentry's Terms of Service and Privacy Policy`
- `--force - Replace the stored login for this server`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `status` | string | code_sent: Sentry emailed a code that finishes the signup. signed_up: the account exists and the CLI is logged in |
| `email` | string | Email of the new account |
| `codeExpiresAt` | string | When the emailed code stops working (ISO 8601) |
| `account` | object |  |

**Examples:**

```bash
# Sign up, answering questions
sentry auth signup

# Sign up without prompts (for agents), then finish with the emailed code
sentry auth signup jane@example.com --name "Jane Doe" --org Acme --region us --agree-terms --json
sentry auth signup verify AB12CD34 --json
```

### `sentry auth signup verify <code>`

Finish a signup with the emailed code

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<code>` | Code from the email |

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `status` | string | code_sent: Sentry emailed a code that finishes the signup. signed_up: the account exists and the CLI is logged in |
| `email` | string | Email of the new account |
| `codeExpiresAt` | string | When the emailed code stops working (ISO 8601) |
| `account` | object |  |

**Examples:**

```bash
# Finish signing up
sentry auth signup verify AB12CD34
```

### `sentry auth status`

View authentication status

**Flags:**
- `--show-token - Show the stored token (masked by default)`
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `authenticated` | boolean | Whether you are logged in |
| `source` | string | Credential source: oauth, or env:<VARIABLE> |
| `configPath` | string | Path to the stored credentials (stored credentials only) |
| `user` | object | Logged-in user |
| `host` | string | Server of the active stored account |
| `accounts` | number | Number of stored accounts |
| `token` | object | The token in use |
| `scopes` | array | Scopes the API grants the token |
| `defaults` | object | Default organization and project |
| `verification` | object | Result of checking the credentials against the API |
| `envToken` | object | Token from SENTRY_AUTH_TOKEN or SENTRY_TOKEN, when set |

**Examples:**

```bash
# Check authentication status
sentry auth status

# Include the raw token
sentry auth status --show-token
```

### `sentry auth switch [<account>]`

Switch the active account

**Arguments:**

| Argument | Description |
|----------|-------------|
| `[<account>]` | Email, username, user ID, or account ID to switch to |

**Flags:**
- `--url <value> - Only consider accounts on this server (disambiguates the same email on several servers)`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `switched` | boolean | False when the account was already active |
| `account` | object | The active account |

**Examples:**

```bash
# Pick the active account from a searchable list
sentry auth switch

# Switch to a specific account
sentry auth switch jane@example.com

# Pick the account on one server when the same email is stored twice
sentry auth switch jane@example.com --url https://sentry.example.com
```

### `sentry auth token`

Print the stored authentication token

**Examples:**

```bash
# Print the stored auth token
sentry auth token
```

### `sentry auth whoami`

Show the currently authenticated identity

**Flags:**
- `-f, --fresh - Bypass cache, re-detect projects, and fetch fresh data`

**JSON Fields** (use `--json --fields` to select specific fields):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | User ID |
| `email` | string \| null | Email |
| `username` | string \| null | Username |
| `name` | string \| null | Display name |
| `type` | string | Set for an organization auth token |
| `organization` | string | Organization of an organization auth token |
| `url` | string | Server of an organization auth token |
| `regionUrl` | string | Region URL of an organization auth token |

**Examples:**

```bash
# Show the current user
sentry auth whoami
```

All commands also support `--json`, `--fields`, `--help`, `--log-level`, and `--verbose` flags.
