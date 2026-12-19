# Security

Authentication and security patterns for the Sentry MCP server and CLI.

## Remote HTTP Auth Model

The default remote HTTP deployment uses two separate authorization layers:

```
MCP Client → MCP OAuth (our server) → Sentry OAuth → Sentry API
```

This is not just "OAuth to Sentry, then proxy requests back." The Cloudflare
deployment issues its own MCP access token to the client, and that token wraps
the upstream Sentry credentials the server needs to make API calls.

There is also an explicit direct-token mode for trusted clients that already
manage an upstream Sentry API token:

```http
Authorization: Sentry-Bearer <sentry_api_token>
```

That mode bypasses MCP OAuth. The token is not stored, exchanged, refreshed, or
pre-validated by the worker; it is passed through as the upstream Sentry API
token for the request.

### Two Distinct Tokens

For OAuth-backed remote sessions, there are two distinct tokens:

1. **Upstream Sentry token**
   - Issued by Sentry's OAuth server
   - Stored inside the MCP grant props
   - Never sent directly to the MCP client
   - Used only by the MCP server when calling Sentry's REST API

2. **Downstream MCP token**
   - Issued by our OAuth provider (`@cloudflare/workers-oauth-provider`)
   - Sent to the MCP client
   - Used to authenticate requests to `/mcp`
   - Carries encrypted props such as the upstream Sentry token, granted skills, and optional org/project constraints

### End-to-End Flow

1. The MCP client registers with our OAuth provider and starts authorization.
2. We redirect the user to Sentry OAuth.
3. Sentry returns an authorization code to our `/oauth/callback`.
4. We exchange that code for a Sentry access token and refresh token.
5. Our consent screen shows the Sentry account and collects the MCP-side permissions for the session. The Sentry token stays sealed in the form until the user approves, cancels, or switches accounts, which restarts sign-in on Sentry with its account prompt.
6. On approval, we issue a downstream MCP token to the client and store the upstream Sentry credentials in its encrypted props.
7. On `/mcp` requests, the worker validates the downstream MCP token, reconstructs `ServerContext`, and uses the upstream Sentry token to call Sentry APIs.

## Permission Model

The important design point is that the upstream token and downstream token do
not mean the same thing.

### Upstream Sentry Scopes

When we redirect to Sentry OAuth, we always request the shared Sentry scope set
defined in `packages/mcp-core/src/scopes.ts`:

```text
org:read project:write team:write event:write alerts:write dashboard:read dashboard:write saved_query:read saved_query:write
```

We ask Sentry for this broader shared token because:

1. Sentry OAuth scopes are coarse compared to our MCP capability model.
2. A single upstream token must support every tool that could be enabled for the granted MCP skills.
3. The worker reuses the same upstream token across later MCP token refreshes and MCP requests for that grant.

This token is therefore a server-side capability token for talking to Sentry,
not the final permission boundary presented to the MCP client.

### Adding a Sentry Scope

The scopes we ask Sentry for by default are one fixed set per surface:

- Remote MCP: `SCOPES` in `packages/mcp-core/src/scopes.ts`.
- CLI login: `OAUTH_SCOPES` and `OAUTH_OPTIONAL_SCOPES` in
  `packages/cli/src/lib/oauth.ts`.

A new scope in these sets costs users: Sentry shows its consent screen again
the next time each user authorizes remote MCP, and a new `OAUTH_SCOPES` entry makes every CLI
login stale, so it is re-authorized on upgrade (getsentry/toolkit#2567 undid
that for `user_preference:*`). Older self-hosted Sentry also rejects a login
that asks for a scope it doesn't know. So:

1. A feature needs no toolkit change before launch. `sentry auth login
   --scope` and `sentry auth refresh --scope` request any scope, with a
   warning when the CLI doesn't know it, and `sentry mcp --experimental` uses
   that login. The CLI's `SENTRY_SCOPES` comes from `@sentry/api`, so once
   Sentry's list has the scope, the next `@sentry/api` bump adds completion,
   drops the warning, and lets 403 hints name it. An MCP tool can name the
   command in its own 403: `sentry mcp` sets `loginWithScopesCommand` on the
   server context for a stored login (see `withInboxErrors`).
2. Add it to a default set only when the feature that needs it launches.
3. Do not add a second scope set, or pick scopes per connection from
   experimental mode, the resource URL, or skills. `authorize.test.ts` checks
   that the remote server asks for exactly `SCOPES` on every connection.

### Downstream MCP Restrictions

The final token returned to the MCP client is more restrictive in practice. It
captures three separate kinds of restriction:

1. **OAuth scope requested by the MCP client**
   - Stored as `scope` on the MCP grant/token props
   - Represents the downstream OAuth grant made to the MCP client
   - Useful as part of the wrapper-token contract even though runtime tool authorization is primarily skill-based today

