

## Replay file format

`sentry replay download` writes a flat, time-ordered array of rrweb events, ready for
[rrweb-player](https://github.com/rrweb-io/rrweb/tree/master/packages/rrweb-player)
or [rrvideo](https://github.com/rrweb-io/rrweb/tree/master/packages/rrvideo).
Sentry's custom events (breadcrumbs, performance spans) are kept.

## Explore

`sentry replay explore` queries aggregate data, as tables or time series. See [Explore Queries](/explore-queries/) for the shared flags, time series, and target patterns. It shows replays as a table of the fields you pick and has no time series.
