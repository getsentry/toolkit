

## Answers and sources

`sentry docs` answers include inline links and a Sources section containing the
Sentry documentation pages used to answer the question. It needs a sentry.io
login.

## Searching pages

`sentry docs list` searches the documentation index and prints each matching
page's title and Markdown URL, without synthesizing an answer. It runs locally
against a cached copy of `docs.sentry.io/doctree.json`, so it needs no login and
works offline once the copy exists. The copy is reused for six hours, then
revalidated; `--fresh` revalidates it now, and `SENTRY_NO_CACHE=1` skips it.