2. **Granted MCP skills**
   - Stored as `grantedSkills`
   - This is the primary authorization mechanism for tool exposure in `mcp-core`
   - Tools are registered only when their skill set is enabled

3. **Optional resource constraints**
   - Derived from the OAuth `resource` parameter for `/mcp`, `/mcp/:org`, or `/mcp/:org/:project`
   - Stored as `constraintOrganizationSlug` and `constraintProjectSlug`
   - Enforced on every request so a token minted for one scoped MCP URL cannot be reused against a broader path

### What Actually Enforces Access

Today, runtime authorization for remote HTTP sessions is driven primarily by:

- `grantedSkills` for which tools the session can access
- path constraints for which org/project the session can access, except that
  trace and span lookups (`get_trace_details`, `get_span_details`, and trace or
  span resources in `get_sentry_resource`) are org-scoped: Sentry's
  organization trace endpoint ignores project filters because a distributed
  trace can span any project in the organization, so a project-scoped session
  can receive spans from other projects the user can access
- Sentry's own upstream bearer-token checks for whether the user can perform the underlying API operation

`grantedScopes` still exists on tokens for backward compatibility with older
clients, but it is transitional. Skills are the primary authorization model.
Note that `grantedScopes` is derived from the selected skills, not from what
Sentry granted. The scopes Sentry actually granted on the upstream token (from
the `scope` field of Sentry's token response) are stored separately as
`upstreamScopes`. Grants created before `upstreamScopes` existed do not have it.

Direct `Sentry-Bearer` sessions default to all active skills and can be narrowed
with `skills` or `disable-skills` query parameters. They do not get OAuth
consent-screen skill selection.

## Security Model

The remote deployment intentionally separates trust boundaries:

1. **Client-to-MCP trust boundary**
   - The client only receives an MCP token
   - The client does not receive raw Sentry OAuth credentials

2. **MCP-to-Sentry trust boundary**
   - Only the server uses the upstream Sentry bearer token
   - All Sentry API access happens server-side

3. **Session narrowing**
   - Broad upstream Sentry scopes are narrowed by MCP-side skills and URL constraints
   - A client may hold a valid MCP token but still be unable to access tools or resources outside the granted session shape

4. **Revocation on upstream failure**
   - If Sentry starts rejecting the stored upstream token, the MCP grant is treated as stale
   - Future requests are forced back through re-authorization instead of silently continuing with an invalid wrapper token

## Key Security Properties

1. **Sentry credentials are server-held**: MCP clients never need direct Sentry API tokens.
2. **Authorization is layered**: Sentry scopes, MCP skills, and MCP resource constraints each narrow access differently.
3. **Each session can be path-scoped**: `/mcp/:org` and `/mcp/:org/:project` produce tokens that only work for that scoped MCP URL.
4. **Refresh does not widen access**: MCP refresh reuses the same stored grant props and does not ask Sentry for broader permissions.
5. **Stale or invalid grants fail closed**: missing props, invalid skills, or rejected upstream tokens are revoked or require re-authentication. Already-issued Cloudflare grants with the old `preprod` skill are treated as `inspect`.

For direct `Sentry-Bearer` sessions, the client intentionally provides the raw
Sentry token. The worker still enforces MCP tool exposure and passes URL
constraints into tool context, but token lifetime, refresh, and revocation are
owned by the caller and upstream Sentry API behavior. When Sentry rejects that
token, tool calls answer "Access Token Rejected" and tell the caller to replace
it, not to re-authorize.

## OAuth Architecture

### Key Components

1. **OAuth Provider** (@cloudflare/workers-oauth-provider)
   - Manages client authorization
   - Stores tokens in KV storage
   - Handles state management
   - Sets auth props in ExecutionContext

2. **Client Approval**
   - Every authorization shows the consent screen, after Sentry sign-in
   - The consent form carries the upstream Sentry token sealed with AES-GCM
   - Skill selections are remembered per client in a signed cookie
   - Can surface session scope for constrained `/mcp/...` URLs

3. **Token Management**
   - Access tokens encrypted in KV storage
   - MCP refresh reuses cached Sentry access tokens while they remain valid
   - Tokens can be constrained to organization/project paths

## Implementation Patterns

### OAuth Flow Handler

See implementation: `packages/mcp-cloudflare/src/server/oauth/authorize.ts` and `packages/mcp-cloudflare/src/server/oauth/callback.ts`

Key endpoints:

- `GET /authorize` - Validate the request and redirect to Sentry
- `GET /callback` - Exchange the Sentry code and render the consent screen
- `POST /authorize` - Approve (issue the MCP grant), cancel, or switch account

### Security Context

```typescript
interface ServerContext {
  userId?: string;
  userIpAddress?: string;
  clientId: string;
  accessToken: string;
  grantedSkills: Set<Skill>; // Primary authorization method
  // grantedScopes is deprecated and will be removed Jan 1, 2026
  constraints: Constraints;
  sentryHost: string;
  mcpUrl?: string;
}
```

Context captured in closures during server build and propagated through:

- Tool handlers (via closure capture and direct parameter passing)
- API client initialization
- Error messages (sanitized)

## Security Measures

### SSRF Protection

The MCP server validates `regionUrl` parameters to prevent Server-Side Request Forgery (SSRF) attacks:

```typescript
// Region URL validation rules:
// 1. By default, only the base host itself is allowed as regionUrl
// 2. Additional domains must be in SENTRY_ALLOWED_REGION_DOMAINS allowlist
// 3. Must use HTTPS protocol for security
// 4. Empty/undefined regionUrl means use the base host

// Base host always allowed
validateRegionUrl("https://sentry.io", "sentry.io"); // ✅ Base host match
validateRegionUrl("https://mycompany.com", "mycompany.com"); // ✅ Base host match

// Allowlist domains (sentry.io, us.sentry.io, de.sentry.io)
validateRegionUrl("https://us.sentry.io", "sentry.io"); // ✅ In allowlist
validateRegionUrl("https://de.sentry.io", "mycompany.com"); // ✅ In allowlist
validateRegionUrl("https://sentry.io", "mycompany.com"); // ✅ In allowlist

// Rejected domains
validateRegionUrl("https://evil.com", "sentry.io"); // ❌ Not in allowlist
validateRegionUrl("http://us.sentry.io", "sentry.io"); // ❌ Must use HTTPS
validateRegionUrl("https://eu.sentry.io", "sentry.io"); // ❌ Not in allowlist
validateRegionUrl("https://sub.mycompany.com", "mycompany.com"); // ❌ Not base host or allowlist
```

Implementation: `packages/mcp-core/src/internal/tool-helpers/validate-region-url.ts`

### Prompt Injection Protection

Tools that accept user input are vulnerable to prompt injection attacks. Key mitigations:

1. **Parameter Validation**: All tool inputs validated with Zod schemas
2. **URL Validation**: URLs parsed and validated before use
3. **Region Constraints**: Region URLs restricted to known Sentry domains
4. **No Direct Command Execution**: Tools don't execute user-provided commands

Example protection in tools:

```typescript
// URLs must be valid and from expected domains
if (!issueUrl.includes("sentry.io")) {
  throw new UserInputError("Invalid Sentry URL");
}

// Region URLs validated against base host
const validatedHost = validateRegionUrl(regionUrl, baseHost);
```

### State Parameter Protection

The OAuth `state` sent to Sentry is a compact HMAC-signed payload with a 30‑minute expiry, long enough for a new user to sign in, sign up, and approve consent on Sentry:

```typescript
// Payload contains only what's needed on callback
type OAuthState = {
  req: AuthRequest; // from OAuth provider parseAuthRequest, plus `resource`
  iat: number; // issued at (ms)
  exp: number; // expires at (ms)
};

// Sign: `${hex(hmacSHA256(json))}.${btoa(json)}` using COOKIE_SECRET
const signed = `${signatureHex}.${btoa(JSON.stringify(state))}`;

// On callback: split, verify signature, parse, check exp > Date.now()
```

The consent form state holds the upstream Sentry token, so it is encrypted
rather than only signed: `sealState` uses AES-GCM with a key derived from
`COOKIE_SECRET` through HKDF, and expires after 10 minutes. The consent page is
served with `Cache-Control: no-store`.

Implementation: `packages/mcp-cloudflare/src/server/oauth/state.ts`

### Input Validation

All user inputs sanitized:

- HTML content escaped
- URLs validated
- OAuth parameters verified

### Cookie Security

```typescript
// Signed cookie for remembered skill selections, per client
const cookie = `mcp-skill-preferences=${await createSignedCookieValue(
  JSON.stringify({ clients }),
  COOKIE_SECRET,
)}`;

// Cookie attributes
("HttpOnly; Secure; SameSite=Lax; Max-Age=31536000"); // 1 year
```

## Error Handling

Security-aware error responses:

- No token/secret exposure in errors
- Generic messages for auth failures
- Detailed logging server-side only

```typescript
catch (error) {
  if (error.message.includes("token")) {
    return new Response("Authentication failed", { status: 401 });
  }
  // Log full error server-side
  console.error("OAuth error:", error);
  return new Response("An error occurred", { status: 500 });
}
```

## Multi-Tenant Security

### Organization Isolation

- Tokens may be scoped to organizations or projects via the OAuth `resource` parameter
- Users can switch organizations
- Each organization requires separate approval

### Access Control

```typescript
// Verify organization access
const { organizations } = await apiService.listOrganizations();
if (!organizations.find((org) => org.slug === requestedOrg)) {
  throw new UserInputError("No access to organization");
}
```

## CLI Host Trust

The CLI, the SDK, and `sentry mcp` send a token only to the server it belongs
to. Each source that can name a server is trusted according to who controls
it, not how hard it is to write.

| Source                                        | Controlled by                                            | Scopes a token                   |
| --------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| `url` claim of an `sntrys_` org auth token    | The Sentry server that issued the token                  | Yes, over every other source     |
| `SENTRY_HOST`/`SENTRY_URL` at startup         | Whoever runs the command: shell profile or CI workflow   | Yes, for a token without a claim |
| `sentry mcp --host`/`--url`, the SDK `url`    | The caller                                               | Yes, the same as `SENTRY_URL`    |
| Stored login (`sentry auth login --url`)      | The user, interactively                                  | Yes, for that account            |
| `.sentryclirc` `[defaults] url`               | Whoever controls the files in the working tree or `HOME` | Never                            |
| Persisted default URL (`sentry cli defaults`) | The CLI config directory                                 | Never                            |

### Threat: Files Without the Environment

The attacker can write files the CLI reads, such as a `.sentryclirc`, but
cannot change the environment or the CI workflow definition, and cannot read
the token:

- A developer clones a repo and runs `sentry` with `SENTRY_AUTH_TOKEN` in their
  shell profile. The repo's author controls its files, not that shell.
- A `pull_request_target` or `workflow_run` job checks out the PR head. The
  workflow file comes from the base branch and the job has secrets, but the
  fork author controls the files in the workspace.
- The attacker can only append to a `.sentryclirc`, or add a project-level
  one under a global rc that holds the token.

Defense: a non-SaaS `.sentryclirc` URL that the CLI would route requests to
must match the active token's host or a stored login, or the command fails
with `HostScopeError` before sending anything. An `sntrys_` token from the
file is compared with its own claim, never with anything else in the file:
a "URL and token come from the same file" rule fails against an append-only
write.

### Accepted Risk: Environment Injection

The attacker can set environment variables for a later step but cannot read
the token, such as a CI step that appends `SENTRY_URL` to `$GITHUB_ENV`. For a
token without a claim, the environment is the only signal of its server, so
the CLI follows it. Refusing a self-hosted environment URL for such tokens
would break every self-hosted CI job that uses one.

This is accepted, not defended, because the attacker runs code inside the job:
it can usually also rewrite the files the CLI reads, so no file check stops
it. The mitigation is an `sntrys_` org auth token in CI. Its claim wins over
an injected `SENTRY_HOST`/`SENTRY_URL`, and the fetch guard refuses to attach
it to a request for any other host.

A self-hosted `SENTRY_HOST`/`SENTRY_URL` alone is still not trusted enough to
make the env token an account next to stored logins; only a claim or a SaaS
host is.

### Out of Scope: Workflow Authors

Anyone who can edit the workflow file of a job that has secrets can print the
token directly, so no CLI check helps. A `pull_request` job from a fork runs
the fork's workflow file but gets no secrets.

### Rules for Changes

- Nothing from the working tree or `HOME` (`.sentryclirc`, project files) and
  no persisted default may scope a token or count as trust in a host.
- A check on a file URL matters only when the CLI would send requests to that
  URL. When the environment, a flag, or the SDK `url` names the server, the
  file URL is not used, and refusing it protects nothing.
- An environment URL may scope a token without a claim, but must never
  override a claim.
- A change that moves a source to another row of the table above needs a
  security review, not only a code review.

### References

- Host snapshot and trust model: `packages/cli/src/lib/env-token-host.ts`
- `.sentryclirc` shim and URL check: `packages/cli/src/lib/sentryclirc.ts`
- `sentry mcp` credential handling: [Stdio Authentication](stdio-auth.md)
- Tests: `packages/cli/test/lib/security/`

## Environment Variables

Required for OAuth:

```bash
SENTRY_CLIENT_ID=your_oauth_app_id
SENTRY_CLIENT_SECRET=your_oauth_app_secret
COOKIE_SECRET=random_32_char_string
```

## CORS Configuration

```typescript
// Allowed origins for OAuth flow
const ALLOWED_ORIGINS = ["https://sentry.io", "https://*.sentry.io"];
```

## References

- OAuth implementation: `packages/mcp-cloudflare/src/server/oauth/*`
- Cookie utilities: `packages/mcp-cloudflare/src/server/utils/cookies.ts`
- OAuth Provider: `packages/mcp-cloudflare/src/server/bindings.ts`
- Sentry OAuth docs: <https://docs.sentry.io/api/guides/oauth/>
