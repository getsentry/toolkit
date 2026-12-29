

## Permissions

Removing an integration needs the `org:integrations` permission, which Sentry
grants to org owners and managers. If your CLI login predates that scope,
`sentry integration delete` asks you to re-authorize before removing anything.
This only happens in interactive runs: with `--yes` or `--json` the CLI never
starts the authorization flow, so run it once without those flags first. A
coding agent is the exception: the CLI prints the approval URL and code for the
agent to pass on to its user, and waits for the approval.

Connecting GitHub needs the same permission, for the login that starts it and
for the person who approves it.

## Connecting GitHub

- Compare the code in the browser with the one in the terminal before you approve.
- Run the command in the background or without a timeout, so that it can wait for
  the approval.
- If it was stopped, or says that the result is unknown, check
  `sentry integration list <org>/ --fresh` before you run it again.
- If GitHub says that an owner has to approve the app, ask one to do that on
  GitHub. Then run the command again, and have someone who owns the GitHub
  account approve it.
- If the CLI can't connect GitHub to your organization, connect it in the
  organization's settings instead.

Other integrations can't be installed from the CLI yet.
