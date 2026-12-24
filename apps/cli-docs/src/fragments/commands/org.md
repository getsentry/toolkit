

## Multiple accounts

Each organization is fetched with its account's own credentials, on that
account's server. An organization that several accounts on a server can reach is
listed under the active account if it is one of them, else under the most
recently used. Listing never changes the active account. With `--json`, each
entry's `account` has the `<email>:<server>` notation as `name`, with its parts
alongside: `email` (or `username`) and `server`.

<!-- allow-commands: sample output with the ACCOUNT column -->
```
$ sentry org list
SLUG             NAME               ACCOUNT
my-org           My Organization    jane@example.com:sentry.io
acme-internal    Acme Internal      jane@acme.com:sentry.acme.com
```
