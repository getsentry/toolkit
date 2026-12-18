

## Check-in lifecycle

`monitor run` sends an `in_progress` check-in when the wrapped command starts,
then an `ok` or `error` check-in (with duration) when it finishes, based on the
exit code. The wrapped command inherits stdio, has `SIGINT`/`SIGTERM`
forwarded, receives the `SENTRY_MONITOR_SLUG` environment variable, and its
exit code is preserved. Check-in delivery failures are non-fatal — the wrapped
command still runs and exits with its own code.

With `--json`, the wrapped command's output becomes records on standard
output instead of reaching the terminal, one per line when piped:

- an `output` record for each line the command writes, with its `stream`
  (`stdout` or `stderr`) and `text`
- a `result` record after the command exits: `monitorSlug`, `checkInId`,
  `environment`, `status` (`ok` or `error`), `exitCode` and `duration` in
  seconds

Nothing the command writes is sent to Sentry. The exit code is still the
command's.
