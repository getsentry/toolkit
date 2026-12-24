

## Feedback issues

Modern User Feedback is stored as Feedback issues. `sentry feedback list`
always limits issue searches to `issue.category:feedback`; it does not use the
legacy User Reports API.

The unresolved inbox from the last 14 days is shown by default. Use `--status`
to select another mailbox (`resolved`, `spam`, or `all`) and `--period` to
expand the time range. Use `--json` for the standard paginated envelope.
Navigate pages in either direction with `--cursor next` and `--cursor prev`.

## Viewing Feedback

`@latest` selects the most recently active unresolved Feedback. `view` is the
default command, and `show` is an alias.

## Updating Feedback

`resolve`, `unresolve` (alias `reopen`), and `spam` read the current state before
they change anything. JSON output contains the updated Feedback issue from
Sentry; spam has the status `ignored`. `unresolve` sets the status to
`unresolved` whatever it was before the Feedback was marked as spam.
