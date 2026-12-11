

## Replay file format

`sentry replay download` writes a flat, time-ordered array of rrweb events, ready for
[rrweb-player](https://github.com/rrweb-io/rrweb/tree/master/packages/rrweb-player)
or [rrvideo](https://github.com/rrweb-io/rrweb/tree/master/packages/rrvideo).
Sentry's custom events (breadcrumbs, performance spans) are kept.

## Explore

`sentry replay explore` queries replays by field. See [Explore Queries](/explore-queries/) for the shared flags and target patterns. It shows replays as a table of the fields you pick and has no chart.
