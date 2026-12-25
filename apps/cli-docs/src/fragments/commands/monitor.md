

## Check-in lifecycle

A check-in that can't be delivered is not an error: the command still runs and
exits with its own code.

With `--json`, the object has `monitorSlug`, `checkInId`, `environment`, `status`
(`ok` or `error`), `exitCode`, `duration` in seconds, and `output`, the lines the
command wrote in order, each with its `stream` (`stdout` or `stderr`) and `text`.
