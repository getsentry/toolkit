

## Permissions

Removing an integration needs the `org:integrations` permission, which Sentry
grants to org owners and managers. If your CLI login predates that scope,
`sentry integration delete` asks you to re-authorize before removing anything.
This only happens in interactive runs: with `--yes` or `--json` the CLI never
starts the authorization flow, so run it once without those flags first. A
coding agent is the exception: the CLI prints the approval URL and code for the
agent to pass on to its user, and waits for the approval.

Connecting GitHub needs the same permission, for the CLI login that starts it
and for the person who approves it. They can be different people. A coding agent
gets the approval URL and code on stderr, also with `--json`, and
waits while its user approves.

## Connecting GitHub

`sentry integration add github` only asks Sentry to connect a GitHub account.
Always name the account with `--github-org`: the GitHub organization or personal
account that owns the repository, for example the owner in the `origin` remote.
The CLI doesn't guess it, and Sentry connects no other account.

A person approves the request on a Sentry page, and installs the Sentry app on
that GitHub account if it isn't installed yet. Compare the code on the page with
the one in the terminal, and only approve if they match.

- The link works for 30 minutes, and the command waits that long, also in CI or
  without a terminal. Run it in the background or without a timeout.
- Stopping the command doesn't cancel the link. If it was stopped, or ended with
  an error that says the result is unknown, check
  `sentry integration list <org>/ --fresh` before you run it again.
- The approver must own the GitHub account. If GitHub reports that an owner
  has to approve the app, ask one to approve it on GitHub, then run the command
  again with the same `--github-org` and have someone who owns the GitHub
  account approve it.
- `--json` writes one result to stdout when the install ends. Its `status` is
  `completed`, `denied`, `needs_owner_approval`, `failed`, or `expired`. Every
  status except `completed` exits with code 60.
- If the command reports that it can't connect GitHub, the organization doesn't
  have this feature, or the Sentry server doesn't support it. Connect GitHub in
  the organization's settings instead.

Other integrations can't be installed from the CLI yet.
