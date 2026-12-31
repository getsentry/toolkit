

## Explore

`sentry metric explore` queries aggregate data, as tables or time series. See [Explore Queries](/explore-queries/) for the shared flags, time series, and target patterns. Name the metric after the target (`sentry metric explore my-org/llm.token_usage`), or pass a raw tracemetrics aggregate such as `-F "sum(value,llm.token_usage,distribution,none)"`.
