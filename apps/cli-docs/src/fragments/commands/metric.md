

## Explore

`sentry metric explore` queries aggregate data, as a table with a chart, like the Explore page. See [Explore Queries](/explore-queries/) for the shared flags, charts, and target patterns. Pass `--metric` (`-m`) to query a metric by name, or a raw tracemetrics aggregate such as `-F "sum(value,llm.token_usage,distribution,none)"`.
