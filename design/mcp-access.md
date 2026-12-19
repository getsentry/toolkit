# MCP access

A person or team connects Sentry MCP once, with their own Sentry account, and
each session reaches only the Sentry data and tools that they chose.

## Intent

- Sentry decides what a user can do. Sentry MCP never widens that, and each
  session can narrow it further with skills and an org or project scope.
- Skills are how a user chooses what a session can do. A user who picks
  only read access gets a session that cannot change their issues, projects,
  or configuration.
- One login serves the CLI and the stdio server, so a developer signs in once
  with `sentry auth login`.
- An MCP client that passes a token in its server config gets that account,
  and a stored login never silently replaces it.
- On remote HTTP, the MCP client never holds the user's Sentry credentials.
- Stale or invalid access fails closed: the user signs in again instead of a
  session continuing on a credential that Sentry rejects.
- An MCP client can ask that the user sign in to Sentry through a named
  identity provider. Sentry decides what each provider name does. Sentry MCP
  only carries the request, and it never counts as proof of who the user is.
- A remote connection has 30 minutes to finish signing in on Sentry, so a
  new user can sign in, create a Sentry account, and approve consent without
  starting over.
- The Sentry MCP consent screen shows which Sentry account a remote
  connection uses, and the user can switch to another account before
  granting anything.
- The consent screen shows the host the grant goes to under the client name.
  Any client can copy another's name, but the host shows who receives the
  grant.

## Entry points

- Stdio: `sentry mcp` (also published as `@sentry/mcp-server`), with a CLI
  login or `SENTRY_AUTH_TOKEN`.
- Remote HTTP: `https://mcp.sentry.dev/mcp`, `/mcp/<org>`, and
  `/mcp/<org>/<project>`, with Sentry OAuth and a skill choice on the consent
  screen.
- Remote HTTP with a `Sentry-Bearer` token, which the caller owns.
- `idp_hint` on the remote OAuth authorization request, which names the
  identity provider for the sign-in on Sentry.
- Skills: `inspect`, `seer`, `triage`, and `project-management`, chosen with
  `--skills`, `--disable-skills`, `--all-skills`, `MCP_SKILLS`, or the consent
  screen.
- Scope: an `<org>/` or `<org>/<project>` target on `sentry mcp`, or a scoped
  remote URL.

## Rules

- A session lists and runs only the tools of its granted skills.
- `inspect` never changes issues, projects, teams, DSNs, alerts, or
  monitors. Those tools need `triage` or `project-management`. Every skill
  can still send feedback to the Sentry team and report onboarding status.
- A scoped session works only on its org or project, and a token minted for a
  scoped URL does not work on a broader one. Traces and spans are the
  exception: they are looked up across the org, so a project-scoped session
  can get spans from other projects the user can access.
- A project-scoped session does not list the inbox tools. The inbox spans
  every project, and Sentry cannot narrow it to one.
- Refreshing access never widens it.
- Every remote sign-in asks Sentry for the same permissions. Experimental
  mode, the URL, and skills never change what Sentry's consent screen asks
  for. A permission that only an unreleased feature needs is something a user
  asks for at `sentry auth login`, not something every sign-in asks for.
- A sign-in hint never skips the Sentry MCP approval screen or Sentry's
  consent screen. A hinted connection always shows Sentry's consent screen,
  even when the user approved Sentry MCP before.
- Sentry MCP forwards one well-formed hint to Sentry when sign-in starts.
  A missing, repeated, or malformed hint is dropped, and the connection runs
  as if the client sent none.
- A remote connection gets no MCP grant until the user approves the Sentry
  MCP consent screen. Until then, the Sentry token from sign-in stays
  encrypted in the consent form, and the browser cannot read it.
- Switching accounts on the consent screen always shows Sentry's account
  prompt, even when the user approved Sentry MCP before.
- An org auth token is sent only to the Sentry host it was issued for.
- Without a login or a token, `sentry mcp` exits with a message that says to
  run `sentry auth login`. It does not start a session that fails every call.
- A scope that Sentry says does not exist stops `sentry mcp` at startup, with
  a message that names the missing part.

## Gaps

- In an organization that turned off "Let Members Create Projects", only
  Owners, Managers, and Team Admins can create projects in Sentry, but a
  remote HTTP session cannot create one for anyone, even with the
  `project-management` skill. This breaks "Sentry decides what a user can do"
  and "each session can narrow it further with skills": the session is
  narrower than the user's role, and the user did not choose that.
