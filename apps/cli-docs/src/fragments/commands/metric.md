

## Explore

`sentry metric explore` queries aggregate data, as tables or time series. See [Explore Queries](/explore-queries/) for the shared flags, time series, and target patterns. Pass `--metric` (`-m`) to query a metric by name, or a raw tracemetrics aggregate such as `-F "sum(value,llm.token_usage,distribution,none)"`.
