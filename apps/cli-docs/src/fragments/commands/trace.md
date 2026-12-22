## Field selection

With `trace view --json --fields`, summary fields such as `traceId` and
`duration` select trace metadata. Bare attribute names such as `http.method`
request that attribute on every span and return it under each span's
`additional_attributes`. The output retains `span_id` and `children` so that
attributes on nested spans stay connected to the trace. Include summary fields
explicitly when you need them.

Selecting `spans` keeps the full span tree, including any requested attributes.
Paths starting with `spans.` select the corresponding JSON structure. They do
not implicitly recurse into `children`; include `children` in the path to
select that level. Attribute names keep their literal dots in the output.
To request an attribute whose name starts with `spans.`, use its full path,
such as `spans.additional_attributes.spans.foo`.

## Sentry Local

The organization `@local` reads traces that [`sentry local`](./local/) captured
into a session, with no login. Its projects are session names or IDs, and with
no project, `trace list @local/` reads the newest open session, or the sessions
that `project:` filters in `-q` name. `trace view` searches every session.
Start one with `sentry local run --session <name>`.

These commands send no stored or environment token to Sentry Local: they send a
fixed placeholder token, and no `SENTRY_CUSTOM_HEADERS`. `trace list -q`
supports filters, negation, lists, `has:`, comparisons on numbers, durations,
and dates, `AND`, `OR` between values of one key, and free text, but not
aggregates, `is:`, or regular expressions. A command that calls a route Sentry Local
does not serve fails with an error that names the route.
