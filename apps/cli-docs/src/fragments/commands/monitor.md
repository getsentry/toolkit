

## Check-in lifecycle

`monitor run` sends an `in_progress` check-in when the wrapped command starts,
then an `ok` or `error` check-in (with duration) when it finishes, based on the
exit code. The wrapped command inherits stdio, has `SIGINT`/`SIGTERM`
forwarded, receives the `SENTRY_MONITOR_SLUG` environment variable, and its
exit code is preserved. Check-in delivery failures are non-fatal — the wrapped
command still runs and exits with its own code.

With `--json`, the wrapped command's standard output goes to standard error,
and `monitor run` writes one record to standard output after the command
exits: `monitorSlug`, `checkInId`, `environment`, `status` (`ok` or `error`),
`exitCode` and `duration` in seconds. The exit code is still the command's.
