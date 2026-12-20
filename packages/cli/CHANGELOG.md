# Changelog

Entries through 0.45.0 come from the [original CLI changelog at its 0.45.0 tag](https://github.com/getsentry/cli/blob/0.45.0/CHANGELOG.md).

<!-- Craft generates notes for each CLI release. -->
## 4.9.0

Breaking CLI syntax and JSON changes require script updates, while new workflows, integrations, simulator handling, and a Vite dev-server security fix expand capabilities.

### New Features ✨

The CLI adds richer data workflows, broader structured output, new integrations, and several command syntax changes requiring script updates.

#### CLI

The CLI adds filtered, paginated snapshots, Explore time series, structured JSON and schemas, issue activity and reports, event threads and analytics, attachment handling, repository linking, WASM source-map support, and non-interactive wizard answers. Use sentry platform set &lt;platform&gt; &lt;org&gt;/&lt;project&gt;; project set-platform was removed. For alert metrics create, replace --project and --trigger with positional arguments. issue explain --json consumers must read .\[0\].rootCauses and use --fields rootCauses.description. replay download no longer accepts --fresh; -f means --force. issue explain and plan also no longer accept --fresh, and -f starts a new Seer run.

- Declare output schemas for the issue commands by @BYK with @sentry-junior in [#3317](https://github.com/getsentry/toolkit/pull/3317)
- Derive the usage line of boundArguments positionals from their args by @BYK with @sentry-junior in [#3136](https://github.com/getsentry/toolkit/pull/3136)
- Declare output schemas for the snapshot commands by @BYK with @sentry-junior in [#3344](https://github.com/getsentry/toolkit/pull/3344)
- Group explore time series into top-N series by @BYK with @sentry-junior in [#3130](https://github.com/getsentry/toolkit/pull/3130)
- Say how to run sentry wizard --json again after a question by @BYK with @sentry-junior in [#3368](https://github.com/getsentry/toolkit/pull/3368)
- Declare the output schema of sentry help by @BYK with @sentry-junior in [#3369](https://github.com/getsentry/toolkit/pull/3369)
- Include the wrapped command's output in monitor run --json by @BYK with @sentry-junior in [#3359](https://github.com/getsentry/toolkit/pull/3359)
- Declare output schemas for the alert list and view commands by @BYK with @sentry-junior in [#3319](https://github.com/getsentry/toolkit/pull/3319)
- Add snapshot list by @BYK with @sentry-junior in [#3366](https://github.com/getsentry/toolkit/pull/3366)
- Read PDB and ELF metadata without loading the file by @BYK with @sentry-junior in [#3362](https://github.com/getsentry/toolkit/pull/3362)
- Add --json to sentry wizard by @BYK with @sentry-junior in [#3338](https://github.com/getsentry/toolkit/pull/3338)
- Rename debug-files and code-mappings to singular groups by @BYK with @sentry-junior in [#3310](https://github.com/getsentry/toolkit/pull/3310)
- Rename snapshots, issue priority, and status show by @BYK with @sentry-junior in [#3309](https://github.com/getsentry/toolkit/pull/3309)
- Declare output schemas for the last single commands by @BYK with @sentry-junior in [#3351](https://github.com/getsentry/toolkit/pull/3351)
- Declare output schemas for the docs commands by @BYK with @sentry-junior in [#3346](https://github.com/getsentry/toolkit/pull/3346)
- Declare output schemas for the build commands by @BYK with @sentry-junior in [#3345](https://github.com/getsentry/toolkit/pull/3345)
- Declare output schemas for token create and delete by @BYK with @sentry-junior in [#3347](https://github.com/getsentry/toolkit/pull/3347)
- Declare output schemas for the sourcemap commands by @BYK with @sentry-junior in [#3343](https://github.com/getsentry/toolkit/pull/3343)
- Declare output schemas for the debug-files commands by @BYK with @sentry-junior in [#3341](https://github.com/getsentry/toolkit/pull/3341)
- Parse project-scoped names with the shared ID grammar by @BYK with @sentry-junior in [#3336](https://github.com/getsentry/toolkit/pull/3336)
- Declare output schemas for the cli commands by @BYK with @sentry-junior in [#3339](https://github.com/getsentry/toolkit/pull/3339)
- Move project set-platform to platform set by @BYK with @sentry-junior in [#3335](https://github.com/getsentry/toolkit/pull/3335)
- Declare output schemas for the local trace commands by @BYK with @sentry-junior in [#3333](https://github.com/getsentry/toolkit/pull/3333)
- Parse org-scoped names with the shared ID grammar by @BYK with @sentry-junior in [#3329](https://github.com/getsentry/toolkit/pull/3329)
- Require --json on every command, and add it to monitor run by @BYK with @sentry-junior in [#3332](https://github.com/getsentry/toolkit/pull/3332)
- Declare output schemas for the local session commands by @BYK with @sentry-junior in [#3328](https://github.com/getsentry/toolkit/pull/3328)
- Add project rename, project set-platform, and member list by @BYK with @sentry-junior in [#3029](https://github.com/getsentry/toolkit/pull/3029)
- Declare output schemas for the local daemon commands by @BYK with @sentry-junior in [#3324](https://github.com/getsentry/toolkit/pull/3324)
- Declare output schemas for the auth commands by @BYK with @sentry-junior in [#3321](https://github.com/getsentry/toolkit/pull/3321)
- Write streaming --json as JSONL when piped, and use it for sentry local by @BYK with @sentry-junior in [#3315](https://github.com/getsentry/toolkit/pull/3315)
- Add --quiet and highlighting to event attachment view by @BYK with @sentry-junior in [#3312](https://github.com/getsentry/toolkit/pull/3312)
- Read platforms and their SDKs from the release registry by @BYK with @sentry-junior in [#3277](https://github.com/getsentry/toolkit/pull/3277)
- Add team create, team link and team unlink by @BYK with @sentry-junior in [#3030](https://github.com/getsentry/toolkit/pull/3030)
- Let sentry docs list run without a login by @BYK with @sentry-junior in [#3302](https://github.com/getsentry/toolkit/pull/3302)
- Add event attachment view by @BYK with @sentry-junior in [#3120](https://github.com/getsentry/toolkit/pull/3120)
- Add Seer, suspect commit, and code location fields to issue and event view JSON by @BYK with @sentry-junior in [#3016](https://github.com/getsentry/toolkit/pull/3016)
- Enforce noun-verb command names by @BYK with @sentry-junior in [#3300](https://github.com/getsentry/toolkit/pull/3300)
- Link a repository and list platform setup in project create by @BYK with @sentry-junior in [#3028](https://github.com/getsentry/toolkit/pull/3028)
- Accept the old alert metrics create flags again by @sentry-junior in [#3299](https://github.com/getsentry/toolkit/pull/3299)
- Add dsn commands to create and change client keys by @BYK with @sentry-junior in [#3027](https://github.com/getsentry/toolkit/pull/3027)
- Drop the required flags of alert metrics create and dashboard restore by @BYK with @sentry-junior in [#3121](https://github.com/getsentry/toolkit/pull/3121)
- Support WASM source maps in sourcemap inject and upload by @Sebassmaster with @claude in [#3180](https://github.com/getsentry/toolkit/pull/3180)
- Hand covered frameworks to sentry wizard in the init guide by @BYK with @sentry-junior in [#3269](https://github.com/getsentry/toolkit/pull/3269)
- Upload WASM source maps next to their modules as debug files by @Sebassmaster and @BYK with @claude and @sentry-junior in [#2502](https://github.com/getsentry/toolkit/pull/2502)
- Link projects found from a DSN to the checkout's repository by @BYK with @sentry-junior in [#3221](https://github.com/getsentry/toolkit/pull/3221)
- Generate sentry wizard flags and --answers from prompt ids by @BYK with @sentry-junior in [#3071](https://github.com/getsentry/toolkit/pull/3071)
- Find the project from the repository linked in Sentry by @BYK and @bruno-garcia with @sentry-junior in [#3066](https://github.com/getsentry/toolkit/pull/3066)
- Take SENTRY_SCOPES from @sentry/api by @BYK with @sentry-junior in [#3207](https://github.com/getsentry/toolkit/pull/3207)
- Set up React Navigation in the React Native wizard by @antonis with @sentry-junior in [#3176](https://github.com/getsentry/toolkit/pull/3176)
- Declare the attribute list JSON output schema by @BYK with @sentry-junior in [#3132](https://github.com/getsentry/toolkit/pull/3132)
- Creates sentry.edge.config on Next.js 16 only when the app uses Edge by @maxcell with @claude in [#3126](https://github.com/getsentry/toolkit/pull/3126)
- Take [<org>/<project>] as the first argument of upload commands by @BYK with @sentry-junior in [#3089](https://github.com/getsentry/toolkit/pull/3089)
- Make -f short for --force on download commands by @BYK with @sentry-junior in [#3131](https://github.com/getsentry/toolkit/pull/3131)
- Support -V as --version by @sentry-junior in [#3134](https://github.com/getsentry/toolkit/pull/3134)
- Run v3 -V as --version by @sentry-junior in [#3128](https://github.com/getsentry/toolkit/pull/3128)
- Publish the binaries to Maven Central as io.sentry:sentry-cli by @BYK with @sentry-junior in [#3114](https://github.com/getsentry/toolkit/pull/3114)
- Run v3 deploys, sourcemaps inject and releases propose-version as v4 by @BYK with @sentry-junior in [#3109](https://github.com/getsentry/toolkit/pull/3109)
- Make -f short for --force in issue explain and plan by @BYK with @sentry-junior in [#3119](https://github.com/getsentry/toolkit/pull/3119)
- Show an issue's activity, comments, and user reports by @BYK with @sentry-junior in [#3014](https://github.com/getsentry/toolkit/pull/3014)
- Show thread stack traces in event view, with --thread by @BYK with @sentry-junior in [#3011](https://github.com/getsentry/toolkit/pull/3011)
- Name downloads after the file, refuse to overwrite, and add --output - by @BYK with @sentry-junior in [#3116](https://github.com/getsentry/toolkit/pull/3116)
- Add --time-series, --outcome and --reason to event analytics by @BYK with @sentry-junior in [#3009](https://github.com/getsentry/toolkit/pull/3009)
- Assign, prioritize, and comment on issues, and guide Seer by @BYK with @sentry-junior in [#3012](https://github.com/getsentry/toolkit/pull/3012)
- Add event attachment list and download by @BYK with @sentry-junior in [#3013](https://github.com/getsentry/toolkit/pull/3013)
- Freeze the per-function manual API request exceptions by @BYK with @sentry-junior in [#3112](https://github.com/getsentry/toolkit/pull/3112)

#### CLI Docs

CLI documentation pages now serve Markdown when requests include Accept: text/markdown, while browsers continue receiving HTML. Requests for moved pages receive a 308 redirect to the new Markdown-capable page, with cache variation by Accept.

- Redirect Markdown requests for moved pages by @sentry-junior in [#3107](https://github.com/getsentry/toolkit/pull/3107)
- Serve Markdown for Accept: text/markdown by @BYK with @sentry-junior in [#3105](https://github.com/getsentry/toolkit/pull/3105)

#### Local

Local runs can start multiple services together and verify that traces cross them. New trace list and view commands show joined span trees, failures, errors, logs, and JSON output; the tail also reports failed spans and current log trace IDs. The viewer remembers up to five recent receivers. Viewer errors are reported without tracing or replay, with receiver URLs removed from telemetry. Capture controls and responsive layouts are reorganized, including mobile drawers and clearer header actions.

- Start several services in one local run and verify a trace crosses them by @BYK and @MathurAditya724 with @sentry-junior in [#3270](https://github.com/getsentry/toolkit/pull/3270)
- Add local trace list and view by @MathurAditya724 with @sentry-junior in [#3291](https://github.com/getsentry/toolkit/pull/3291)
- Remember the last five receivers in the viewer by @MathurAditya724 with @sentry-junior in [#3224](https://github.com/getsentry/toolkit/pull/3224)
- Report viewer errors to Sentry by @MathurAditya724 with @sentry-junior in [#3194](https://github.com/getsentry/toolkit/pull/3194)
- Slim the capture header and tidy the mobile view by @MathurAditya724 with @sentry-junior in [#3166](https://github.com/getsentry/toolkit/pull/3166)
- Show capture actions in the capture header by @MathurAditya724 with @sentry-junior in [#3164](https://github.com/getsentry/toolkit/pull/3164)

#### MCP

MCP now suggests SDK log or tracing setup when searches find no submitted logs or spans. The experimental find\_inbox\_items tool lists personal inbox items, with read-state, type, reason, team, and archive filters. Agents can save, retrieve, and update transformed Explore saved queries, including clearing transformations, and receive a Saved Queries link. Charts show timeseries annotations by default; set includeAnnotations to false to hide them. Tool-call spans record gen\_ai.tool.call.result.size as UTF-8 bytes. New tools create, update, and permanently delete dashboards, with dashboard edits preserving omitted widget settings and recording agent revisions. Remote logins request dashboard:read and dashboard:write for new or reauthorized grants; CLI users must opt into these scopes with --scope. Agents can search agent names with run, failure, conversation, token, cost, and last-seen statistics.

- Suggest setting up logs or tracing when a project has none by @wedamija in [#3274](https://github.com/getsentry/toolkit/pull/3274)
- Add find_inbox_items for the personal inbox by @Christinarlong with @claude in [#3247](https://github.com/getsentry/toolkit/pull/3247)
- Save and reload transformed Explore queries by @nsdeschenes with @codex and @sentry-junior in [#3043](https://github.com/getsentry/toolkit/pull/3043)
- Mark timeseries annotations on charts by @manessaraj with @sentry-junior in [#3222](https://github.com/getsentry/toolkit/pull/3222)
- Record tool result size on tool call spans by @dcramer with @sentry-junior in [#3149](https://github.com/getsentry/toolkit/pull/3149)
- Add update_dashboard tool by @DominikB2014 with @sentry-junior in [#2981](https://github.com/getsentry/toolkit/pull/2981)
- Add create_dashboard tool by @DominikB2014 with @sentry-junior in [#2980](https://github.com/getsentry/toolkit/pull/2980)
- Add delete_dashboard tool by @DominikB2014 with @sentry-junior in [#2978](https://github.com/getsentry/toolkit/pull/2978)
- Request dashboard scopes on new remote MCP logins by @DominikB2014 with @sentry-junior in [#2985](https://github.com/getsentry/toolkit/pull/2985)
- Add search_agent_names by @sentry-junior in [#3088](https://github.com/getsentry/toolkit/pull/3088)

#### Other

- (auth) Request unknown --scope values, and pin remote MCP scopes by @BYK with @sentry-junior in [#3189](https://github.com/getsentry/toolkit/pull/3189)
- (lint) Add toolkit lint rules for mcp-core API and tool conventions by @BYK with @sentry-junior in [#3304](https://github.com/getsentry/toolkit/pull/3304)

### Bug Fixes 🐛

CLI, MCP, and dev-server fixes clarify inputs, simulator behavior, session hosts, search intervals, and Vite security.

#### CLI

The CLI fixes source-map, dashboard, Explore, API input, snapshot export, bundling, local-command, and wizard behavior. sourcemap inject --json now emits only declared fields. Use attached values such as --strip=names or --strip=all; snapshots download takes a positional snapshot or app ID, and --branch cannot accompany a snapshot ID. On macOS older than 13.5, use the npm package. With --session, local commands require a loopback --host.

- Reset the DIF parser after a WASM trap by @BYK with @sentry-junior in [#3365](https://github.com/getsentry/toolkit/pull/3365)
- Warn about debug files too large to read instead of skipping them silently by @BYK with @sentry-junior in [#3358](https://github.com/getsentry/toolkit/pull/3358)
- Report only the declared fields in sourcemap inject --json by @BYK with @sentry-junior in [#3350](https://github.com/getsentry/toolkit/pull/3350)
- Name the dashboard widget to edit or delete as a positional by @BYK with @sentry-junior in [#3308](https://github.com/getsentry/toolkit/pull/3308)
- Read the explore --metric aggregation with the field parser by @sentry-junior in [#3303](https://github.com/getsentry/toolkit/pull/3303)
- Stop flags from requiring other flags by @BYK with @sentry-junior in [#3184](https://github.com/getsentry/toolkit/pull/3184)
- Parse org-prefixed title with spaces in dashboard list by @BYK with @sentry and @sentry-junior in [#2722](https://github.com/getsentry/toolkit/pull/2722)
- Fix the darwin-x64 binary's layout after SEA injection by @MathurAditya724 and @ric-oliv with @sentry-junior in [#3294](https://github.com/getsentry/toolkit/pull/3294)
- Turn tracing on by default in the init guide by @BYK with @sentry-junior in [#3267](https://github.com/getsentry/toolkit/pull/3267)
- Send inline JSON passed to `api --input` as the body by @BYK with @sentry-junior in [#3241](https://github.com/getsentry/toolkit/pull/3241)
- Warn when debug-files upload skips a source bundle by @BYK with @sentry-junior in [#3255](https://github.com/getsentry/toolkit/pull/3255)
- Fail the Apple Snapshots export command when xcodebuild fails by @antonis with @sentry-junior in [#3240](https://github.com/getsentry/toolkit/pull/3240)
- Abort background repository links when the command ends by @sentry-junior in [#3238](https://github.com/getsentry/toolkit/pull/3238)
- Use the installed Next.js version for the wizard's example route by @s1gr1d and @msonnb in [#3216](https://github.com/getsentry/toolkit/pull/3216)
- Add sentry_flutter 9.x on Flutter older than 3.44 in the Flutter wizard by @antonis with @sentry-junior in [#3232](https://github.com/getsentry/toolkit/pull/3232)
- Write user-info key with the fallback Gradle plugin in the Android wizard by @antonis with @sentry-junior in [#3235](https://github.com/getsentry/toolkit/pull/3235)
- Require @sentry/react-native 8.29.0 for SwiftPM in the React Native wizard by @antonis with @sentry-junior in [#3233](https://github.com/getsentry/toolkit/pull/3233)
- Say when the iOS wizard leaves the upload phase unchanged by @antonis with @sentry-junior in [#3231](https://github.com/getsentry/toolkit/pull/3231)
- Never write debug IDs into Hermes bytecode bundles by @antonis with @sentry-junior in [#3217](https://github.com/getsentry/toolkit/pull/3217)
- Rewrite every lazy \_require() and fail the build on a missing one by @sentry-junior in [#3226](https://github.com/getsentry/toolkit/pull/3226)
- Fail the npm bundle when it loads a relative module it doesn't ship by @pcbeingused33 and @BYK with @sentry-junior and @claude in [#3225](https://github.com/getsentry/toolkit/pull/3225)
- Bundle the lazy db require in resilient.ts by @pcbeingused33 with @claude in [#3223](https://github.com/getsentry/toolkit/pull/3223)
- Tag wizard failure reports with the error code by @MathurAditya724 with @sentry-junior in [#3195](https://github.com/getsentry/toolkit/pull/3195)
- Don't report a missing svelte.config.js in the SvelteKit wizard by @MathurAditya724 with @sentry-junior in [#3196](https://github.com/getsentry/toolkit/pull/3196)
- Don't report a malformed agent handoff code by @MathurAditya724 with @sentry-junior in [#3197](https://github.com/getsentry/toolkit/pull/3197)
- Don't report a missing App file in the React Native wizard by @MathurAditya724 with @sentry-junior in [#3198](https://github.com/getsentry/toolkit/pull/3198)
- Mark wizard spans cancelled when the user stops the wizard by @MathurAditya724 with @sentry-junior in [#3199](https://github.com/getsentry/toolkit/pull/3199)
- Adapt to @sentry/api 3.34 by @BYK with @sentry-junior in [#3191](https://github.com/getsentry/toolkit/pull/3191)
- Append SENTRY_PIPELINE to the User-Agent of API requests by @BYK with @sentry-junior in [#3174](https://github.com/getsentry/toolkit/pull/3174)
- Group errors without content-hashed chunk names by @BYK with @sentry-junior in [#3170](https://github.com/getsentry/toolkit/pull/3170)
- Keep lazy requires literal so host bundlers can inline them by @BYK with @sentry-junior in [#3169](https://github.com/getsentry/toolkit/pull/3169)
- Stop the installer on macOS older than 13.5 by @MathurAditya724 with @sentry-junior in [#3161](https://github.com/getsentry/toolkit/pull/3161)
- Give clear errors for Local daemon start mistakes by @MathurAditya724 with @sentry-junior in [#3163](https://github.com/getsentry/toolkit/pull/3163)
- Skip the .sentryclirc URL check for Local commands by @MathurAditya724 with @sentry-junior in [#3162](https://github.com/getsentry/toolkit/pull/3162)
- Recover from an abandoned Local daemon owner lock by @MathurAditya724 with @sentry-junior in [#3062](https://github.com/getsentry/toolkit/pull/3062)
- Reject a non-loopback --host with sentry local --session by @MathurAditya724 with @sentry-junior in [#3061](https://github.com/getsentry/toolkit/pull/3061)
- Fix the Flutter wizard's CRLF imports, plugin command and Replay log by @antonis with @sentry-junior in [#3123](https://github.com/getsentry/toolkit/pull/3123)
- Skip set-up Android questions, raise plugin fallback, indent manifest by @antonis with @sentry-junior in [#3111](https://github.com/getsentry/toolkit/pull/3111)
- Find the patched bundle phase on a React Native wizard rerun by @antonis with @sentry-junior in [#3122](https://github.com/getsentry/toolkit/pull/3122)
- Post issue notes through the generated @sentry/api operation by @BYK with @sentry-junior in [#3117](https://github.com/getsentry/toolkit/pull/3117)
- Accept v3 Unix timestamps in release deploy --started/--finished by @BYK with @sentry-junior in [#3106](https://github.com/getsentry/toolkit/pull/3106)

#### MCP

The OpenAI embedded-agent default changes from gpt-5 to gpt-6-luna, while the Azure OpenAI gpt-5 default is unchanged. Time-series searches now reject top-level interval arguments and require the nested timeSeries.interval field.

- Move the OpenAI embedded agent default off gpt-5 by @BYK with @sentry-junior in [#3081](https://github.com/getsentry/toolkit/pull/3081)
- Reject top-level intervals in time-series searches by @nsdeschenes with @codex in [#3129](https://github.com/getsentry/toolkit/pull/3129)

#### Other

- (deps) Bump vite to 6.4.6 and 8.4.3 for GHSA-p4f5-76q4-ffq7 by @oioki with @claude in [#3237](https://github.com/getsentry/toolkit/pull/3237)
- (local) Send an open session's lifecycle event after its replay by @MathurAditya724 with @sentry-junior in [#3287](https://github.com/getsentry/toolkit/pull/3287)

### Documentation 📚

Documentation clarifies sourcemap extension requirements and the different host rules for session daemons and plain receivers.

- (cli) Document the new default extensions of sourcemap upload by @antonis with @claude in [#3213](https://github.com/getsentry/toolkit/pull/3213)
- (design) Say plain Local receivers can bind to another --host by @MathurAditya724 with @sentry-junior in [#3067](https://github.com/getsentry/toolkit/pull/3067)

### Internal Changes 🔧

Build, validation, publishing, dependency, lint, and workflow updates improve consistency while clarifying timestamp and package behavior.

#### Build

Build package selection now uses Craft's affected-workspaces action, including workspace dependencies and updated handling for docs, CLI documentation, and MCP changes. Package selection runs on Node 24; its outputs remain unchanged.

- Pick affected packages with Craft's affected-workspaces action by @sentry-junior in [#3239](https://github.com/getsentry/toolkit/pull/3239)
- Run package selection on Node 24 by @sentry-junior in [#3208](https://github.com/getsentry/toolkit/pull/3208)

#### CLI

Wizard setup, upgrade checks, repository linking, large debug-file handling, platform integrations, and Next.js edge detection are more consistent. JSON schemas and end-to-end coverage expanded, timestamp parsing now accepts Unix seconds or milliseconds, ISO 8601, and RFC 2822 values, and invalid release or event timestamps fail before execution; release finalize remains ISO-only.

- Drop the wizard's paths for integrations without a flow by @BYK with @sentry-junior in [#3327](https://github.com/getsentry/toolkit/pull/3327)
- Let each wizard integration register itself by @BYK with @sentry-junior in [#3322](https://github.com/getsentry/toolkit/pull/3322)
- Build the upgrade check's registry URL from the shared base by @BYK with @sentry-junior in [#3318](https://github.com/getsentry/toolkit/pull/3318)
- Drop platform list from the output-schema freeze by @BYK with @sentry-junior in [#3325](https://github.com/getsentry/toolkit/pull/3325)
- Drop project create from the frozen output-schema list by @BYK with @sentry-junior in [#3314](https://github.com/getsentry/toolkit/pull/3314)
- Require an output schema on every --json command by @BYK with @sentry-junior in [#3192](https://github.com/getsentry/toolkit/pull/3192)
- Make the CLI tests independent of launcher and environment by @BYK with @sentry-junior in [#3301](https://github.com/getsentry/toolkit/pull/3301)
- Bump fossilize to 0.13.1 and drop the postject patch by @BYK with @sentry-junior in [#3298](https://github.com/getsentry/toolkit/pull/3298)
- Download the zstd-compressed Symbolicator release by @sentry-junior in [#3245](https://github.com/getsentry/toolkit/pull/3245)
- Keep scanned debug files on disk until upload by @BYK with @sentry-junior in [#3257](https://github.com/getsentry/toolkit/pull/3257)
- Bump @sentry/symbolic to 14.0.0-alpha.8 by @BYK with @sentry-junior in [#3256](https://github.com/getsentry/toolkit/pull/3256)
- Run the Apple Snapshots wizard and export its snapshots in e2e by @antonis with @sentry-junior in [#3236](https://github.com/getsentry/toolkit/pull/3236)
- Link repositories without blocking the command by @BYK with @sentry-junior in [#3227](https://github.com/getsentry/toolkit/pull/3227)
- Run the iOS wizard and build its app with Xcode in e2e by @antonis with @sentry-junior in [#3229](https://github.com/getsentry/toolkit/pull/3229)
- Build the React Native wizard's iOS app with Xcode in e2e by @antonis with @sentry-junior in [#3202](https://github.com/getsentry/toolkit/pull/3202)
- Run the Apple wizard tests on macOS in CI by @antonis with @sentry-junior in [#3204](https://github.com/getsentry/toolkit/pull/3204)
- Build detection for Sentry Edge Config for Next.js by @maxcell with @claude in [#3125](https://github.com/getsentry/toolkit/pull/3125)
- Run log tail poll tests on fake timers by @scttcper with @claude in [#3098](https://github.com/getsentry/toolkit/pull/3098)
- Skip the retry backoff in tests by @scttcper with @claude in [#3095](https://github.com/getsentry/toolkit/pull/3095)
- Run the local test script without coverage by @scttcper with @claude in [#3096](https://github.com/getsentry/toolkit/pull/3096)
- Run local run timeout tests on a fake clock by @scttcper with @claude in [#3099](https://github.com/getsentry/toolkit/pull/3099)
- Port the Flutter wizard e2e test by @antonis with @sentry-junior in [#3104](https://github.com/getsentry/toolkit/pull/3104)
- Parse every user-typed timestamp with one shared parser by @sentry-junior in [#3110](https://github.com/getsentry/toolkit/pull/3110)
- Port the React Native wizard e2e test by @antonis with @sentry-junior in [#3102](https://github.com/getsentry/toolkit/pull/3102)
- Add an Android wizard e2e test by @antonis with @sentry-junior in [#3103](https://github.com/getsentry/toolkit/pull/3103)

#### Deps

Dependency updates pin @​sentry/api across releases 3.24.0 through 4.4.0 for repository CI checks. The Sentry JavaScript SDK is updated to 11.27.0 across the listed packages and generated wizard output remains unchanged.

- Bump @sentry/api to 4.4.0 by @sentry-release-bot and @github-actions in [#3381](https://github.com/getsentry/toolkit/pull/3381)
- Bump @sentry/api to 4.3.0 by @sentry-release-bot and @github-actions in [#3372](https://github.com/getsentry/toolkit/pull/3372)
- Bump @sentry/api to 4.2.0 by @sentry-release-bot and @github-actions in [#3364](https://github.com/getsentry/toolkit/pull/3364)
- Bump @sentry/api to 4.0.0 by @BYK with @sentry-release-bot, @github-actions and @sentry-junior in [#3268](https://github.com/getsentry/toolkit/pull/3268)
- Bump @sentry/api to 3.38.0 by @sentry-release-bot and @github-actions in [#3219](https://github.com/getsentry/toolkit/pull/3219)
- Bump @sentry/api to 3.37.0 by @sentry-release-bot and @github-actions in [#3218](https://github.com/getsentry/toolkit/pull/3218)
- Bump @sentry/api to 3.36.0 by @sentry-release-bot and @github-actions in [#3214](https://github.com/getsentry/toolkit/pull/3214)
- Bump Sentry JavaScript SDK to 11.27.0 by @sentry-junior in [#3179](https://github.com/getsentry/toolkit/pull/3179)
- Bump @sentry/api to 3.26.0 by @sentry-release-bot and @github-actions in [#3150](https://github.com/getsentry/toolkit/pull/3150)
- Bump @sentry/api to 3.25.0 by @sentry-release-bot and @github-actions in [#3147](https://github.com/getsentry/toolkit/pull/3147)
- Bump @sentry/api to 3.24.0 by @sentry-release-bot and @github-actions in [#3135](https://github.com/getsentry/toolkit/pull/3135)

#### Lint

The no-unnecessary-condition rule is enabled for local, mcp-cloudflare, mcp-test-client, and docs-mcp. Additional lint rules already used by getsentry/sentry are enabled without existing violations.

- Enable no-unnecessary-condition in local by @JoshuaKGoldberg with @claude in [#2175](https://github.com/getsentry/toolkit/pull/2175)
- Enable no-unnecessary-condition in mcp-cloudflare by @JoshuaKGoldberg with @claude in [#2184](https://github.com/getsentry/toolkit/pull/2184)
- Enable no-unnecessary-condition in mcp-test-client by @JoshuaKGoldberg with @claude in [#2177](https://github.com/getsentry/toolkit/pull/2177)
- Enable no-unnecessary-condition in docs-mcp by @JoshuaKGoldberg with @claude in [#2176](https://github.com/getsentry/toolkit/pull/2176)
- Enable rules from getsentry/sentry with no violations by @JoshuaKGoldberg with @claude in [#2180](https://github.com/getsentry/toolkit/pull/2180)

#### Other

- (craft) Stop publishing to internal pypi by @joshuarli with @sentry-junior in [#3367](https://github.com/getsentry/toolkit/pull/3367)
- (mcp) Share the organization feature lookup by @Christinarlong with @claude in [#3253](https://github.com/getsentry/toolkit/pull/3253)
- Bump oxlint to 1.98.0 by @BYK with @sentry-junior in [#3261](https://github.com/getsentry/toolkit/pull/3261)
- Build every package in one build.yml, only when it changes by @sentry-junior in [#3190](https://github.com/getsentry/toolkit/pull/3190)
- Attest npm packages for build-time provenance by @BYK with @sentry-junior in [#3188](https://github.com/getsentry/toolkit/pull/3188)

## 4.8.0

CLI workflows broaden, SDK calls require positional issues, migration-sensitive images and aliases change, while diagnostics, tracing, and tooling safeguards improve.

### New Features ✨

CLI compatibility, attribute tools, batch issue workflows, and deterministic AI tracing expand capabilities; update SDK status calls to pass issues positionally.

#### CLI

CLI compatibility now runs moved v3 top-level commands through their v4 equivalents, including legacy flags, and runs all commands invoked as sentry-cli with a warning; the Docker image also provides the sentry-cli symlink. Docker releases publish a moving :4 tag. Wizards add noninteractive flags for formatter and package-update questions, while some prompts remain terminal-dependent. The CLI adds attribute viewing with a fallback endpoint, requests token scopes during login with agent-assisted reauthorization, and supports batch issue resolve, reopen, and archive operations. For library SDK callers, issue status methods now take the issue as a positional argument instead of an issue field; update those calls when upgrading. CLI issue commands accept multiple issues, comma- or newline-separated values, and deduplicate them.

- Run moved v3 top-level commands as their v4 command by @BYK with @sentry-junior in [#3080](https://github.com/getsentry/toolkit/pull/3080)
- Add sentry-cli to the Docker image by @BYK with @sentry-junior in [#3079](https://github.com/getsentry/toolkit/pull/3079)
- Run every command as sentry-cli, with a warning by @BYK with @sentry-junior in [#3072](https://github.com/getsentry/toolkit/pull/3072)
- Publish a moving 4 tag for the Docker image by @BYK with @sentry-junior in [#3075](https://github.com/getsentry/toolkit/pull/3075)
- Add wizard flags for the formatter and package update questions by @antonis with @claude in [#2966](https://github.com/getsentry/toolkit/pull/2966)
- Add attribute view command by @lzhao-sentry in [#2698](https://github.com/getsentry/toolkit/pull/2698)
- Ask for the token scopes at login, and relay re-authorization to agents by @BYK with @sentry-junior in [#3005](https://github.com/getsentry/toolkit/pull/3005)
- Resolve, reopen, and archive several issues at once by @BYK with @sentry-junior in [#2999](https://github.com/getsentry/toolkit/pull/2999)

#### MCP

MCP adds an update\_attribute tool definition and connects it with attribute search for the information needed to update an attribute. search\_attributes now requires project and enriches its best match with attribute detail data from the detail endpoint, avoiding calls across every project.

- Update_attribute empty tool definition by @nikkikapadia in [#3042](https://github.com/getsentry/toolkit/pull/3042)
- Add attributes detail info to matches in `search_attributes` by @nikkikapadia in [#2864](https://github.com/getsentry/toolkit/pull/2864)

#### Other

- (local) Add an AI agent example app for sentry local by @dcramer with @sentry-junior in [#3036](https://github.com/getsentry/toolkit/pull/3036)

### Bug Fixes 🐛

CLI diagnostics, compatibility, caching, retries, and validation improve, while issue search respects the 256-character regex limit and avoids unnecessary suggestions.

#### CLI

CLI fixes improve diagnostics, compatibility, and command handling. DIF uploads release parser handles to avoid exhausting WASM memory and report cleanup failures. v3 warnings cover renamed commands, flags, environment variables, and moved arguments, while selected v3 uploads route through v4. ID parsing, syntax, validation, and issue-resolution errors are clearer. Release output tolerates numeric or missing values, cache behavior is limited without SQLite, and 409 lock conflicts retry. Alerts accept --frequency 0 and preserve untouched groups. Sign-in handoffs, Docker shell availability, v4 routing, SQLite cache concurrency, project-scope validation, multi-letter dash-prefixed values such as \`--sort -count\`, and organization labels are corrected.

- Report DIF parser handles that fail to free by @sentry-junior in [#3060](https://github.com/getsentry/toolkit/pull/3060)
- Say what changed in the v3 syntax warning by @BYK with @sentry-junior in [#3076](https://github.com/getsentry/toolkit/pull/3076)
- Render non-string values in key-value tables by @BYK with @sentry-junior in [#3074](https://github.com/getsentry/toolkit/pull/3074)
- Run commands without a SQLite driver by @BYK with @sentry-junior in [#3063](https://github.com/getsentry/toolkit/pull/3063)
- Run v3 upload commands as sentry-cli by @BYK with @sentry-junior in [#3015](https://github.com/getsentry/toolkit/pull/3015)
- Free DIF parser handles so large uploads don't run out of WASM memory by @BYK with @sentry-junior in [#3057](https://github.com/getsentry/toolkit/pull/3057)
- Explain issue alert create input that Sentry rejects by @BYK with @sentry-junior in [#3024](https://github.com/getsentry/toolkit/pull/3024)
- Put a shell back in the Docker image for GitLab CI by @BYK with @sentry-junior in [#3025](https://github.com/getsentry/toolkit/pull/3025)
- Tell the user to pass the bare ID after stripping a label by @BYK with @sentry-junior in [#3046](https://github.com/getsentry/toolkit/pull/3046)
- Match issue resolve 400s by Sentry's error code by @sentry-junior in [#3045](https://github.com/getsentry/toolkit/pull/3045)
- Stop reporting handoff sign-ins the user didn't finish by @BYK with @sentry-junior in [#3021](https://github.com/getsentry/toolkit/pull/3021)
- Accept --frequency 0 and leave untouched groups out of alert edits by @BYK with @sentry-junior in [#3023](https://github.com/getsentry/toolkit/pull/3023)
- Run a v3 command's v4 equivalent in an app that has its route by @BYK with @sentry-junior in [#3022](https://github.com/getsentry/toolkit/pull/3022)
- Accept an ID with a key= label, such as id=<event ID> by @BYK with @sentry-junior in [#3020](https://github.com/getsentry/toolkit/pull/3020)
- Retry the 409 Sentry sends while release commits are locked by @BYK with @sentry-junior in [#3010](https://github.com/getsentry/toolkit/pull/3010)
- Explain Sentry's 400s for issue resolve --in by @BYK with @sentry-junior in [#3019](https://github.com/getsentry/toolkit/pull/3019)
- Take the SQLite write lock when a transaction begins by @BYK with @sentry-junior in [#3018](https://github.com/getsentry/toolkit/pull/3018)
- Refuse list targets outside the session's scope by @BYK with @sentry-junior in [#3006](https://github.com/getsentry/toolkit/pull/3006)
- Take a -word value after a flag that needs one by @BYK with @sentry-junior in [#2998](https://github.com/getsentry/toolkit/pull/2998)
- Show one org label per org in the multi-project footer by @BYK with @sentry-junior in [#2991](https://github.com/getsentry/toolkit/pull/2991)

#### Search

Search guidance now reflects the 256-character logs regex limit. \`search\_issues\` skips suggestion generation for valid queries with no matches and requests suggestions only when Sentry rejects a query, reducing unnecessary work while retaining the empty plain-words note.

- Tell agents regex patterns can be 256 characters by @JoshuaKGoldberg with @claude in [#2917](https://github.com/getsentry/toolkit/pull/2917)
- Skip the suggestion agent on empty search_issues results by @dcramer with @sentry-junior in [#2992](https://github.com/getsentry/toolkit/pull/2992)

### Documentation 📚

Migration docs flag send-event alias and distroless Docker changes; use sentry event send, or :3 and migration guidance for affected image users.

#### CLI

The v3 migration guide now maps \`send-event\` to \`sentry event send\` and identifies the old name as a removable hidden alias. The 4.0.0 changelog documents the Docker image’s move to a distroless layout, points users to \`:3\` and the Docker migration guidance, and clarifies the glibc requirement and musl alternative.

- List send-event as moved to event send in v3 migration guide by @BYK with @sentry-junior in [#3077](https://github.com/getsentry/toolkit/pull/3077)
- Note the v4 Docker image change in the 4.0.0 changelog by @BYK with @sentry-junior in [#3008](https://github.com/getsentry/toolkit/pull/3008)

### Internal Changes 🔧

Tooling tests and safeguards advance; xcode’s Node.js 14.17 requirement does not affect CLI, while sourcemaps.disable: true still works with a warning.

#### CLI

CLI internals update v3-equivalent tests and wizard expectations, isolate cached metadata in a nonpersistent table, upgrade xcode to 4.0.0, expand Expo wizard end-to-end coverage, and give translated commands their own execution context without changing behavior.

- Expect SENTRY_ORG/SENTRY_PROJECT for moved v3 upload-dif by @sentry-junior in [#3082](https://github.com/getsentry/toolkit/pull/3082)
- Move cached metadata keys into a cache_metadata table by @BYK with @sentry-junior in [#3070](https://github.com/getsentry/toolkit/pull/3070)
- Bump xcode to 4.0.0 and drop the strict-mode patch by @antonis with @claude in [#2959](https://github.com/getsentry/toolkit/pull/2959)
- Port the Expo wizard e2e test by @antonis with @sentry-junior in [#3055](https://github.com/getsentry/toolkit/pull/3055)
- Give runWithV4Equivalent a runner per pass, not a boolean by @sentry-junior in [#3047](https://github.com/getsentry/toolkit/pull/3047)
- Expect wizard --url to run as SENTRY_URL with the v3 warning by @BYK with @sentry-junior in [#3004](https://github.com/getsentry/toolkit/pull/3004)

#### Deps

Dependencies update the Sentry JavaScript SDK packages to 11.25.0 and pin \`@​sentry/api\` at 3.17.0 for repository CI compatibility checks.

- Bump Sentry JavaScript SDK to 11.25.0 by @andreiborza with @sentry-junior in [#3058](https://github.com/getsentry/toolkit/pull/3058)
- Bump @sentry/api to 3.17.0 by @BYK with @sentry-release-bot, @github-actions and @sentry-junior in [#2826](https://github.com/getsentry/toolkit/pull/2826)

#### Other

- (mcp-server) Raise the bundle size ceiling to 5 MiB by @dcramer with @sentry-junior in [#3039](https://github.com/getsentry/toolkit/pull/3039)
- Auto-merge the @sentry/api bump PR by @BYK with @sentry-junior in [#3073](https://github.com/getsentry/toolkit/pull/3073)

## 4.7.0

CLI and SDK updates broaden packaging and workflows, improve diagnostics and validation, and require targeted compatibility migrations for older syntax, types, and accessors.

### New Features ✨

CLI adds optional WASM packaging, v3 compatibility handling, scoped saved queries, distribution updates, flexible wizard names, account listing, and SDK aliases.

#### CLI

The CLI moves the WASM SQLite driver to optional package @​sentry/cli-sqlite-wasm for Node.js versions below 22.15 and Bun, reducing installed package size. The ESM library becomes a thin CommonJS wrapper, while its exports and engines stay unchanged. CLI chunks no longer include the completion engine; built \_\_complete behavior is unchanged. v3 syntax can run its single runnable v4 equivalent with a warning, but incompatible or ambiguous cases still fail with exit 252. DIF parser WASM is Brotli-compressed in npm and standalone binaries. Saved-query API access can use opt-in saved\_query:read and saved\_query:write scopes. @​sentry/cli adds sentry-cli to npm and Homebrew with documented v3 compatibility limits. Wizard integration names now accept kebab-case, camelCase, underscores, dots, and case differences. whoami lists switchable accounts on separate lines. SDKs gain camelCase aliases for kebab-case commands and groups without removing existing names.

- Move the WASM SQLite driver to an optional package by @BYK with @sentry-junior in [#2973](https://github.com/getsentry/toolkit/pull/2973)
- Ship the ESM library as a thin wrapper of the CommonJS one by @BYK with @sentry-junior in [#2970](https://github.com/getsentry/toolkit/pull/2970)
- Leave the completion engine out of the CLI chunks by @BYK with @sentry-junior in [#2972](https://github.com/getsentry/toolkit/pull/2972)
- Run the v4 command for v3 syntax, with a warning by @BYK with @sentry-junior in [#2969](https://github.com/getsentry/toolkit/pull/2969)
- Embed the DIF parser WASM Brotli-compressed in the binary too by @sentry-junior in [#2975](https://github.com/getsentry/toolkit/pull/2975)
- Accept saved_query scopes as opt-in login scopes by @DominikB2014 in [#2700](https://github.com/getsentry/toolkit/pull/2700)
- Ship the DIF parser WASM Brotli-compressed in the npm package by @BYK with @sentry-junior in [#2971](https://github.com/getsentry/toolkit/pull/2971)
- Add sentry-cli to npm @sentry/cli and the Homebrew formula by @BYK with @sentry-junior in [#2968](https://github.com/getsentry/toolkit/pull/2968)
- Accept any case and separator for sentry wizard integrations by @BYK with @sentry-junior in [#2961](https://github.com/getsentry/toolkit/pull/2961)
- List switchable accounts in the whoami hint by @BYK with @sentry-junior in [#2967](https://github.com/getsentry/toolkit/pull/2967)
- Add camelCase names for kebab-case SDK commands by @sentry-junior in [#2965](https://github.com/getsentry/toolkit/pull/2965)

### Bug Fixes 🐛

CLI fixes uploads, paths, manifests, diagnostics, and strict-mode wizards; list-result types now require XxxListItem for item access.

#### CLI

CLI fixes skip colocated test and fixture files during DSN detection, while retaining supported source files. v4 reruns multi-path uploads one directory at a time, stops on the first failure, and preserves environment-token host scoping; v3 --url also sets SENTRY\_HOST. Invalid requested debug files now warn, and exit 1 when none upload, except archive entries and non-requested embedded reads. JVM bundle manifests now match symbolic. Issue aliases use real short IDs, Hermes bytecode uploads as an empty minified source, and React Native paths are made relative. Xcode wizards work in strict mode. Issue help documents quoted search text and examples.

- Skip colocated test files in DSN auto-detection by @BYK with @sentry-junior in [#2988](https://github.com/getsentry/toolkit/pull/2988)
- Run each directory for v3 multi-path uploads, and keep env tokens scoped by @sentry-junior in [#2983](https://github.com/getsentry/toolkit/pull/2983)
- Warn on invalid debug files and fail when none upload by @sentry-junior in [#2982](https://github.com/getsentry/toolkit/pull/2982)
- Write JVM source bundle manifests symbolic can parse by @BYK with @sentry-junior in [#2976](https://github.com/getsentry/toolkit/pull/2976)
- Build issue list aliases from issue short IDs, not project IDs by @BYK with @sentry-junior in [#2964](https://github.com/getsentry/toolkit/pull/2964)
- Upload Hermes bytecode as an empty minified source by @antonis with @claude in [#2953](https://github.com/getsentry/toolkit/pull/2953)
- Patch xcode so the wizards work in strict mode by @antonis with @claude in [#2957](https://github.com/getsentry/toolkit/pull/2957)
- Strip the project root from React Native source paths by @antonis with @claude in [#2958](https://github.com/getsentry/toolkit/pull/2958)
- Mention search text in issue command help by @BYK with @sentry-junior in [#2946](https://github.com/getsentry/toolkit/pull/2946)

#### Other

- (sdk) Type list results as the envelope or array they return by @BYK with @sentry-junior in [#2947](https://github.com/getsentry/toolkit/pull/2947)

### Internal Changes 🔧

For createSentrySDK() consumers, SDK accessors move; update paths or run cli3to4 0.2.0. Configurable Symbolicator validation and MCP evaluation history improve workflows.

#### CLI

CLI validation now checks uploaded source maps and debug files with Symbolicator, with configurable binary selection through SYMBOLICATOR\_BIN. Platform-specific commands and SDK methods move into sourcemap and debug-files groups, with updated documentation and codemod support.

- Check uploaded source maps and debug files with Symbolicator by @BYK with @sentry-junior in [#2963](https://github.com/getsentry/toolkit/pull/2963)
- Move platform-specific top-level commands into their groups by @BYK with @sentry-junior in [#2962](https://github.com/getsentry/toolkit/pull/2962)

#### Other

- (evals) Upload MCP eval results to Sentry Evals by @dcramer with @sentry-junior in [#2989](https://github.com/getsentry/toolkit/pull/2989)

## 4.6.0

Developers gain optional Sentry log capture with terminal visibility, leaner CLI upgrades, better issue lookup, and clearer piping guidance.

### New Features ✨

Local runs can optionally capture wrapped-app output as Sentry logs while preserving terminal visibility.

- (local) Record the app's output as logs in local run by @BYK and @MathurAditya724 with @sentry-junior in [#2916](https://github.com/getsentry/toolkit/pull/2916)

### Bug Fixes 🐛

CLI upgrades use smaller delta assets, while issue commands improve suffix resolution and search hints.

#### CLI

Stable CLI releases now include delta patch assets, so upgrades can download smaller binary changes instead of the full release. Multi-issue CLI commands also resolve bare issue suffixes correctly for self-hosted and SaaS DSNs, while multi-word search text is distinguished from pasted issue IDs and shown in hints.

- Ship delta patches with stable releases by @BYK with @sentry-junior in [#2941](https://github.com/getsentry/toolkit/pull/2941)
- Resolve bare issue suffixes and search text in multi-issue commands by @BYK with @sentry-junior in [#2944](https://github.com/getsentry/toolkit/pull/2944)

### Documentation 📚

Documentation explains output capture, its command usage, and how piping changes terminal handling.

- (cli) Point Spotlight users at --capture-output for app logs by @MathurAditya724 with @sentry-junior in [#2945](https://github.com/getsentry/toolkit/pull/2945)

## 4.5.0

Distribution targeting filters unavailable tools and preserves unrestricted contexts; telemetry queries need identifier updates, while CLI guidance follows newest v3 release without changing checksum verification.

### New Features ✨

MCP distribution targeting now filters unavailable tools, preserves unrestricted unset contexts, and requires updating telemetry queries using older identifiers.

- (mcp) Serve tools per distribution (cli, stdio, cloud) by @dcramer with @sentry-junior in [#2938](https://github.com/getsentry/toolkit/pull/2938)

### Bug Fixes 🐛

CLI v3 escape hatches now target the newest v3 release across fallback, rename, and package guidance; checksum verification remains unchanged.

- (cli) Point v3 escape hatches at the newest 3.x release by @BYK with @sentry-junior in [#2940](https://github.com/getsentry/toolkit/pull/2940)

## 4.4.0

Local sessions gain unified access and broader browser-origin support, while repository fallback improves commits and documentation guides migration from Spotlight.

### Breaking Changes 🛠

Local sessions now use one URL, /stream/&lt;id&gt;, for sending and viewing. The old session URLs and /\_local/v1/ui/sessions are removed; viewer actions use /stream/&lt;id&gt;/ui/(reset|close|retention). Daemons started by an older CLI must be restarted after upgrading or their sessions stay hidden. local run --session and session create/view use the URL as ingestUrl and streamUrl. PHP &lt;url&gt;/stream and the DSN &lt;url&gt;/api/&lt;project&gt;/envelope/ remain supported. /stream sends the session list on connect and when sessions start or close.

- (local) Give each session one short URL and list sessions on /stream by @MathurAditya724 with @sentry-junior in [#2936](https://github.com/getsentry/toolkit/pull/2936)

### New Features ✨

Local serve and run support repeated allowed origins, enabling browser event controls from custom origins.

- (local) Add --allowed-origin by @BYK and @MathurAditya724 with @sentry-junior in [#2915](https://github.com/getsentry/toolkit/pull/2915)
- (spotlight) Add deprecated @spotlightjs/spotlight forwarder to sentry local by @BYK and @MathurAditya724 with @sentry-junior in [#2913](https://github.com/getsentry/toolkit/pull/2913)

### Bug Fixes 🐛

Explicit automatic commit setting now falls back to local Git history for certain unavailable or invalid repository integrations.

- (cli) Fall back to local git history on set-commits --auto, as v3 did by @BYK with @sentry-junior in [#2935](https://github.com/getsentry/toolkit/pull/2935)

### Documentation 📚

Migration guidance covers replacing Spotlight workflows with sentry local across commands, sessions, filtering, origins, ports, and Docker Compose.

- (cli) Add a Migrating from Spotlight guide by @BYK and @MathurAditya724 with @sentry-junior in [#2912](https://github.com/getsentry/toolkit/pull/2912)

## 4.3.0

The release clarifies CLI migration paths, hardens telemetry opt-out handling, and prevents ambiguous automation while guiding upgrades across installer and container workflows.

### New Features ✨

The installer adds a safe sentry-cli guidance shim, helping v3 scripts fail clearly while preserving existing binaries and migration aliases.

- (cli) Add a sentry-cli that says it is now sentry to the installer by @BYK with @sentry-junior in [#2930](https://github.com/getsentry/toolkit/pull/2930)

### Bug Fixes 🐛

Telemetry opt-out parsing now accepts truthy values while rejecting recognized false-like values and preserving documented precedence.

- (cli) Opt out of telemetry for any truthy DO_NOT_TRACK or SENTRY_CLI_NO_TELEMETRY by @BYK with @sentry-junior in [#2932](https://github.com/getsentry/toolkit/pull/2932)

### Documentation 📚

When no repositories match, set-commits --auto fails: use --local/--commit; plural commands need singular replacements; 4.0.x upgrade/rebuild/inject; Docker :3 or npx sentry@​4.

#### CLI

The v3 migration guide now covers set-commits --auto fallback differences, maps releases new to release create and releases propose-version to release propose-version, and documents plural-command failures. Users affected by the 4.0.0 or 4.0.1 directive bug should upgrade to 4.1.0, rebuild, and inject again. It also documents Homebrew tap trust, getsentry/sentry-cli:3 for v3 Docker users, v4 GitLab replacements, and the sentry-cli rename shim.

- Cover set-commits --auto, releases new, and the 4.0.x directive bug in the v3 guide by @BYK with @sentry-junior in [#2931](https://github.com/getsentry/toolkit/pull/2931)
- Document Homebrew tap trust and the Docker 3 tag for v3 users by @BYK with @sentry-junior in [#2928](https://github.com/getsentry/toolkit/pull/2928)

## 4.2.0

Scripts get clearer executable guidance, legacy systems receive a compatible fallback, musl setup explains dependencies, and CI avoids unnecessary first-install authentication waits.

### New Features ✨

v3 scripts invoking sentry-cli now fail clearly; update them to invoke sentry, while npm retains its existing executable.

- (cli) Fail clearly when v3 scripts call sentry-cli by @BYK with @sentry-junior in [#2929](https://github.com/getsentry/toolkit/pull/2929)

### Bug Fixes 🐛

On glibc &lt;2.28, unpinned installs use 3.8.2; pinned v4/nightlies still stop. Piped musl installs require bash; CI skips first-install login.

#### CLI

The installer now runs as POSIX sh across dash, BusyBox ash, and bash. On glibc below 2.28, unpinned installs fall back to sentry-cli 3.8.2, while pinned v4 versions and nightlies still stop; use the 3.8.2 pin on those hosts. Musl failures now report exact missing apk packages. In CI, first-install login is skipped and a hint is printed, so jobs no longer wait for OAuth expiry; stored credentials and local-terminal login are unchanged.

- Install v3 on old glibc and make the installer POSIX sh by @BYK with @sentry-junior in [#2927](https://github.com/getsentry/toolkit/pull/2927)
- Stop the installer early on old glibc and name exact musl packages by @BYK with @sentry-junior in [#2926](https://github.com/getsentry/toolkit/pull/2926)
- Skip the first-install login in CI by @BYK with @sentry-junior in [#2925](https://github.com/getsentry/toolkit/pull/2925)

## 4.1.0

Developers get more predictable CLI releases and searches, while local workflows retain compact paths and remembered editor settings.

### New Features ✨

CLI adds zstd-first releases and opt-out project defaults; Local gains compact paths and saved editor choices.

#### CLI

CLI release builds now publish zstd assets alongside gzip, with installers and upgrades trying zstd when available before gzip and raw binaries; checksum validation remains fatal, and the registry-down fallback remains gzip. Project creation adds --no-default-rules to send default\_rules: false; without it, behavior is unchanged.

- Ship zstd release downloads by @BYK with @sentry-junior in [#2923](https://github.com/getsentry/toolkit/pull/2923)
- Add --no-default-rules flag to project create by @Pybsama and @BYK with @sentry-junior in [#2661](https://github.com/getsentry/toolkit/pull/2661)

#### Local

Sentry Local now shows compact session folder names while retaining full paths in tooltips, screen-reader text, search, and unchanged JSON output; directory tables keep the most recent folders visible. Stack frames can open in Grok Build, VS Code, Zed, or Devin Desktop, with the selected editor saved as the default.

- Show the session folder name instead of the full path by @MathurAditya724 with @sentry-junior in [#2908](https://github.com/getsentry/toolkit/pull/2908)
- Pick the editor that stack frames open in by @MathurAditya724 with @sentry-junior in [#2901](https://github.com/getsentry/toolkit/pull/2901)

### Bug Fixes 🐛

CLI diagnostics improve; search\_events requires dataset, queries run as written, search\_errors forbids transformations, and three tools make transformations optional.

#### CLI

CLI errors now include normalized endpoint context, while 501 responses from non-SaaS self-hosted endpoints are silenced without silencing SaaS 501s. Formatters tolerate missing deploy environment, release version, and organization slug. Sourcemap injection preserves leading directives, Linux binaries use Node 24 for slimmer glibc images, and responses no longer crash after successful API calls when optional fields are absent.

- Tag SDK API errors with their endpoint and silence self-hosted 501s by @BYK with @sentry-junior in [#2922](https://github.com/getsentry/toolkit/pull/2922)
- Render responses that omit deploy environment, release version, or org slug by @BYK with @sentry-junior in [#2921](https://github.com/getsentry/toolkit/pull/2921)
- Keep directives first during sourcemap injection by @joaoviana and @BYK with @claude and @sentry-junior in [#2904](https://github.com/getsentry/toolkit/pull/2904)
- Build the Linux binaries on Node 24 so slim images run them by @BYK with @sentry-junior in [#2902](https://github.com/getsentry/toolkit/pull/2902)

#### Other

- (search) Run every search query as written and link the syntax docs by @dcramer with @sentry-junior in [#2846](https://github.com/getsentry/toolkit/pull/2846)

## 4.0.1

Linux distribution and local viewing gain broader access and clearer workflows, while repository safeguards and script compatibility reduce setup friction.

### New Features ✨

Linux musl binaries expand CLI distribution; Local pane sizing preserves resizing, saved widths, and one-time format migration.

- (cli) Publish the Linux musl binaries to the CDN and app:sentry-cli by @BYK with @sentry-junior in [#2900](https://github.com/getsentry/toolkit/pull/2900)
- (local) Size list panes to the window by default by @MathurAditya724 with @sentry-junior in [#2893](https://github.com/getsentry/toolkit/pull/2893)

### Bug Fixes 🐛

CLI repository, PATH, DSN, and wizard fixes accompany React Native Xcode script compatibility and argument forwarding.

#### CLI

CLI fixes improve repository matching, Windows PATH status parsing, .env DSN extraction, and wizard token-file protection. React Native Xcode now accepts a v3-style executable build-script positional argument when --build-script is absent; use --build-script when specifying the v4 form, and it takes precedence if both are provided. Remaining arguments are passed to the selected script.

- Fall back to case-insensitive origin matching and log git remote errors in resolveCommitSpec by @Pybsama in [#2754](https://github.com/getsentry/toolkit/pull/2754)
- Strip CRLF error lines and trim final status token in addToWindowsUserPath by @Pybsama in [#2753](https://github.com/getsentry/toolkit/pull/2753)
- Accept v3's build script positional in react-native xcode by @BYK with @sentry-junior in [#2899](https://github.com/getsentry/toolkit/pull/2899)
- Handle empty/exported .env DSN assignments and log non-ENOENT scan errors by @Pybsama in [#2762](https://github.com/getsentry/toolkit/pull/2762)
- Create .gitignore for the wizard's auth token file by @msonnb with @claude in [#2796](https://github.com/getsentry/toolkit/pull/2796)

### Documentation 📚

Local viewer guidance clarifies flags, connection flows, redirects, and hosted-viewer access.

- (local) Document the viewer's connect links and root redirect by @MathurAditya724 with @sentry-junior in [#2894](https://github.com/getsentry/toolkit/pull/2894)

## 4.0.0

The release tightens CLI security and targeting, changes authentication and upload workflows, expands documentation, and updates transport and upgrade behavior.

### Breaking Changes 🛠

The `getsentry/sentry-cli` Docker image is now v4, including its `latest` tag. It is built on distroless instead of Alpine, so it has no shell, and its binary moved from `/bin/sentry-cli` to `/usr/local/bin/sentry`. CI jobs that run a script inside the image, such as GitLab CI jobs, fail with `exec: "sh": executable file not found in $PATH`. To stay on v3, use `getsentry/sentry-cli:3`. From 4.8.0, the image has a BusyBox shell again, so GitLab CI jobs can use it as the job image; their scripts must call `sentry` instead of `sentry-cli`. For v4 replacements, see [Docker in the v3 migration guide](https://cli.sentry.dev/migrating-from-v3/#docker).

- Publish the CLI Docker image as getsentry/sentry-cli by @BYK with @sentry-junior in [#2513](https://github.com/getsentry/toolkit/pull/2513)

### New Features ✨

CLI, documentation, HTTP, Local, MCP, and installation updates expand setup, caching, privacy controls, developer integrations, and platform guidance.

#### CLI

CLI wizards add setup choices and non-interactive controls across Apple, Android, React Native, and other frameworks. New Linux and Windows binaries, shared upload flags, improved Docker and release assets, API checks, and platform fallbacks expand distribution. The wizard replaces its legacy interface, and login scope behavior changes for existing users and older self-hosted servers.

- Ask about Session Replay in the Apple wizard by @antonis with @sentry-junior in [#2830](https://github.com/getsentry/toolkit/pull/2830)
- Ask about Session Replay in the Android wizard by @antonis with @sentry-junior in [#2832](https://github.com/getsentry/toolkit/pull/2832)
- Ask about Profiling and add --feedback in the React Native wizard by @antonis with @sentry-junior in [#2831](https://github.com/getsentry/toolkit/pull/2831)
- Write io.sentry.data-collection.user-info in the Android wizard by @antonis with @sentry-junior in [#2807](https://github.com/getsentry/toolkit/pull/2807)
- Ship a linux-arm64-musl binary by @BYK with @sentry-junior in [#2814](https://github.com/getsentry/toolkit/pull/2814)
- Ask about tracing and profiling in the Android wizard by @antonis with @sentry-junior in [#2808](https://github.com/getsentry/toolkit/pull/2808)
- Ask about tracing and profiling in the Apple wizard by @antonis with @sentry-junior and @claude in [#2800](https://github.com/getsentry/toolkit/pull/2800)
- Wait for upload processing in CI by default by @sentry-junior in [#2794](https://github.com/getsentry/toolkit/pull/2794)
- Add --mcp/--no-mcp to answer the wizard's MCP question by @antonis with @sentry-junior in [#2789](https://github.com/getsentry/toolkit/pull/2789)
- Align --wait and --ignore-file flags across upload commands by @BYK with @sentry-junior in [#2721](https://github.com/getsentry/toolkit/pull/2721)
- Publish CLI releases under the v3 sentry-cli names by @BYK with @sentry-junior in [#2514](https://github.com/getsentry/toolkit/pull/2514)
- Warn in CI when a token without a URL claim goes to self-hosted by @BYK with @sentry-junior in [#2675](https://github.com/getsentry/toolkit/pull/2675)
- Ask about tracing in the React Native wizard by @antonis with @claude in [#2673](https://github.com/getsentry/toolkit/pull/2673)
- Answer wizard feature questions with flags by @BYK with @sentry-junior in [#2659](https://github.com/getsentry/toolkit/pull/2659)
- Note dropped data in dashboard view by @adrianviquez with @claude in [#2609](https://github.com/getsentry/toolkit/pull/2609)
- Add Nuxt and Angular to sentry wizard by @BYK with @sentry-junior in [#2525](https://github.com/getsentry/toolkit/pull/2525)
- Ship linux-x64-musl and windows-arm64 binaries by @BYK with @sentry-junior in [#2518](https://github.com/getsentry/toolkit/pull/2518)
- Check sentry api examples against the public API catalog by @BYK with @sentry-junior in [#2597](https://github.com/getsentry/toolkit/pull/2597)
- Allow repeated and combined strip flags in sourcemap upload by @BYK with @sentry-junior in [#2598](https://github.com/getsentry/toolkit/pull/2598)
- Add source maps and Cloudflare to sentry wizard by @BYK with @sentry-junior in [#2529](https://github.com/getsentry/toolkit/pull/2529)
- Add SvelteKit, Remix and React Router to sentry wizard by @BYK with @sentry-junior in [#2526](https://github.com/getsentry/toolkit/pull/2526)
- Add --app-target and --hosted-test-target to sentry wizard by @BYK with @sentry-junior in [#2574](https://github.com/getsentry/toolkit/pull/2574)
- Add Android and Flutter to sentry wizard by @BYK with @sentry-junior in [#2528](https://github.com/getsentry/toolkit/pull/2528)
- Add iOS, Apple Snapshots and React Native to sentry wizard by @BYK with @sentry-junior in [#2544](https://github.com/getsentry/toolkit/pull/2544)
- Add the wizard's shared AST and URL helpers by @BYK with @sentry-junior in [#2520](https://github.com/getsentry/toolkit/pull/2520)
- Add sentry wizard with Next.js by @BYK with @sentry-junior in [#2519](https://github.com/getsentry/toolkit/pull/2519)
- Request user_preference scopes by default by @DominikB2014 in [#2503](https://github.com/getsentry/toolkit/pull/2503)

#### CLI Docs

CLI docs now show a migration banner above page content for visitors redirected from docs.sentry.io with the from=sentry-docs query parameter; other pages are unchanged. Windows handoff installs are supported at /install.ps1/&lt;handoff code&gt;, setting and then clearing SENTRY\_HANDOFF even if installation fails. Plain /install and /install.ps1 routes are unchanged, and invalid script names or handoff codes return 404.

- Show a banner to visitors redirected from docs.sentry.io by @BYK with @sentry-junior in [#2869](https://github.com/getsentry/toolkit/pull/2869)
- Serve /install.ps1/<handoff code> with SENTRY_HANDOFF set by @evanpurkhiser with @sentry-junior in [#2429](https://github.com/getsentry/toolkit/pull/2429)

#### HTTP

@​sentry/http is introduced for shared caching and retry behavior used by the CLI and MCP. Retries replay 429 requests and only replay idempotent requests for 5xx responses, while preserving transport handling such as timeouts and credential refresh. CacheStore.deleteMatching is now optional, although the memory and CLI file stores continue to implement it.

- Make CacheStore.deleteMatching optional by @BYK with @sentry-junior in [#2550](https://github.com/getsentry/toolkit/pull/2550)
- Add @sentry/http and move CLI and MCP caching and retries onto it by @BYK with @sentry-junior in [#2509](https://github.com/getsentry/toolkit/pull/2509)

#### Local

Local adds a landing-page prompt explaining how to allow Chrome to reach localhost, including blocked-permission recovery steps. Session keys are removed from Local URLs, fragments, terminal redaction, and related output; the loopback listener and control-API bearer token remain, but any local process can read or send to sessions. sentry local serve and run now accept -o for --open. The receiver root redirects to local.sentry.dev for loopback requests and returns 404 for non-loopback hosts.

- Ask for Chrome's local network access on the landing by @MathurAditya724 with @sentry-junior in [#2890](https://github.com/getsentry/toolkit/pull/2890)
- Drop session keys from Local URLs by @MathurAditya724 with @sentry-junior in [#2886](https://github.com/getsentry/toolkit/pull/2886)
- Add -o as a short flag for --open by @MathurAditya724 with @sentry-junior in [#2888](https://github.com/getsentry/toolkit/pull/2888)
- Redirect the receiver root to the hosted viewer by @MathurAditya724 with @sentry-junior in [#2866](https://github.com/getsentry/toolkit/pull/2866)

#### MCP

Adds MCP support for approving preproduction snapshots, transformed time series for metrics, traces, and logs, and grouped issue charts. Refreshes the OAuth consent UI, broadens setup guidance to tracing and logs, and adds project-member lookup. Scope rules now derive from Sentry’s schema. Attribute search gains telemetry and leaves experimental status.

- Add approve_snapshot tool by @NicoHinderling with @sentry-junior in [#2861](https://github.com/getsentry/toolkit/pull/2861)
- Support transformed time series for metrics by @nsdeschenes with @codex in [#2837](https://github.com/getsentry/toolkit/pull/2837)
- Support transformed time series for traces and logs by @nsdeschenes with @codex in [#2836](https://github.com/getsentry/toolkit/pull/2836)
- Split an issue chart by release or another attribute by @dcramer with @sentry-junior in [#2812](https://github.com/getsentry/toolkit/pull/2812)
- Refresh the OAuth consent page by @dcramer with @sentry-junior in [#2745](https://github.com/getsentry/toolkit/pull/2745)
- Stop agents from planning errors-only Sentry setups by @wedamija with @claude in [#2705](https://github.com/getsentry/toolkit/pull/2705)
- Add find_project_members to look up assignable users and teams by @BYK with @sentry-junior in [#2614](https://github.com/getsentry/toolkit/pull/2614)
- Build the scope rules from Sentry's x-sentry-project-scope by @BYK with @sentry-junior in [#2552](https://github.com/getsentry/toolkit/pull/2552)
- Add sentry telemetry to search_attributes tool by @nikkikapadia in [#2543](https://github.com/getsentry/toolkit/pull/2543)
- Remove search_attributes experimental flag by @nikkikapadia in [#2251](https://github.com/getsentry/toolkit/pull/2251)

#### Other

- (cloudflare) Rename Cursor to Grok Build, add Antigravity, lead with Claude Code by @cleptric with @sentry-junior in [#2628](https://github.com/getsentry/toolkit/pull/2628)
- (wizard) Add deprecated @sentry/wizard forwarder to sentry wizard by @BYK with @sentry-junior in [#2530](https://github.com/getsentry/toolkit/pull/2530)

### Bug Fixes 🐛

CLI authentication, proxying, privacy, authorization, scope enforcement, lookups, and sourcemap workflows receive fixes, including SDK targeting changes requiring limitToTarget: false.

#### CI

Updates CI formatting to ignore Craft-written workspace changelogs. Token-cost reports now post or update only when MCP token or UI statistics change, while preserving view-change detection and avoiding duplicate comments.

- Ignore Craft-written changelogs in oxfmt by @BYK with @sentry-junior in [#2551](https://github.com/getsentry/toolkit/pull/2551)
- Only post the token cost comment when the MCP surface changes by @BYK with @sentry-junior in [#2533](https://github.com/getsentry/toolkit/pull/2533)

#### CLI

CLI and wizard fixes improve framework setup, source maps, proxy handling, authentication, telemetry, platform builds, and session management. Security changes protect custom headers, tokens, and trusted hosts. CI sourcemap processing now waits by default, while command validation, configuration migration, release tooling, and DSN setup become more explicit.

- Leave source maps unset in the wizard's Rollup and esbuild snippets by @msonnb with @claude in [#2834](https://github.com/getsentry/toolkit/pull/2834)
- Point the setup guide at dataCollection for JS SDK v11 by @stevezegalia with @sentry-junior in [#2860](https://github.com/getsentry/toolkit/pull/2860)
- Report org slug on CLI commands and user on sentry mcp by @jehovi with @sentry-junior in [#2885](https://github.com/getsentry/toolkit/pull/2885)
- Let the React Native wizard finish without a terminal by @antonis with @sentry-junior in [#2839](https://github.com/getsentry/toolkit/pull/2839)
- Keep the React Native wizard's auth token out of committed sentry.properties by @antonis with @sentry-junior in [#2829](https://github.com/getsentry/toolkit/pull/2829)
- Send the Flutter wizard's sample error only in debug builds by @antonis with @sentry-junior in [#2828](https://github.com/getsentry/toolkit/pull/2828)
- Warn that the Android wizard's auth token stays on this machine by @antonis with @sentry-junior and @claude in [#2806](https://github.com/getsentry/toolkit/pull/2806)
- Pick pixel chart text color from the terminal background by @JPeer264 with @claude in [#2815](https://github.com/getsentry/toolkit/pull/2815)
- Fail on plural alias subcommands and fill v3 migration guide gaps by @BYK with @sentry-junior in [#2820](https://github.com/getsentry/toolkit/pull/2820)
- Honor HTTPS_PROXY, HTTP_PROXY, and NO_PROXY by default by @BYK with @sentry-junior in [#2821](https://github.com/getsentry/toolkit/pull/2821)
- Keep the Android wizard going when ./gradlew fails by @antonis with @sentry-junior and @claude in [#2805](https://github.com/getsentry/toolkit/pull/2805)
- Find the Android app module when AGP comes from a version catalog by @antonis with @sentry-junior in [#2804](https://github.com/getsentry/toolkit/pull/2804)
- Send the Android wizard's test error once, in debuggable builds by @antonis with @sentry-junior in [#2803](https://github.com/getsentry/toolkit/pull/2803)
- Keep the iOS wizard's changes in XcodeGen's project.yml by @antonis with @sentry-junior in [#2801](https://github.com/getsentry/toolkit/pull/2801)
- Send the iOS wizard's test event only in Debug builds by @antonis with @sentry-junior in [#2798](https://github.com/getsentry/toolkit/pull/2798)
- Compile out profiling in the Apple wizard snippet on watchOS, tvOS, and visionOS by @antonis with @sentry-junior and @claude in [#2791](https://github.com/getsentry/toolkit/pull/2791)
- Warn when the iOS wizard can't link the Sentry package by @antonis with @sentry-junior in [#2792](https://github.com/getsentry/toolkit/pull/2792)
- Print a short notice from sentry init when no agent runs it by @szokeasaurusrex with @sentry-junior in [#2788](https://github.com/getsentry/toolkit/pull/2788)
- Use sentry-cocoa 9.x APIs in the Apple wizard snippets by @antonis with @sentry-junior in [#2790](https://github.com/getsentry/toolkit/pull/2790)
- Fix React Native wizard's Expo plugin setup by @antonis with @sentry-junior in [#2786](https://github.com/getsentry/toolkit/pull/2786)
- Report React Native wizard file write failures and patch scripts correctly by @antonis with @sentry-junior in [#2787](https://github.com/getsentry/toolkit/pull/2787)
- Install the React Native SDK with the package manager in Expo projects by @antonis with @sentry-junior in [#2784](https://github.com/getsentry/toolkit/pull/2784)
- Parse breaking conventional commits and close sections at higher headings in release-notes by @Pybsama in [#2694](https://github.com/getsentry/toolkit/pull/2694)
- Avoid deleting installed binary when rerunning setup --install by @Pybsama in [#2755](https://github.com/getsentry/toolkit/pull/2755)
- Do not echo raw SENTRY_CUSTOM_HEADERS segments in parse errors by @Pybsama in [#2687](https://github.com/getsentry/toolkit/pull/2687)
- Request project:releases in the default OAuth scopes by @szokeasaurusrex with @sentry-junior in [#2679](https://github.com/getsentry/toolkit/pull/2679)
- Run setup through the package manager's shim after an upgrade on Windows by @BYK with @sentry-junior in [#2627](https://github.com/getsentry/toolkit/pull/2627)
- Persist issuing OAuth client ID for token refresh by @Pybsama in [#2665](https://github.com/getsentry/toolkit/pull/2665)
- Install the React Native SDK with npx expo install in Expo projects by @antonis with @claude in [#2663](https://github.com/getsentry/toolkit/pull/2663)
- Add use_modular_headers! only below React Native 0.79 by @antonis with @claude in [#2669](https://github.com/getsentry/toolkit/pull/2669)
- Find the debug files script with Node in the React Native wizard by @antonis with @claude in [#2672](https://github.com/getsentry/toolkit/pull/2672)
- Stop the React Native wizard before installing in Spotlight mode by @antonis with @sentry-junior in [#2668](https://github.com/getsentry/toolkit/pull/2668)
- Finish .sentryclirc walk above project-root boundaries by @Pybsama and @BYK with @sentry-junior in [#2657](https://github.com/getsentry/toolkit/pull/2657)
- Skip .sentryclirc URL trust refusal when overridden by explicit env or SDK URL by @Pybsama and @BYK with @sentry-junior in [#2655](https://github.com/getsentry/toolkit/pull/2655)
- Stop the wizard with exit code 1 when it has no terminal by @antonis with @claude in [#2652](https://github.com/getsentry/toolkit/pull/2652)
- Include patch_set and full commit message in set-commits --local by @Pybsama and @BYK with @sentry-junior in [#2647](https://github.com/getsentry/toolkit/pull/2647)
- Skip a .sentryclirc token that contains a NUL byte by @BYK with @sentry-junior in [#2654](https://github.com/getsentry/toolkit/pull/2654)
- Keep failed region discovery in memory for a minute by @BYK with @sentry-junior in [#2656](https://github.com/getsentry/toolkit/pull/2656)
- Validate release API responses before formatting by @Pybsama and @BYK with @sentry-junior in [#2640](https://github.com/getsentry/toolkit/pull/2640)
- Keep SPA mode in the React Router wizard by @msonnb with @claude in [#2648](https://github.com/getsentry/toolkit/pull/2648)
- Skip instrumentation.server for SvelteKit adapters that don't support it by @msonnb with @claude in [#2649](https://github.com/getsentry/toolkit/pull/2649)
- Note production sample rates in the React Native wizard's Sentry.init by @antonis with @sentry-junior in [#2651](https://github.com/getsentry/toolkit/pull/2651)
- Stop wizard formatters failing on untracked directories by @antonis with @claude in [#2641](https://github.com/getsentry/toolkit/pull/2641)
- Treat next.config.js as ESM in type module projects by @msonnb with @claude in [#2639](https://github.com/getsentry/toolkit/pull/2639)
- Add TypeScript types to the wizard's Pages Router files by @msonnb and @Prakash-codeMaker with @claude in [#2643](https://github.com/getsentry/toolkit/pull/2643)
- Find the App file in the React Native wizard by @antonis with @claude in [#2604](https://github.com/getsentry/toolkit/pull/2604)
- Don't run wizard package installs through a shell by @BYK with @sentry-junior in [#2622](https://github.com/getsentry/toolkit/pull/2622)
- Set up Vite in the Remix wizard and pass --force through the source maps tools by @BYK with @sentry-junior in [#2607](https://github.com/getsentry/toolkit/pull/2607)
- Don't pass self-upgrade args through a shell on Windows by @BYK with @sentry-junior in [#2618](https://github.com/getsentry/toolkit/pull/2618)
- Link Seer credit errors to the auto-reload modal by @srest2021 in [#2452](https://github.com/getsentry/toolkit/pull/2452)
- Do not expose source maps in the wizard's Vite and webpack setup by @msonnb with @claude in [#2599](https://github.com/getsentry/toolkit/pull/2599)
- Bundle simple-plist's requires so the Apple and RN wizards start by @antonis with @claude in [#2603](https://github.com/getsentry/toolkit/pull/2603)
- Send a runtime-registered debug ID with upload --no-rewrite by @sentry-junior in [#2601](https://github.com/getsentry/toolkit/pull/2601)
- Drop head -n 1 from the wrangler wizard's release version by @sentry-junior in [#2600](https://github.com/getsentry/toolkit/pull/2600)
- Reuse a debug ID that a bundle only registers at runtime by @esetnik with @claude in [#2270](https://github.com/getsentry/toolkit/pull/2270)
- Skip a missing directory in sourcemap upload --allow-empty by @betegon and @BYK with @sentry-junior in [#2216](https://github.com/getsentry/toolkit/pull/2216)
- Instrument new Cloudflare workers and harden the Wrangler flow by @BYK with @sentry-junior in [#2563](https://github.com/getsentry/toolkit/pull/2563)
- Send command hints to stderr when stdout is piped by @BYK with @sentry-junior in [#2594](https://github.com/getsentry/toolkit/pull/2594)
- Use org-scoped issue routes in sentry api examples by @BYK with @sentry-junior in [#2590](https://github.com/getsentry/toolkit/pull/2590)
- Use the detected project in release create by @BYK with @sentry-junior in [#2593](https://github.com/getsentry/toolkit/pull/2593)
- Strip sources paths inside maps with --strip-prefix by @BYK with @sentry-junior in [#2584](https://github.com/getsentry/toolkit/pull/2584)
- Tighten project-scope checks for workflow detail and subpath installs by @BYK with @sentry-junior in [#2591](https://github.com/getsentry/toolkit/pull/2591)
- Resolve relative chunk-upload URLs against org region by @sentry in [#2570](https://github.com/getsentry/toolkit/pull/2570)
- Harden ported wizard codemods against real-world project shapes by @BYK with @sentry-junior in [#2565](https://github.com/getsentry/toolkit/pull/2565)
- Only treat an exact .sentryclirc line as gitignored by @BYK with @sentry-junior in [#2571](https://github.com/getsentry/toolkit/pull/2571)
- Stop requesting user_preference scopes by default by @DominikB2014 with @sentry-junior in [#2567](https://github.com/getsentry/toolkit/pull/2567)
- Use the context-scoped origin trust check in the wizard login by @BYK with @sentry-junior in [#2559](https://github.com/getsentry/toolkit/pull/2559)
- Start the set-commits fallback at the previous release by @srednoff888-art with @claude in [#2478](https://github.com/getsentry/toolkit/pull/2478)
- Send custom headers on unauthenticated requests only to logged-in hosts by @BYK with @sentry-junior in [#2548](https://github.com/getsentry/toolkit/pull/2548)
- Trust a .sentryclirc url that matches its org token's claim by @BYK with @sentry-junior in [#2538](https://github.com/getsentry/toolkit/pull/2538)
- Resolve upgrade versions from the release registry first by @BYK and @JPeer264 with @sentry-junior in [#2539](https://github.com/getsentry/toolkit/pull/2539)
- Wait for sourcemap processing in CI by @BYK with @sentry-junior in [#2507](https://github.com/getsentry/toolkit/pull/2507)
- Log progress during debug-files upload by @BYK with @sentry-junior in [#2515](https://github.com/getsentry/toolkit/pull/2515)
- Show slugs instead of numeric IDs in debug-files upload by @BYK with @sentry-junior in [#2517](https://github.com/getsentry/toolkit/pull/2517)
- Show group help for `sentry <group> help` in every group by @sergical with @sentry-junior in [#2464](https://github.com/getsentry/toolkit/pull/2464)
- Reuse the open session in sentry local run --session by @MathurAditya724 with @sentry-junior in [#2484](https://github.com/getsentry/toolkit/pull/2484)
- Show whether a DSN key is active in the sentry init guide by @antonis with @claude in [#2498](https://github.com/getsentry/toolkit/pull/2498)

#### Local

The local viewer connects automatically only from an explicit link; otherwise it shows a connection screen and no longer saves receivers, sessions, or connection history. Tail output now identifies truncated, undecodable envelopes while preserving raw bytes and existing JSON and HTTP behavior.

- Connect only from a link, and stop saving receivers by @MathurAditya724 with @sentry-junior in [#2865](https://github.com/getsentry/toolkit/pull/2865)
- Say when an envelope could not be decoded by @MathurAditya724 with @sentry-junior in [#2868](https://github.com/getsentry/toolkit/pull/2868)

#### MCP

MCP now explains project-creation permission failures, accepts real Sentry response shapes, protects customer-key lookups, and normalizes project scopes. Transport checks enforce organization and project boundaries, including ID-only issues, events, traces, and replays. Direct-token failures identify rejected tokens, output schemas tolerate added fields, and search-attributes returns structured JSON.

- Explain create_project 403 when member project creation is off by @dcramer with @sentry-junior in [#2848](https://github.com/getsentry/toolkit/pull/2848)
- Accept response shapes Sentry actually returns by @dcramer with @sentry-junior in [#2810](https://github.com/getsentry/toolkit/pull/2810)
- Ignore Object.prototype keys in lookup tables by @dcramer with @sentry-junior in [#2681](https://github.com/getsentry/toolkit/pull/2681)
- Use the project slug when the scope names a project by ID by @BYK with @sentry-junior in [#2613](https://github.com/getsentry/toolkit/pull/2613)
- Tell direct-token clients to replace a rejected token by @sentry-junior in [#2496](https://github.com/getsentry/toolkit/pull/2496)
- Enforce the session scope in the API transport by @BYK with @sentry-junior in [#2549](https://github.com/getsentry/toolkit/pull/2549)
- Check events, traces and replays an ID alone names against the session's project by @BYK with @sentry-junior in [#2541](https://github.com/getsentry/toolkit/pull/2541)
- Check an issue an ID alone names against the session's project by @BYK with @sentry-junior in [#2527](https://github.com/getsentry/toolkit/pull/2527)
- List output schemas with open objects by @shayna-ch with @sentry-junior in [#2450](https://github.com/getsentry/toolkit/pull/2450)
- Search-attributes output schema instead of output text by @nikkikapadia in [#2490](https://github.com/getsentry/toolkit/pull/2490)

#### Sourcemap

Sourcemap uploads now compress files inside artifact ZIPs, reducing stored bundle size and chunk requests. Upload --no-rewrite preserves existing debug IDs from JavaScript comments or source maps and sends them on both entries without modifying files; pairs without IDs remain unchanged.

- Keep artifact bundles compressed at rest by @lcian with @sentry-junior in [#2546](https://github.com/getsentry/toolkit/pull/2546)
- Keep existing debug IDs with upload --no-rewrite by @BYK with @sentry-junior in [#2524](https://github.com/getsentry/toolkit/pull/2524)

#### Other

- (cloudflare) Say on the consent screen that traces cross projects by @geoffg-sentry with @sentry-junior in [#2611](https://github.com/getsentry/toolkit/pull/2611)
- (oauth) Render CIMD metadata failures locally instead of 500 by @betegon with @sentry-junior in [#2283](https://github.com/getsentry/toolkit/pull/2283)

### Documentation 📚

Documentation now tells agents to search package-wide for existing helpers, explains the CLI host trust model, and adds CONTRIBUTING.md rules for outside pull requests, including a 10-open-non-draft limit enforced by maintainers. The trust guidance states that .sentryclirc URLs are never trust sources because the working tree may be controlled by others. SENTRY\_HOST and SENTRY\_URL may scope a token without a claim because they come from the command runner. CI environment injection is an accepted risk; use sntrys\_ tokens as the mitigation.

- (agents) Steer agents to search for existing helpers before writing one by @antonis with @claude in [#2634](https://github.com/getsentry/toolkit/pull/2634)
- (security) Record the CLI host trust model by @BYK with @sentry-junior in [#2662](https://github.com/getsentry/toolkit/pull/2662)
- Add CONTRIBUTING.md with rules for outside pull requests by @BYK with @sentry-junior in [#2785](https://github.com/getsentry/toolkit/pull/2785)

### Internal Changes 🔧

CLI upgrades, transport retries, dependency versions, and test coverage receive targeted maintenance changes.

#### CLI

CLI internals consolidate Git, file, upload-flag, and filesystem helpers, while wizard prompts and project discovery use shared implementations. Fossilize now selects the newest available LTS for linux-arm64-musl. Debug-ID hashing and registration checks are faster without behavior changes. Wizard help, end-to-end coverage, environment-dependent tests, ZIP assertions, and dashboard tests are updated for stability. Upgrade fallback removal means explicit downgrades to 0.45.0 or older no longer resolve. Seer credit wording changes without altering the reason, name, or exit code.

- Use the shared git helpers in the wizards by @MathurAditya724 with @sentry-junior in [#2889](https://github.com/getsentry/toolkit/pull/2889)
- Let fossilize pick the Node version for linux-arm64-musl by @sentry-junior in [#2871](https://github.com/getsentry/toolkit/pull/2871)
- Share the sourcemap --ext and --ignore flags by @sentry-junior in [#2824](https://github.com/getsentry/toolkit/pull/2824)
- Drop the getters from the wizard's clack wrapper by @antonis with @claude in [#2658](https://github.com/getsentry/toolkit/pull/2658)
- Drop the wizards' own file finders and tinyglobby by @BYK with @sentry-junior in [#2645](https://github.com/getsentry/toolkit/pull/2645)
- Move the generic file helpers out of src/lib/dsn by @BYK with @sentry-junior in [#2644](https://github.com/getsentry/toolkit/pull/2644)
- Hash debug ID input without concatenating it by @BYK with @sentry-junior in [#2602](https://github.com/getsentry/toolkit/pull/2602)
- Update wizard help snapshot for the Apple target flags by @sentry-junior in [#2578](https://github.com/getsentry/toolkit/pull/2578)
- Run wizard e2e on pushes to main too by @sentry-junior in [#2577](https://github.com/getsentry/toolkit/pull/2577)
- Run sentry wizard e2e tests in toolkit by @BYK with @sentry-junior in [#2547](https://github.com/getsentry/toolkit/pull/2547)
- Fix env- and Node-dependent test failures, drop ~/src/sentry path by @dcramer with @sentry-junior in [#2457](https://github.com/getsentry/toolkit/pull/2457)
- Compare the 1 MB zip round trip natively by @BYK with @sentry-junior in [#2522](https://github.com/getsentry/toolkit/pull/2522)
- Run dashboard preservation tests in process by @BYK with @sentry-junior in [#2523](https://github.com/getsentry/toolkit/pull/2523)
- Drop the getsentry/cli upgrade fallback by @BYK with @sentry-junior in [#2516](https://github.com/getsentry/toolkit/pull/2516)
- Say "not enough credits" instead of "out of credits" by @suejungshin with @sentry-junior in [#2506](https://github.com/getsentry/toolkit/pull/2506)

#### Deps

Updated the Sentry JavaScript SDK packages from 11.12.0 to 11.23.0, including Cloudflare, core, Node, React, Vite, and Astro integrations, with related lockfile dependencies also refreshed. Pinned @​sentry/api versions 3.14.1, 3.6.0, 3.4.1, and 3.2.0 for CI release checks. Updated the wizard’s Next.js test applications from 16.4.1 to 16.4.5, 15.5.28 to 15.5.29, and 14.2.35 to 15.5.29. Also refreshed cross-spawn from 7.0.6 to 7.1.2, glob from 14.0.4 to 14.0.7, and react-router from 7.18.4 to 7.18.5.

- Bump Sentry JavaScript SDK to 11.23.0 by @andreiborza with @sentry-junior in [#2817](https://github.com/getsentry/toolkit/pull/2817)
- Bump @sentry/api to 3.14.1 by @sentry-release-bot and @github-actions in [#2666](https://github.com/getsentry/toolkit/pull/2666)
- Bump next from 16.4.1 to 16.4.5 in /packages/cli/test/wizard-e2e/test-applications/nextjs-16-test-app by @dependabot in [#2575](https://github.com/getsentry/toolkit/pull/2575)
- Bump next from 15.5.28 to 15.5.29 in /packages/cli/test/wizard-e2e/test-applications/nextjs-15-test-app by @dependabot in [#2626](https://github.com/getsentry/toolkit/pull/2626)
- Bump cross-spawn from 7.0.6 to 7.1.2 by @dependabot in [#2632](https://github.com/getsentry/toolkit/pull/2632)
- Bump glob from 14.0.4 to 14.0.7 by @dependabot in [#2633](https://github.com/getsentry/toolkit/pull/2633)
- Bump react-router from 7.18.4 to 7.18.5 by @dependabot in [#2631](https://github.com/getsentry/toolkit/pull/2631)
- Bump next from 14.2.35 to 15.5.29 in /packages/cli/test/wizard-e2e/test-applications/nextjs-14-test-app by @dependabot in [#2588](https://github.com/getsentry/toolkit/pull/2588)
- Bump @sentry/api to 3.6.0 by @BYK with @sentry-release-bot, @github-actions and @sentry-junior in [#2586](https://github.com/getsentry/toolkit/pull/2586)
- Bump @sentry/api to 3.4.1 by @sentry-release-bot and @github-actions in [#2568](https://github.com/getsentry/toolkit/pull/2568)
- Bump @sentry/api to 3.2.0 by @BYK with @sentry-release-bot and @sentry-junior in [#2447](https://github.com/getsentry/toolkit/pull/2447)

#### Other

- (ci) Handle ENOENT instead of existsSync in token cost comment script by @sentry-junior in [#2535](https://github.com/getsentry/toolkit/pull/2535)
- (evals) Bump @sentry/roach to 0.4.0 by @dcramer with @sentry-junior in [#2630](https://github.com/getsentry/toolkit/pull/2630)
- (http) Retry Sentry API requests through @sentry/api 3's retry hook by @BYK with @sentry-junior in [#2542](https://github.com/getsentry/toolkit/pull/2542)
- (wizard) Drop the Next 14 e2e app (Next 14 is EOL) by @sentry-junior in [#2624](https://github.com/getsentry/toolkit/pull/2624)
- Share one reason for awaits in while loops by @BYK with @sentry-junior in [#2799](https://github.com/getsentry/toolkit/pull/2799)
- Lint tests for awaits in loops and fix #2773 review by @BYK with @sentry-junior in [#2793](https://github.com/getsentry/toolkit/pull/2793)
- Add mapBounded and lint against await in loops by @BYK with @sentry-junior in [#2773](https://github.com/getsentry/toolkit/pull/2773)
- Fix the related-issues snapshots and Nuxt wizard scope check on main by @Christinarlong with @sentry-junior in [#2610](https://github.com/getsentry/toolkit/pull/2610)
- Run lean workspace checks on merge queue entries by @BYK with @sentry-junior in [#2560](https://github.com/getsentry/toolkit/pull/2560)

## 0.51.0

Developer workflows gain broader setup, chart, authentication, deployment, and issue handling, while fixes and tooling updates improve consistency and correctness.

### New Features ✨

CLI setup and detection, stable MCP charts, and OAuth hint forwarding expand developer workflows.

#### CLI

CLI handoffs can use device approval when a claim lacks a setup code, printing the approval URL and code before continuing setup. \`sentry log tail -f\` consistently means \`--fresh\`, while streaming commands return asynchronous output. The init guide adds platform-specific mobile setup, verification steps, and auth-token guidance. \`sentry local run\` detects Rust, Ruby, Laravel, Rails, and Rack projects with defined fallbacks; use \`--\` to override detection.

- Use device approval for remote agent handoffs by @evanpurkhiser in [#2479](https://github.com/getsentry/toolkit/pull/2479)
- Stream logs with sentry log tail so -f always means --fresh by @BYK with @sentry-junior in [#2442](https://github.com/getsentry/toolkit/pull/2442)
- Add mobile setup and verification to the sentry init guide by @antonis and @claude in [#2375](https://github.com/getsentry/toolkit/pull/2375)
- Detect Rust, Ruby, and Laravel apps in local run by @MathurAditya724 with @sentry-junior in [#2390](https://github.com/getsentry/toolkit/pull/2390)

#### MCP

MCP charting expands from experimental to stable sessions, with inline Sentry and issue charts plus text and structured fallbacks. Issue charts show events and affected users, while positive issue filters on the general chart tool are rejected with guidance to use the issue tool. Chart range changes update model context, and hosts supporting fullscreen can display charts in fullscreen. Related-issue side quests now record listed issue IDs and open-issue counts on spans.

- Ship the chart tools to stable sessions by @dcramer with @sentry-junior in [#2473](https://github.com/getsentry/toolkit/pull/2473)
- Chart an issue's events and users with render_issue_chart by @dcramer with @sentry-junior in [#2455](https://github.com/getsentry/toolkit/pull/2455)
- Tell the model about chart range changes and add fullscreen by @sentry-junior in [#2456](https://github.com/getsentry/toolkit/pull/2456)
- Render Sentry time series charts inline in MCP Apps hosts by @dcramer with @sentry-junior in [#2413](https://github.com/getsentry/toolkit/pull/2413)
- Record which related issues the side quest lists, and how many are open by @Christinarlong with @sentry-junior in [#2387](https://github.com/getsentry/toolkit/pull/2387)

#### Other

- (oauth) Forward idp_hint to Sentry sign-in by @dcramer with @sentry-junior in [#2448](https://github.com/getsentry/toolkit/pull/2448)

### Bug Fixes 🐛

CLI, viewer, OAuth, deployment, chart, and issue-command fixes correct data, errors, traffic rollout, and responses.

#### CLI

CLI fixes improve local replay, session, and event handling. Replay records expose replay\_id and segment\_id, duplicate retained-ID envelopes are suppressed, IPA permissions are preserved, and invalid or oversized uploads report clearer errors. Local runs reject unusable ports, --timeout stops exit 124, and non-terminal runs stop the whole process group. Event lookup, session selection, telemetry verification, snapshot uploads, span naming, and envelope responses are corrected. When close, reset, or retention operations are ambiguous, specify an ID.

- Add replay and segment IDs to sentry local replay records by @MathurAditya724 with @sentry-junior in [#2483](https://github.com/getsentry/toolkit/pull/2483)
- Keep one copy of a resent event in sentry local by @MathurAditya724 with @sentry-junior in [#2480](https://github.com/getsentry/toolkit/pull/2480)
- Preserve file permissions in IPA uploads by @lcian and @codex in [#2461](https://github.com/getsentry/toolkit/pull/2461)
- Don't attach local run to a port that never answers HTTP by @MathurAditya724 with @sentry-junior in [#2437](https://github.com/getsentry/toolkit/pull/2437)
- Reject bodies that are not envelopes by @MathurAditya724 and @codex with @sentry-junior in [#2436](https://github.com/getsentry/toolkit/pull/2436)
- Send snapshot uploads over HTTP/1.1 to stop HTTP/2 stream resets by @lcian in [#2439](https://github.com/getsentry/toolkit/pull/2439)
- Resolve a reused Local session name to its newest open session by @MathurAditya724 with @sentry-junior in [#2435](https://github.com/getsentry/toolkit/pull/2435)
- Verify only on telemetry that matches the filters by @MathurAditya724 with @sentry-junior in [#2430](https://github.com/getsentry/toolkit/pull/2430)
- Exit 124 when local run --timeout stops the app by @MathurAditya724 with @sentry-junior in [#2434](https://github.com/getsentry/toolkit/pull/2434)
- Don't attach local run or serve to a non-receiver on the port by @MathurAditya724 with @sentry-junior in [#2433](https://github.com/getsentry/toolkit/pull/2433)
- Answer accepted envelopes with 200 and the event ID by @MathurAditya724 with @sentry-junior in [#2432](https://github.com/getsentry/toolkit/pull/2432)
- Make event ID prefixes unique without case by @MathurAditya724 with @sentry-junior in [#2427](https://github.com/getsentry/toolkit/pull/2427)
- Drop the DSN header from session envelopes by @MathurAditya724 with @sentry-junior in [#2423](https://github.com/getsentry/toolkit/pull/2423)
- Stop the whole app when local run exits without a terminal by @MathurAditya724 with @sentry-junior in [#2420](https://github.com/getsentry/toolkit/pull/2420)
- Keep custom browser span names when no op is set by @MathurAditya724 with @sentry-junior in [#2399](https://github.com/getsentry/toolkit/pull/2399)
- Serve Python apps built by any factory call in local run by @MathurAditya724 with @sentry-junior in [#2395](https://github.com/getsentry/toolkit/pull/2395)
- Keep server-only SDKs out of [BROWSER] and share span segment rules by @MathurAditya724 with @sentry-junior in [#2389](https://github.com/getsentry/toolkit/pull/2389)
- Show oversized drops that finish after a session closes by @MathurAditya724 with @sentry-junior in [#2400](https://github.com/getsentry/toolkit/pull/2400)
- Warn that hard-coded SDKs miss the free-port fallback by @MathurAditya724 with @sentry-junior in [#2398](https://github.com/getsentry/toolkit/pull/2398)
- Open a replay's first segment from its bare ID in local event view by @MathurAditya724 with @sentry-junior in [#2397](https://github.com/getsentry/toolkit/pull/2397)
- Accept /stream and DSN envelope posts under a session ingest URL by @sentry-junior in [#2396](https://github.com/getsentry/toolkit/pull/2396)
- Keep SDK log attributes log-only in sentry local by @MathurAditya724 with @sentry-junior in [#2394](https://github.com/getsentry/toolkit/pull/2394)
- Make sentry local list and event view easier to use by @MathurAditya724 with @sentry-junior in [#2380](https://github.com/getsentry/toolkit/pull/2380)

#### Local

Local viewer and event-list fixes align labels, counts, titles, and trace behavior across SDK data. Go exception-list payloads and Ruby titles are handled correctly, non-string untyped exception values are no longer treated as messages, and HTTP target selection is shared between the CLI and viewer. Trace errors are counted once, method-only segments gain route or path labels, sampled-function controls and search behave more precisely, and session links open the intended session without exposing capabilities.

- Title and count span batches in event list like the tail by @MathurAditya724 with @sentry-junior in [#2485](https://github.com/getsentry/toolkit/pull/2485)
- Open the linked session from a session's viewer link by @MathurAditya724 with @sentry-junior in [#2482](https://github.com/getsentry/toolkit/pull/2482)
- Title feedback in event list with its message by @MathurAditya724 with @sentry-junior in [#2481](https://github.com/getsentry/toolkit/pull/2481)
- Trim Ruby class names on multi-line messages and match viewer titles by @MathurAditya724 with @sentry-junior in [#2424](https://github.com/getsentry/toolkit/pull/2424)
- Read Go exception lists and Ruby exception titles by @MathurAditya724 with @sentry-junior in [#2419](https://github.com/getsentry/toolkit/pull/2419)
- Treat only string exception values as message text by @MathurAditya724 with @sentry-junior in [#2418](https://github.com/getsentry/toolkit/pull/2418)
- Share the HTTP target order and tidy trace review follow-ups by @MathurAditya724 with @sentry-junior in [#2391](https://github.com/getsentry/toolkit/pull/2391)
- Count trace errors once and label method-only segments by @MathurAditya724 with @sentry-junior in [#2372](https://github.com/getsentry/toolkit/pull/2372)

#### OAuth

OAuth handling now relays validated upstream authorization failures to MCP clients as RFC 6749 error redirects, preserving state and issuer data; invalid state, approval, or redirect checks still return local errors without redirecting. Resource indicators that differ only by query strings or trailing slashes are treated as the same resource, improving login, refresh, and token-audience matching.

- Relay upstream authorization errors to the MCP client by @dcramer with @sentry-junior in [#2330](https://github.com/getsentry/toolkit/pull/2330)
- Match resource indicators that differ only by query or trailing slash by @dcramer with @sentry-junior in [#2410](https://github.com/getsentry/toolkit/pull/2410)

#### Other

- (cli-docs) Serve the browser install page as HTML by @BYK with @sentry-junior in [#2405](https://github.com/getsentry/toolkit/pull/2405)
- (deploy) Wait until Cloudflare serves a version before deploying it by @dcramer with @sentry-junior in [#2438](https://github.com/getsentry/toolkit/pull/2438)
- (mcp) Chart the busiest groups and keep empty buckets empty by @dcramer with @sentry-junior in [#2453](https://github.com/getsentry/toolkit/pull/2453)
- (seer) Support single-run Autofix responses by @NicoHinderling in [#2407](https://github.com/getsentry/toolkit/pull/2407)

### Internal Changes 🔧

Lint, installation, dependency, workflow, MCP output, and regression-test updates improve consistency across development tooling.

#### Lint

Lint coverage expands with getsentry/sentry-compatible rules, including only-throw-error, prefer-optional-chain, and no-unnecessary-condition across the remaining applicable packages. Existing violations are fixed, and narrowed unknown values are typed as errors where required.

- Enable getsentry/sentry rules with few violations by @JoshuaKGoldberg and @claude in [#2181](https://github.com/getsentry/toolkit/pull/2181)
- Enable only-throw-error by @JoshuaKGoldberg and @claude in [#2182](https://github.com/getsentry/toolkit/pull/2182)
- Enable prefer-optional-chain by @JoshuaKGoldberg and @claude in [#2179](https://github.com/getsentry/toolkit/pull/2179)
- Enable no-unnecessary-condition in remaining packages by @JoshuaKGoldberg and @claude in [#2178](https://github.com/getsentry/toolkit/pull/2178)

#### Other

- (cli) Make the install scripts readable top to bottom by @evanpurkhiser and @BYK with @sentry-junior in [#2404](https://github.com/getsentry/toolkit/pull/2404)
- (deps) Bump @sentry/api to 2.15.0 by @sentry-release-bot and @github-actions in [#2386](https://github.com/getsentry/toolkit/pull/2386)
- (github) Close PRs with no activity after 5 days by @dcramer with @sentry-junior in [#2408](https://github.com/getsentry/toolkit/pull/2408)
- (mcp) Delete the markdown get_issue_details path after the flip proves out by @dcramer, @BYK and @shayna-ch with @sentry-junior in [#2064](https://github.com/getsentry/toolkit/pull/2064)
- (toolkit-core) Share stats period helpers across CLI and MCP by @BYK with @sentry-junior in [#1831](https://github.com/getsentry/toolkit/pull/1831)
- Cover the strict-policy fixes and close their typing gaps by @joshuarli and @claude in [#2406](https://github.com/getsentry/toolkit/pull/2406)
- Move to TypeScript 7, pnpm 12 and a shared strict policy by @JoshuaKGoldberg, @claude and @joshuarli with @sentry-junior in [#2266](https://github.com/getsentry/toolkit/pull/2266)

## 0.50.0

CLI, integrations, dashboards, documentation, and ownership updates broaden workflows while changing structured outputs, model defaults, routing, and TypeScript compatibility requirements.

### New Features ✨

CLI, event inspection, routing, MCP tools, dashboards, setup docs, and Sentry Local expand; experimental structured sessions must read sideQuests instead of concerns.

#### Cli

CLI setup now claims agent handoffs for the intended account and host, shows account context, and keeps codes out of logs and errors. Local event listings and views include richer event, span, log, and session details with clearer missing-session errors. SDK requests follow Sentry-declared silo routing, while org-scoped requests resolve to the organization’s region; a lint rule limits manual API calls to documented exceptions. Dashboard output shows incomplete buckets and ingestion delay. Seer reports credit exhaustion distinctly when the feature flag is enabled. Detected agents are prompted to report CLI friction. Login accepts an email hint, with compatibility for older servers. Search mode improves camelCase word starts and Junior-aligned scatter and typo ranking.

- Show account context after setup-code authentication by @evanpurkhiser in [#2384](https://github.com/getsentry/toolkit/pull/2384)
- Claim Sentry agent handoffs during setup by @evanpurkhiser in [#2320](https://github.com/getsentry/toolkit/pull/2320)
- Summarize each entry in sentry local event list by @MathurAditya724 with @sentry-junior in [#2344](https://github.com/getsentry/toolkit/pull/2344)
- Route SDK operations by Sentry's declared silo by @BYK with @sentry-junior in [#2323](https://github.com/getsentry/toolkit/pull/2323)
- Lint against manual Sentry API requests by @sentry-junior in [#2292](https://github.com/getsentry/toolkit/pull/2292)
- Show incomplete buckets and ingestion delay in dashboard view by @edwardgou-sentry in [#1905](https://github.com/getsentry/toolkit/pull/1905)
- Tell users when Seer is out of credits by @jaydgoss in [#2150](https://github.com/getsentry/toolkit/pull/2150)
- Ask agents to report CLI friction from error output by @betegon with @sentry-junior in [#2134](https://github.com/getsentry/toolkit/pull/2134)
- Send login_hint with sentry auth login <email> by @BYK with @sentry-junior in [#1580](https://github.com/getsentry/toolkit/pull/1580)
- Treat camelCase capitals as word starts in search mode by @BYK with @sentry-junior in [#2099](https://github.com/getsentry/toolkit/pull/2099)
- Score search mode the same way as the Junior quick switcher by @BYK with @sentry-junior in [#2092](https://github.com/getsentry/toolkit/pull/2092)
- Route org-scoped SDK requests with @sentry/api resolveBaseUrl by @BYK with @sentry-junior in [#1979](https://github.com/getsentry/toolkit/pull/1979)

#### Mcp

MCP adds find\_related\_issues for similar-stacktrace, contributing, and same-trace issues, plus release or commit resolution through update\_issue. Structured get\_issue\_details now supports every event type experimentally and is stable for clients, with JSON output and outputSchema. Tool cancellation now aborts API requests, polling, retries, fetches, and embedded model calls. Issue details surface source-map warnings, while side quests replace verbose concerns in experimental structured sessions. Analytics record shown and capped side quests as span attributes and metrics. Responses can suggest submitting feedback for likely MCP failures under specific conditions. OIDC account selection now honors prompt values such as select\_account and consent.

- Add find_related_issues tool by @Christinarlong, @claude and @dcramer with @sentry-junior in [#2300](https://github.com/getsentry/toolkit/pull/2300)
- Graduate structured get_issue_details to stable sessions by @dcramer, @BYK and @shayna-ch with @sentry-junior in [#2042](https://github.com/getsentry/toolkit/pull/2042)
- Pass MCP tool call cancellation to Sentry API requests by @BYK with @sentry-junior in [#2289](https://github.com/getsentry/toolkit/pull/2289)
- Record side quests as span attributes and a metric by @sentry-junior in [#2259](https://github.com/getsentry/toolkit/pull/2259)
- Replace issue details concerns with side quests by @dcramer with @sentry-junior in [#2258](https://github.com/getsentry/toolkit/pull/2258)
- Warn when JavaScript source maps failed in issue details by @claude with @sentry-junior in [#2252](https://github.com/getsentry/toolkit/pull/2252)
- Suggest agent feedback where Sentry MCP likely failed by @dcramer and @scttcper with @sentry-junior in [#2224](https://github.com/getsentry/toolkit/pull/2224)
- Return structured get_issue_details for every event type by @dcramer, @shayna-ch and @claude with @sentry-junior in [#2041](https://github.com/getsentry/toolkit/pull/2041)
- Resolve issues in a release or commit with update_issue by @bruno-garcia and @BYK with @sentry-junior in [#2098](https://github.com/getsentry/toolkit/pull/2098)
- Honor OIDC prompt to let clients pick a Sentry account by @claude with @sentry-junior in [#1971](https://github.com/getsentry/toolkit/pull/1971)

#### Other

- (cli-docs) Serve /install/<handoff code> with SENTRY_HANDOFF set by @evanpurkhiser with @sentry-junior in [#2354](https://github.com/getsentry/toolkit/pull/2354)
- (cloudflare) Replace the Stdio setup flow with a CLI-first flow by @dcramer with @sentry-junior in [#1981](https://github.com/getsentry/toolkit/pull/1981)
- (dashboards) Describe saved widget transformations by @nsdeschenes and @codex with @sentry-junior in [#2114](https://github.com/getsentry/toolkit/pull/2114)
- (local) Process telemetry without the Spotlight dependency by @MathurAditya724 and @codex in [#1940](https://github.com/getsentry/toolkit/pull/1940)

### Bug Fixes 🐛

CLI output, identifiers, event views, ANSI handling, Python and framework detection, decoding, validation, uploads, retries, sourcemaps, telemetry, and issue or DSN lookups are more robust. JSON message events now use type "message" and omit error\_type; replay scripts must use &lt;replay\_id&gt;:&lt;segment\_id&gt;, and SDK attributes require -a. Dashboard JSON consumers must null-check missing values. Chunk uploads allow 120 seconds per attempt. Local improves timestamps, durations, trace counts, labels, accessibility, and navigation. Dependency updates address audit advisories. MCP changes the Anthropic default and clarifies permission errors. Seer distinguishes spend limits and setup-blocking 409s. Verification timeouts remain fail-open warnings, and Autofix views show single-run root causes.

#### Cli

CLI output more accurately labels replay and event data, hides SDK attributes and ANSI codes by default, and improves JSON identifiers and event views. Python detection and FastAPI, Flask, factory, local-run, verification, port, timeout, daemon, signal, Windows, installer, libc, and debug-ID handling are more robust. Decoding preserves replay items and Perfetto metadata; errors better explain authentication, organizations, scopes, commands, networks, and user-input validation. Uploads, endpoint templating, retries, chunking, sourcemaps, telemetry, and issue or DSN lookups are improved. In JSON, message events use type "message" and omit error\_type; consumers must update accordingly. Replay scripts must use the new &lt;replay\_id&gt;:&lt;segment\_id&gt; identifier. Scripts needing SDK log attributes must pass -a. Dashboard JSON consumers must null-check widget values because missing measurements remain null. On SaaS, issue and DSN lookups use org-scoped routes; only non-SaaS hosts fall back when dsn-lookup is unavailable. Chunk-upload attempts now allow 120 seconds, and sensitive run tokens and unknown-command arguments are redacted.

- Tag browser spans and logs, and clean up frame hints in the tail by @MathurAditya724 with @sentry-junior in [#2374](https://github.com/getsentry/toolkit/pull/2374)
- Stop guessing Python apps from docstrings and plain variables by @MathurAditya724 with @sentry-junior in [#2368](https://github.com/getsentry/toolkit/pull/2368)
- Summarize sentry local event list batches by what matters by @MathurAditya724 with @sentry-junior in [#2377](https://github.com/getsentry/toolkit/pull/2377)
- Make local run and --verify messages say what to do by @MathurAditya724 with @sentry-junior in [#2370](https://github.com/getsentry/toolkit/pull/2370)
- Hide SDK log attributes and ANSI codes in sentry local output by @MathurAditya724 with @sentry-junior in [#2369](https://github.com/getsentry/toolkit/pull/2369)
- Show one tail line per segment for streamed spans by @MathurAditya724 with @sentry-junior in [#2367](https://github.com/getsentry/toolkit/pull/2367)
- Stop sentry local output from leaking or hiding things by @MathurAditya724 and @codex with @sentry-junior in [#2347](https://github.com/getsentry/toolkit/pull/2347)
- Let local run --verify work while the daemon holds the port by @MathurAditya724 and @codex with @sentry-junior in [#2346](https://github.com/getsentry/toolkit/pull/2346)
- Run Python apps with the project venv in local run by @MathurAditya724 with @sentry-junior in [#2349](https://github.com/getsentry/toolkit/pull/2349)
- Tell local run when the daemon stops under its session by @MathurAditya724 with @sentry-junior in [#2348](https://github.com/getsentry/toolkit/pull/2348)
- Send Ctrl-C to the app once and exit quietly in local run by @MathurAditya724 with @sentry-junior in [#2343](https://github.com/getsentry/toolkit/pull/2343)
- Label sentry local messages, frames, and sources correctly by @MathurAditya724 with @sentry-junior in [#2339](https://github.com/getsentry/toolkit/pull/2339)
- Drop sentry local's own ingest spans before retention by @MathurAditya724 with @sentry-junior in [#2342](https://github.com/getsentry/toolkit/pull/2342)
- Show the SDK setup that sentry local run needs by @MathurAditya724 with @sentry-junior in [#2338](https://github.com/getsentry/toolkit/pull/2338)
- Decode replay and Perfetto envelopes in sentry local by @MathurAditya724 with @sentry-junior in [#2334](https://github.com/getsentry/toolkit/pull/2334)
- Stop reporting expected sentry local outcomes as CLI errors by @MathurAditya724 with @sentry-junior in [#2317](https://github.com/getsentry/toolkit/pull/2317)
- Report a missing command in local run as command not found by @MathurAditya724 with @sentry-junior in [#2308](https://github.com/getsentry/toolkit/pull/2308)
- Keep searching PATH when an entry cannot be read by @MathurAditya724 with @sentry-junior in [#2329](https://github.com/getsentry/toolkit/pull/2329)
- Report a busy Local daemon port as a clear error by @MathurAditya724 with @sentry-junior in [#2310](https://github.com/getsentry/toolkit/pull/2310)
- Recover Local daemon discovery after PID reuse by @MathurAditya724 with @sentry-junior in [#2311](https://github.com/getsentry/toolkit/pull/2311)
- Run Windows .cmd and .bat commands in local run by @MathurAditya724 with @sentry-junior in [#2309](https://github.com/getsentry/toolkit/pull/2309)
- Format conversation list timestamps as milliseconds by @sergical and @codex in [#2297](https://github.com/getsentry/toolkit/pull/2297)
- Make installer failures actionable by @betegon and @BYK with @sentry-junior in [#2286](https://github.com/getsentry/toolkit/pull/2286)
- Keep the network cause when issue list wraps a fetch failure by @betegon with @sentry-junior in [#2281](https://github.com/getsentry/toolkit/pull/2281)
- Detect glibc systems that also have musl installed by @akhilnarang, @claude and @BYK with @sentry-junior in [#2250](https://github.com/getsentry/toolkit/pull/2250)
- Recognize debug ID snippets from Oxc and React Native Metro by @esetnik, @claude and @BYK with @sentry-junior in [#2268](https://github.com/getsentry/toolkit/pull/2268)
- Make the auth denied message friendlier by @BYK with @sentry-junior in [#2235](https://github.com/getsentry/toolkit/pull/2235)
- Load lazy relative requires through Vite's module graph in tests by @claude with @sentry-junior in [#2221](https://github.com/getsentry/toolkit/pull/2221)
- Run the CLI from source with tsx's ESM loader only by @BYK with @sentry-junior in [#2206](https://github.com/getsentry/toolkit/pull/2206)
- Template org and project slugs in telemetry endpoints by @betegon with @sentry-junior in [#2213](https://github.com/getsentry/toolkit/pull/2213)
- Upload chunks over HTTP/1.1 to stop HTTP/2 stream resets by @tustanivsky and @BYK with @sentry-junior in [#2210](https://github.com/getsentry/toolkit/pull/2210)
- Preserve repeated typed GET parameters by @nsdeschenes and @codex in [#2202](https://github.com/getsentry/toolkit/pull/2202)
- Erase the kitty graphics query when a terminal prints it by @jamieQ with @sentry-junior in [#2192](https://github.com/getsentry/toolkit/pull/2192)
- Keep Turbopack chunks aligned with their index maps on inject by @BYK with @sentry-junior in [#2190](https://github.com/getsentry/toolkit/pull/2190)
- Name both orgs when an org auth token targets another org by @betegon with @sentry-junior in [#2168](https://github.com/getsentry/toolkit/pull/2168)
- Point org auth token 401s at the org's auth token settings by @betegon with @sentry-junior in [#2167](https://github.com/getsentry/toolkit/pull/2167)
- Stop reporting 2xx ApiErrors from non-SaaS servers by @claude and @betegon with @sentry-junior in [#2185](https://github.com/getsentry/toolkit/pull/2185)
- Fix stack trace highlighting and show frame variables in event view by @BYK with @sentry-junior in [#2174](https://github.com/getsentry/toolkit/pull/2174)
- Name the scopes Sentry accepts when a 403 says which are missing by @betegon with @sentry-junior in [#2165](https://github.com/getsentry/toolkit/pull/2165)
- Record why Sentry refused a request on 401/403 errors by @betegon with @sentry-junior in [#2163](https://github.com/getsentry/toolkit/pull/2163)
- Retry transient errors on release create and finalize by @claude with @sentry-junior in [#2158](https://github.com/getsentry/toolkit/pull/2158)
- Send chunk-upload failures through the shared API error path by @betegon with @sentry-junior in [#2164](https://github.com/getsentry/toolkit/pull/2164)
- Name rejected project slugs and release versions instead of reporting 400s by @betegon with @sentry-junior in [#2159](https://github.com/getsentry/toolkit/pull/2159)
- Silence set-commits repository errors in issue reporting by @betegon with @sentry-junior in [#2151](https://github.com/getsentry/toolkit/pull/2151)
- Wait up to 120s for chunk-upload POSTs by @betegon with @sentry-junior in [#2152](https://github.com/getsentry/toolkit/pull/2152)
- Keep missing dashboard measurements distinct from zero by @MathurAditya724 with @sentry-junior in [#2145](https://github.com/getsentry/toolkit/pull/2145)
- Redact onboarding run tokens from telemetry by @Abdkhan14 and @cursoragent in [#2116](https://github.com/getsentry/toolkit/pull/2116)
- Accept null stats on later agent conversation pages by @obostjancic with @sentry-junior in [#2108](https://github.com/getsentry/toolkit/pull/2108)
- Redact sensitive flag values in unknown command telemetry by @Abdkhan14 and @cursoragent in [#2115](https://github.com/getsentry/toolkit/pull/2115)
- Keep response validation working with @sentry/api 1.53.0 by @BYK with @sentry-junior in [#2117](https://github.com/getsentry/toolkit/pull/2117)
- Ignore DSN numeric org IDs that match none of the user's organizations by @sentry in [#2100](https://github.com/getsentry/toolkit/pull/2100)
- Use org-scoped issue routes and dsn-lookup instead of deprecated endpoints by @BYK with @sentry-junior in [#2090](https://github.com/getsentry/toolkit/pull/2090)
- Scope module-level state to each SDK invocation by @BYK with @sentry-junior in [#2088](https://github.com/getsentry/toolkit/pull/2088)
- Pass trace command names instead of parsing usage hints by @sentry-junior in [#2086](https://github.com/getsentry/toolkit/pull/2086)
- Drop await from three getOrgSdkConfig calls by @BYK with @sentry-junior in [#2081](https://github.com/getsentry/toolkit/pull/2081)

#### Deps

The lockfile restores missing AI SDK entries so pnpm accepts it. Dependency updates resolve reported audit advisories by upgrading the Vite plugin, Mastra, shell-quote, seroval, and related packages while retaining existing Vite plugin configuration and debug-ID injection.

- Restore missing @ai-sdk/provider-utils@4.0.63 lockfile entry by @BYK with @sentry-junior in [#2352](https://github.com/getsentry/toolkit/pull/2352)
- Resolve pnpm audit security advisories by @BYK with @sentry-junior in [#2318](https://github.com/getsentry/toolkit/pull/2318)

#### Local

Sentry Local improves viewer clarity and event handling. It now shows readable local times, preserves receiver envelope times, parses Python ISO timestamps, and displays accurate span durations. Trace counts exclude transactions and profile samples, which are folded into spans. Messages, exceptions, sessions aggregates, custom transactions, log-only traces, ANSI text, resource captions, replay times, and session-link navigation are labeled or rendered correctly, with clearer event fields and accessibility labels.

- Fix small viewer issues from the sentry local re-test by @MathurAditya724 with @sentry-junior in [#2373](https://github.com/getsentry/toolkit/pull/2373)
- Count real spans and fold profile samples in traces by @MathurAditya724 with @sentry-junior in [#2371](https://github.com/getsentry/toolkit/pull/2371)
- Badge JS captureMessage events as messages in the viewer by @MathurAditya724 with @sentry-junior in [#2366](https://github.com/getsentry/toolkit/pull/2366)
- Strip ANSI from log text and recognize sessions aggregates by @MathurAditya724 with @sentry-junior in [#2345](https://github.com/getsentry/toolkit/pull/2345)
- Align waterfall rows and label custom and log-only traces by @MathurAditya724 with @sentry-junior in [#2340](https://github.com/getsentry/toolkit/pull/2340)
- Show readable times and keep the receiver's envelope time by @MathurAditya724 with @sentry-junior in [#2341](https://github.com/getsentry/toolkit/pull/2341)
- Read ISO 8601 timestamps from Python SDKs by @MathurAditya724 with @sentry-junior in [#2337](https://github.com/getsentry/toolkit/pull/2337)
- Show key event fields and label events by what they carry by @MathurAditya724 with @sentry-junior in [#2335](https://github.com/getsentry/toolkit/pull/2335)

#### Mcp

MCP updates Anthropic’s default model and improves permission errors. The default changes from the retired claude-sonnet-4-5 to claude-sonnet-5-5, with a required Anthropic SDK update. Bare 403 responses now explain required write scopes and advise reconnecting with suitable permissions. insufficient\_scope responses name accepted scopes, including when errors are wrapped.

- Replace retired claude-sonnet-4-5 as the default Anthropic model by @pcbeingused333, @claude and @BYK with @sentry-junior in [#1754](https://github.com/getsentry/toolkit/pull/1754)
- Move dropped description steering into tool code by @dcramer with @sentry-junior in [#2298](https://github.com/getsentry/toolkit/pull/2298)
- Name the missing scopes when Sentry answers 403 insufficient_scope by @claude with @sentry-junior in [#2222](https://github.com/getsentry/toolkit/pull/2222)

#### Mcp,Cli

Seer errors in the MCP and CLI now explain whether an operation hit the organization’s daily spend limit instead of incorrectly reporting insufficient credits. Autofix setup 409 responses explain when an SCM integration or project repository link is required and tell users that retrying will not help until setup is complete; unrelated 409 responses retain their existing handling, and legacy seer-added plans skip this check.

- Explain Seer's daily spend limit by @wedamija in [#2301](https://github.com/getsentry/toolkit/pull/2301)
- Explain Seer setup 409s by @claude with @sentry-junior in [#2207](https://github.com/getsentry/toolkit/pull/2207)

#### Other

- (cloudflare) Log project verification timeouts as warnings by @betegon with @sentry-junior in [#2284](https://github.com/getsentry/toolkit/pull/2284)
- (seer) Show single-run Autofix root causes by @NicoHinderling in [#2188](https://github.com/getsentry/toolkit/pull/2188)

### Documentation 📚

Agent investigation, CI commit guidance, feedback usage, stdio setup, validation, schemas, and API references are clarified.

#### Cli

CLI agent guidance adds a workflow for investigating AI agents through aggregates, matching conversations, and transcripts, with examples and query caveats. It corrects set-commits --auto guidance: it works without a checkout in CI, while --local requires one. The skill now also tells agents when and how to use sentry cli feedback, including privacy, frequency, and telemetry rules.

- Add an agent investigation workflow and explore examples by @obostjancic with @sentry-junior in [#2141](https://github.com/getsentry/toolkit/pull/2141)
- Correct set-commits --auto checkout guidance in skill by @BYK with @sentry-junior in [#2227](https://github.com/getsentry/toolkit/pull/2227)
- Tell agents to report CLI friction with cli feedback by @betegon with @sentry-junior in [#2133](https://github.com/getsentry/toolkit/pull/2133)

#### Other

- (mcp) Make sentry mcp the primary stdio setup by @dcramer with @sentry-junior in [#2149](https://github.com/getsentry/toolkit/pull/2149)
- (verify-toolkit) Fix map drift and add a sentry local map by @dcramer with @sentry-junior in [#2376](https://github.com/getsentry/toolkit/pull/2376)
- Add design docs and verify-toolkit, and cut per-tool shapes from tool responses by @dcramer with @sentry-junior in [#2304](https://github.com/getsentry/toolkit/pull/2304)
- Point @sentry/api links at getsentry/sentry by @BYK with @sentry-junior in [#2271](https://github.com/getsentry/toolkit/pull/2271)

### Internal Changes 🔧

CLI: command→run; SDK: sendDefaultPii→dataCollection; Astro: sourcemaps: { disable: true }; MCP: CLI 0.49.0+ and sentry auth login; API: API\_BASE\_PATH; Node: erasable syntax.

#### Cli

CLI internals adopt catalog-based endpoint templating, generated API operations, centralized date formatting, API-derived conversation schemas, distribution-aware libc checks, and improved test diagnostics. Token validation now uses GET /organizations/. Documentation examples omit the program name and use the renamed run field; callers must migrate command to run and store only arguments, using prefix, args, and suffix for wrapped shell commands. Command hints are now lazy LazyCommand thunks, and stored definitions must use that thunk form; hardcoded module-level sentry commands are lint errors, while interpolated user input is preserved.

- Template telemetry endpoints with @sentry/api's operation matcher by @BYK with @sentry-junior in [#2351](https://github.com/getsentry/toolkit/pull/2351)
- Lint inline toLocale*String() date formatting by @sentry-junior in [#2319](https://github.com/getsentry/toolkit/pull/2319)
- Unify timestamp formatters in time-utils by @BYK with @sentry-junior in [#2314](https://github.com/getsentry/toolkit/pull/2314)
- Run the installer's libc detection on real Linux distros by @BYK with @sentry-junior in [#2274](https://github.com/getsentry/toolkit/pull/2274)
- Lint cli tests with the package's compiler options by @JoshuaKGoldberg and @claude in [#2186](https://github.com/getsentry/toolkit/pull/2186)
- Give actool more time in the asset-catalog integration test by @BYK with @sentry-junior in [#2228](https://github.com/getsentry/toolkit/pull/2228)
- Bump @sentry/api to 1.59.0 and use dsn-lookup, user details and trace item operations by @BYK with @sentry-junior in [#2132](https://github.com/getsentry/toolkit/pull/2132)
- Validate tokens with the org list instead of /users/me/regions/ by @BYK with @sentry-junior in [#2091](https://github.com/getsentry/toolkit/pull/2091)
- Build agent conversation details schema from @sentry/api by @BYK with @sentry-junior in [#2121](https://github.com/getsentry/toolkit/pull/2121)
- Bump @sentry/api to 1.55.0 and read token scopes with retrieveApiIndex by @BYK with @sentry-junior in [#2118](https://github.com/getsentry/toolkit/pull/2118)
- Bump @sentry/api to 1.51.0 and move preprod build and snapshot calls by @sentry-junior in [#2097](https://github.com/getsentry/toolkit/pull/2097)
- Bump @sentry/api to 1.50.0 and use org auth token, previous-release and shared-issue operations by @sentry-junior in [#2095](https://github.com/getsentry/toolkit/pull/2095)
- Bump @sentry/api to 1.49.0 and use trace-logs and dashboard revision operations by @BYK with @sentry-junior in [#2093](https://github.com/getsentry/toolkit/pull/2093)
- Store docs.examples steps without the program name by @BYK with @sentry-junior in [#2087](https://github.com/getsentry/toolkit/pull/2087)
- Build stored command hints lazily and drop asInvocationCommand by @BYK with @sentry-junior in [#2085](https://github.com/getsentry/toolkit/pull/2085)

#### Deps

Dependency updates pin @​sentry/api 2.7.0 and 2.8.0, Astro 7.4.11, Hono 4.13.16, and refreshed time-series contracts. @​sentry/api 2.8.0 sorts query keys and encodes null values as bare keys; pagination handling was adjusted. Sentry JavaScript SDKs move to 11.12.0, with updated data collection and sourcemap configuration. API fixtures and validation tests now follow stricter UUID and schema contracts.

- Bump @sentry/api to 2.8.0 by @BYK with @sentry-release-bot, @github-actions and @sentry-junior in [#2321](https://github.com/getsentry/toolkit/pull/2321)
- Bump @sentry/api to 2.7.0 by @sentry-release-bot and @github-actions in [#2307](https://github.com/getsentry/toolkit/pull/2307)
- Bump astro from 7.3.3 to 7.4.11 by @BYK with @dependabot and @sentry-junior in [#2262](https://github.com/getsentry/toolkit/pull/2262)
- Bump hono from 4.13.13 to 4.13.16 by @BYK with @dependabot and @sentry-junior in [#2225](https://github.com/getsentry/toolkit/pull/2225)
- Refresh time-series transformation contracts by @nsdeschenes and @codex in [#2200](https://github.com/getsentry/toolkit/pull/2200)
- Bump sentry-javascript SDKs to 11.12.0 by @claude with @sentry-junior in [#2157](https://github.com/getsentry/toolkit/pull/2157)
- Bump @sentry/api to 1.53.0 by @BYK with @sentry-junior in [#2113](https://github.com/getsentry/toolkit/pull/2113)

#### Lint

Oxlint and TypeScript lint coverage expands across CLI scripts and tests, mcp-core, and shared packages. Enabled rules include no-unnecessary-condition, no-unused-vars, no-unnecessary-type-constraint, no-unnecessary-type-arguments, no-unnecessary-boolean-literal-compare, no-unnecessary-template-expression, no-unnecessary-type-assertion, no-unnecessary-type-parameters, and no-useless-default-assignment. Code and types were cleaned up, with targeted exceptions for runtime guards and shared test helpers.

- Enable no-unnecessary-condition in cli scripts by @betegon with @sentry-junior in [#2247](https://github.com/getsentry/toolkit/pull/2247)
- Enable no-unnecessary-condition in cli tests by @betegon with @sentry-junior in [#2195](https://github.com/getsentry/toolkit/pull/2195)
- Enable no-unused-vars by @JoshuaKGoldberg and @claude with @sentry-junior in [#2122](https://github.com/getsentry/toolkit/pull/2122)
- Enable no-unnecessary-condition in mcp-core by @JoshuaKGoldberg and @claude in [#2123](https://github.com/getsentry/toolkit/pull/2123)
- Enable no-unnecessary-type-constraint by @JoshuaKGoldberg and @claude with @sentry-junior in [#2129](https://github.com/getsentry/toolkit/pull/2129)
- Enable no-unnecessary-type-arguments by @JoshuaKGoldberg and @claude with @sentry-junior in [#2128](https://github.com/getsentry/toolkit/pull/2128)
- Enable no-unnecessary-boolean-literal-compare by @JoshuaKGoldberg and @claude with @sentry-junior in [#2127](https://github.com/getsentry/toolkit/pull/2127)
- Enable no-unnecessary-template-expression by @JoshuaKGoldberg and @claude with @sentry-junior in [#2126](https://github.com/getsentry/toolkit/pull/2126)
- Enable no-unnecessary-type-assertion by @JoshuaKGoldberg, @claude and @betegon with @sentry-junior in [#2125](https://github.com/getsentry/toolkit/pull/2125)
- Enable no-unnecessary-type-parameters by @JoshuaKGoldberg, @claude and @betegon with @sentry-junior in [#2124](https://github.com/getsentry/toolkit/pull/2124)
- Enable no-useless-default-assignment by @JoshuaKGoldberg and @claude in [#2130](https://github.com/getsentry/toolkit/pull/2130)

#### Mcp

MCP tool descriptions now follow Junior’s concise object-focused rules, with hard length and content checks. mcp-core uses @​sentry/api pagination helpers, resumable SDK cursors, and bounded full-list fetching while preserving output and limits. Sentry MCP now uses the CLI stdio server; install CLI 0.49.0 or later, run sentry auth login, and use sentry mcp instead of the hosted HTTP setup, while sentry-dev and experimental plugin configurations remain unchanged.

- Port Junior's tool description rules by @dcramer with @sentry-junior in [#2260](https://github.com/getsentry/toolkit/pull/2260)
- Use @sentry/api pagination helpers in mcp-core by @BYK with @sentry-junior in [#2290](https://github.com/getsentry/toolkit/pull/2290)
- Use the Sentry CLI stdio server for Sentry MCP by @dcramer with @sentry-junior in [#2148](https://github.com/getsentry/toolkit/pull/2148)

#### Other

- (api) Read the API base path from @sentry/api by @BYK with @sentry-junior in [#2233](https://github.com/getsentry/toolkit/pull/2233)
- (deps-dev) Bump @hono/node-server from 2.1.5 to 2.1.6 by @BYK with @dependabot and @sentry-junior in [#2220](https://github.com/getsentry/toolkit/pull/2220)
- (docs-mcp) Replace Mastra with the AI SDK by @BYK with @sentry-junior in [#2322](https://github.com/getsentry/toolkit/pull/2322)
- (mcp-core) Regenerate create_project platform setup data daily by @dcramer with @sentry-junior in [#2381](https://github.com/getsentry/toolkit/pull/2381)
- (mcp,cli) Take Seer 402/409 codes and denial reasons from @sentry/api by @BYK with @sentry-junior in [#2326](https://github.com/getsentry/toolkit/pull/2326)
- Remove docs/specs and OpenSpec by @dcramer with @sentry-junior in [#2378](https://github.com/getsentry/toolkit/pull/2378)
- Bump @sentry/api through getsentry/sentry's reusable workflow by @BYK with @sentry-junior in [#2299](https://github.com/getsentry/toolkit/pull/2299)
- Keep one rolling PR on the newest @sentry/api release by @BYK with @sentry-junior in [#2291](https://github.com/getsentry/toolkit/pull/2291)
- Run TypeScript on Node type stripping, drop tsx and Ink by @BYK with @sentry-junior in [#2223](https://github.com/getsentry/toolkit/pull/2223)

### Other

CODEOWNERS now explicitly assigns MCP ownership.

- SEC-2178: Add CODEOWNERS for MCP by @Jeffreyhung in [#2303](https://github.com/getsentry/toolkit/pull/2303)

## 0.49.0

New CLI, MCP, search, profiling, and evaluation capabilities, paired with safer persistence, diagnostics, and workflow tooling, improve testing, setup, and development.

### New Features ✨

CLI, MCP, search, profiling, and evaluation updates add structured outputs, safer persistence, replayable testing, and clearer setup guidance.

#### Cli

CLI updates add the sentry\`…\` tag for command hints, linting, and correct npx prefixes; runtime-data hints still use asInvocationCommand(command). SDK calls now write no local state by default while retaining reads and separate telemetry opt-outs; callers needing persistence must use the prior package behavior rather than assuming it. Installer guidance now mentions sentry mcp. Dashboard charts use events-timeseries responses. sentry init prints an agent setup guide instead of running the remote Mastra wizard.

- Build command hints with a sentry`…` tag and lint them by @BYK with @sentry-junior in [#2071](https://github.com/getsentry/toolkit/pull/2071)
- Make SDK calls write no local state by default by @BYK with @sentry-junior in [#2074](https://github.com/getsentry/toolkit/pull/2074)
- Mention sentry mcp in installer Get started output by @dcramer with @sentry-junior in [#2052](https://github.com/getsentry/toolkit/pull/2052)
- Migrate dashboard chart widgets to events-timeseries by @edwardgou-sentry in [#1901](https://github.com/getsentry/toolkit/pull/1901)
- Make `sentry init` print an agent setup guide by @betegon and @claude in [#1856](https://github.com/getsentry/toolkit/pull/1856)

#### Mcp

MCP search tools increasingly return structured JSON with declared output schemas instead of markdown, including errors, logs, traces, metrics, profiles, and replays, with selected fields, links, notes, and suggested actions. search\_issues can translate queries through Seer when the required rollout and feature flags allow it, while fallback paths remain unchanged. Token-cost reporting now includes output schemas.

- Translate search_issues queries with Seer's Issues strategy by @claude with @sentry-junior in [#2059](https://github.com/getsentry/toolkit/pull/2059)
- Count outputSchema in the token cost report by @dcramer with @sentry-junior in [#2045](https://github.com/getsentry/toolkit/pull/2045)
- Return structured output from search_replays by @dcramer with @sentry-junior in [#2025](https://github.com/getsentry/toolkit/pull/2025)
- Return structured output from search_profiles by @dcramer with @sentry-junior in [#2012](https://github.com/getsentry/toolkit/pull/2012)
- Return structured output from search_metrics by @dcramer with @sentry-junior in [#2010](https://github.com/getsentry/toolkit/pull/2010)
- Return structured output from search_traces by @dcramer with @sentry-junior in [#2008](https://github.com/getsentry/toolkit/pull/2008)
- Return structured output from search_logs by @dcramer with @sentry-junior in [#2006](https://github.com/getsentry/toolkit/pull/2006)
- Return structured output from search_errors by @dcramer with @sentry-junior in [#1987](https://github.com/getsentry/toolkit/pull/1987)

#### Tools

Search results now return structured output with mapped hits, limited snippets, and conditional get\_doc suggestions; get\_doc remains markdown. Tool schemas now type-check handler results and reject missing or mistyped fields. get\_profile and get\_profile\_details expose structured profile data, nullable fields, indexed shared frames, balanced time estimates, and conditional follow-up actions while filtering raw profile data.

- Return structured output from search_docs by @dcramer with @sentry-junior in [#2040](https://github.com/getsentry/toolkit/pull/2040)
- Type handler results from outputSchema by @dcramer with @sentry-junior in [#2035](https://github.com/getsentry/toolkit/pull/2035)
- Add outputSchema to get_profile_details by @dcramer with @sentry-junior in [#2024](https://github.com/getsentry/toolkit/pull/2024)
- Add outputSchema to get_profile by @dcramer with @sentry-junior in [#2023](https://github.com/getsentry/toolkit/pull/2023)

#### Other

- (evals) Record and replay eval model calls with Roach by @dcramer with @sentry-junior in [#1972](https://github.com/getsentry/toolkit/pull/1972)
- (server) Send compact JSON as structured tool result text by @dcramer with @sentry-junior in [#2046](https://github.com/getsentry/toolkit/pull/2046)

### Bug Fixes 🐛

CLI and MCP fixes improve installation, database fallback, query diagnostics, scope errors, documentation guidance, option warnings, and provider identity.

#### Cli

Homebrew installations now set the CLI binary executable before completions. API calls send only supported parameters and use updated SDK errors. Database access falls back to in-memory storage when cli.db cannot open, while WASM handles WAL databases when safe. Snapshot uploads batch object-store requests. MCP adds working cli defaults and cli fix commands, uses invocation-aware hints, and hides deprecated --access-token from help.

- Make the Homebrew binary executable before generating completions by @BYK with @sentry-junior in [#2077](https://github.com/getsentry/toolkit/pull/2077)
- Send the API params the endpoints accept by @BYK with @sentry-junior in [#2075](https://github.com/getsentry/toolkit/pull/2075)
- Use an in-memory database when cli.db won't open by @BYK with @sentry-junior in [#2070](https://github.com/getsentry/toolkit/pull/2070)
- Read a WAL-mode database on the WASM SQLite driver by @BYK with @sentry-junior in [#2069](https://github.com/getsentry/toolkit/pull/2069)
- Batch objectstore requests in snapshots upload by @jamieQ and @BYK with @sentry-junior in [#2062](https://github.com/getsentry/toolkit/pull/2062)
- Name a working ca-cert command in @sentry/mcp-server by @dcramer with @sentry-junior in [#2054](https://github.com/getsentry/toolkit/pull/2054)
- Hide deprecated --access-token from sentry mcp help by @dcramer with @sentry-junior in [#2057](https://github.com/getsentry/toolkit/pull/2057)

#### Mcp

MCP search now explains when untranslated multi-word queries return no results and suggests Sentry syntax. Startup validates missing organization or project scopes, reporting 404 resolution errors with exit code 23 while preserving other startup behavior. get\_doc reports missing and soft-404 pages as errors and directs callers to search\_docs. The CLI warns when --disable-skills removes no tools. streamText restores the sentry-mcp User-Agent for OpenAI, Anthropic, OpenRouter, and Azure OpenAI providers.

- Note untranslated natural-language searches that find nothing by @claude with @sentry-junior in [#2053](https://github.com/getsentry/toolkit/pull/2053)
- Fail at startup when the org or project scope does not exist by @dcramer with @sentry-junior in [#2056](https://github.com/getsentry/toolkit/pull/2056)
- Return an error when get_doc finds no page by @dcramer with @sentry-junior in [#2051](https://github.com/getsentry/toolkit/pull/2051)
- Warn when --disable-skills removes no tools by @dcramer with @sentry-junior in [#2055](https://github.com/getsentry/toolkit/pull/2055)
- Restore sentry-mcp User-Agent on streamText provider calls by @dcramer with @sentry-junior in [#2011](https://github.com/getsentry/toolkit/pull/2011)

### Internal Changes 🔧

API and logging updates support cleaner tooling, while registry metadata, release automation, and incremental reviews improve development workflows.

#### Cli

The CLI is moving generated API operations onto @​sentry/api 1.46.0, including updated issue, dashboard, explore, conversation, and trace calls. Packages using @​sentry/logger now prohibit console calls and route messages through the logger, keeping data on stdout available for JSON and MCP stdio while honoring SENTRY\_LOG\_LEVEL and --log-level.

- Bump @sentry/api to 1.46.0 and move unblocked call sites by @sentry-junior in [#2078](https://github.com/getsentry/toolkit/pull/2078)
- Move API calls with generated operations onto @sentry/api by @BYK with @sentry-junior in [#2073](https://github.com/getsentry/toolkit/pull/2073)
- Ban console calls in every package that uses @sentry/logger by @BYK with @sentry-junior in [#2072](https://github.com/getsentry/toolkit/pull/2072)

#### Mcp

mcp-core now shares organization and project constraint lookup and classification between hosted and stdio callers while preserving their policies and hosts. Metadata tests validate tool outputs, schemas, server information, environment declarations, and registry fields. The MCP Registry manifest now points to getsentry/toolkit, makes SENTRY\_AUTH\_TOKEN optional, and publishes corrected host, URL, branding, and icon metadata.

- Share the org/project constraint lookup in mcp-core by @BYK with @sentry-junior in [#2060](https://github.com/getsentry/toolkit/pull/2060)
- Lint the metadata clients receive from the server by @dcramer with @sentry-junior in [#2039](https://github.com/getsentry/toolkit/pull/2039)
- Update the MCP Registry manifest by @dcramer with @sentry-junior in [#1986](https://github.com/getsentry/toolkit/pull/1986)

#### Release

Craft AI changelog summaries receive a 600-second timeout and require Craft 3.11.0, preventing large release preparations from stopping at the previous limit. Release workflows now support auto and pre bump modes, default to auto, and accept an optional exact version that overrides bump.

- Give Craft AI summaries 10 minutes by @BYK with @sentry-junior in [#2029](https://github.com/getsentry/toolkit/pull/2029)
- Add auto, pre, and exact version inputs by @BYK with @sentry-junior in [#2005](https://github.com/getsentry/toolkit/pull/2005)

#### Other

- (warden) Enable incremental review by @Jeffreyhung with @sentry-junior in [#2032](https://github.com/getsentry/toolkit/pull/2032)

## 0.48.0

### New Features ✨

#### Agent Conversation

- Filter list by project by @vgrozdanic in [#1459](https://github.com/getsentry/toolkit/pull/1459)
- Show aggregate metrics and costs by @vgrozdanic in [#1458](https://github.com/getsentry/toolkit/pull/1458)

#### Cli

- Cache telemetry that fails to send and retry it on the next run by @BYK with @sentry-junior in [#1963](https://github.com/getsentry/toolkit/pull/1963)
- Add event analytics command for dropped events by @manessaraj, @claude and @BYK with @sentry-junior in [#1812](https://github.com/getsentry/toolkit/pull/1812)
- Port the v3-to-v4 codemod from the archived getsentry/cli as cli3to4 by @BYK with @sentry-junior in [#1968](https://github.com/getsentry/toolkit/pull/1968)
- Add associated replay id to trace view command by @lzhao-sentry with @sentry-junior in [#1917](https://github.com/getsentry/toolkit/pull/1917)
- Add sentry games snake by @sergical and @claude in [#1432](https://github.com/getsentry/toolkit/pull/1432)
- Publish install script checksums with each release by @BYK with @sentry-junior in [#1962](https://github.com/getsentry/toolkit/pull/1962)
- Add token commands for org auth tokens by @BYK and @betegon with @sentry-junior in [#1647](https://github.com/getsentry/toolkit/pull/1647)
- Authenticate headless installs with setup codes by @evanpurkhiser in [#1873](https://github.com/getsentry/toolkit/pull/1873)
- Add headless authentication bootstrap command by @evanpurkhiser in [#1872](https://github.com/getsentry/toolkit/pull/1872)
- Bootstrap account credentials from setup codes by @evanpurkhiser in [#1871](https://github.com/getsentry/toolkit/pull/1871)
- Exchange one-time OAuth setup codes by @evanpurkhiser in [#1870](https://github.com/getsentry/toolkit/pull/1870)
- Upload DXIL shader binaries as debug files by @tustanivsky in [#1943](https://github.com/getsentry/toolkit/pull/1943)
- Complete --fields on org, project, release, dashboard, alert, and auth commands by @BYK and @claude with @sentry-junior in [#1783](https://github.com/getsentry/toolkit/pull/1783)
- Support magic selectors in event view, defaulting to @latest by @BYK and @claude with @sentry and @sentry-junior in [#1793](https://github.com/getsentry/toolkit/pull/1793)
- Warm attribute keys for completion on login and setup by @BYK with @sentry-junior in [#1788](https://github.com/getsentry/toolkit/pull/1788)
- Narrow alert aggregates and match fields by segment by @BYK with @sentry-junior in [#1785](https://github.com/getsentry/toolkit/pull/1785)
- Complete Local session IDs and labels by @BYK with @sentry-junior in [#1781](https://github.com/getsentry/toolkit/pull/1781)
- Complete dataset fields and aggregates in shell completion by @BYK with @sentry-junior in [#1782](https://github.com/getsentry/toolkit/pull/1782)
- Declare and lint a completion kind for every flag by @BYK with @sentry-junior in [#1759](https://github.com/getsentry/toolkit/pull/1759)
- Complete flags at every command depth in bash, zsh, and fish by @sentry-junior in [#1760](https://github.com/getsentry/toolkit/pull/1760)
- Declare a completion kind for every positional by @BYK and @claude with @sentry-junior in [#1751](https://github.com/getsentry/toolkit/pull/1751)
- Tag CI invocations in telemetry by @betegon in [#1753](https://github.com/getsentry/toolkit/pull/1753)
- Label explore charts with shared axes and legends by @betegon in [#1717](https://github.com/getsentry/toolkit/pull/1717)
- Expose api pagination and shared cursor navigation by @betegon in [#1659](https://github.com/getsentry/toolkit/pull/1659)
- Add issue tag distributions by @betegon in [#1636](https://github.com/getsentry/toolkit/pull/1636)
- Render explore time series as charts by @betegon in [#1693](https://github.com/getsentry/toolkit/pull/1693)
- Add attribute list command by @lzhao-sentry, @betegon and @BYK with @sentry-junior in [#1559](https://github.com/getsentry/toolkit/pull/1559)
- Retry writes Sentry marks idempotent by @sentry-junior in [#1706](https://github.com/getsentry/toolkit/pull/1706)
- Complete issues, dashboards, --query terms, and --period values by @BYK with @sentry-junior in [#1572](https://github.com/getsentry/toolkit/pull/1572)
- Revalidate stale cache entries with If-None-Match by @BYK with @sentry-junior in [#1698](https://github.com/getsentry/toolkit/pull/1698)
- Store compressed response cache entries with a byte budget by @BYK with @sentry-junior in [#1697](https://github.com/getsentry/toolkit/pull/1697)
- Back up the database on upgrade and add `cli upgrade undo` by @BYK with @sentry-junior in [#1631](https://github.com/getsentry/toolkit/pull/1631)
- Add explore time series by @betegon in [#1657](https://github.com/getsentry/toolkit/pull/1657)
- Name filter for project, team, repo, monitor and integration lists by @BYK with @sentry-junior in [#1575](https://github.com/getsentry/toolkit/pull/1575)
- Expose trace id in span list command by @lzhao-sentry in [#1680](https://github.com/getsentry/toolkit/pull/1680)
- Rewrite is: OR in issue and feedback list queries by @BYK with @sentry-junior in [#1674](https://github.com/getsentry/toolkit/pull/1674)
- Inspect metric alert thresholds and notifications by @betegon in [#1663](https://github.com/getsentry/toolkit/pull/1663)
- Parse and resolve org/project targets in their positional by @BYK with @sentry-junior in [#1594](https://github.com/getsentry/toolkit/pull/1594)
- Default the project team when --team is omitted by @BYK with @sentry-junior in [#1589](https://github.com/getsentry/toolkit/pull/1589)
- Treat SENTRY_AUTH_TOKEN as an account next to stored logins by @BYK with @sentry-junior in [#1558](https://github.com/getsentry/toolkit/pull/1558)
- Generate completion command sets from route metadata by @BYK with @sentry-junior in [#1557](https://github.com/getsentry/toolkit/pull/1557)
- List organizations across all stored accounts by @BYK with @sentry-junior in [#1537](https://github.com/getsentry/toolkit/pull/1537)
- Pick the stored account from the target org or server by @BYK with @sentry-junior in [#1528](https://github.com/getsentry/toolkit/pull/1528)
- Move Windows PATH handling into cli setup by @BYK with @sentry-junior in [#1536](https://github.com/getsentry/toolkit/pull/1536)
- Support multi-account auth by @BYK with @sentry-junior in [#1526](https://github.com/getsentry/toolkit/pull/1526)
- Add a PowerShell installer for Windows by @BYK with @sentry-junior in [#1511](https://github.com/getsentry/toolkit/pull/1511)
- Add integration list and delete commands by @BYK, @betegon and @sergical with @sentry-junior in [#1523](https://github.com/getsentry/toolkit/pull/1523)
- Add persistent tips default and SENTRY_DISABLE_TIPS override by @BYK with @sentry-junior in [#1522](https://github.com/getsentry/toolkit/pull/1522)
- Support dSYMs with IPA uploads by @BYK and @codex with @jared-outpost in [#1496](https://github.com/getsentry/toolkit/pull/1496)
- Decode iOS asset catalogs with CoreUI by @BYK and @codex in [#1500](https://github.com/getsentry/toolkit/pull/1500)
- Add type-to-filter organization, team, and project pickers by @betegon in [#1495](https://github.com/getsentry/toolkit/pull/1495)
- Sort agent conversations by fields by @vgrozdanic in [#1461](https://github.com/getsentry/toolkit/pull/1461)
- Add local MCP server command by @MathurAditya724 and @codex in [#1401](https://github.com/getsentry/toolkit/pull/1401)
- Add issue unlink command by @betegon and @codex in [#1376](https://github.com/getsentry/toolkit/pull/1376)
- Add issue link command by @betegon and @codex in [#1373](https://github.com/getsentry/toolkit/pull/1373)

#### Core

- Share Sentry's search grammar across the CLI and MCP by @BYK with @sentry-junior in [#1532](https://github.com/getsentry/toolkit/pull/1532)
- Share CLI and MCP authentication protocol by @BYK in [#1421](https://github.com/getsentry/toolkit/pull/1421)

#### Local

- Add capture controls and telemetry investigation by @MathurAditya724 and @codex in [#1509](https://github.com/getsentry/toolkit/pull/1509)
- Add daemon-managed telemetry sessions and viewer by @MathurAditya724 and @codex in [#1492](https://github.com/getsentry/toolkit/pull/1492)

#### Mcp

- Add a display title to every tool by @sentry-junior in [#1991](https://github.com/getsentry/toolkit/pull/1991)
- Add create_monitor tool for cron monitors by @sentry-junior in [#1861](https://github.com/getsentry/toolkit/pull/1861)
- Tune tool descriptions for harness search, hide deprecated tools by @dcramer with @sentry-junior in [#1906](https://github.com/getsentry/toolkit/pull/1906)
- Expose every tool directly and rely on harness tool search by @dcramer with @sentry-junior in [#1868](https://github.com/getsentry/toolkit/pull/1868)
- Add a fresh input to read tools that bypasses cached reads by @claude with @sentry-junior in [#1832](https://github.com/getsentry/toolkit/pull/1832)
- Default organizationSlug to the user's only organization by @BYK with @sentry-junior in [#1836](https://github.com/getsentry/toolkit/pull/1836)
- Accept an <org>/<project> target for sentry mcp by @BYK with @sentry-junior in [#1800](https://github.com/getsentry/toolkit/pull/1800)

#### Mcp Server

- Route stdio tool calls to the stored account that knows the org by @BYK with @sentry-junior in [#1802](https://github.com/getsentry/toolkit/pull/1802)
- Ship @sentry/mcp-server as a slim bundle that shares CLI auth by @BYK with @sentry-junior in [#1731](https://github.com/getsentry/toolkit/pull/1731)

#### Search Events

- Teach the logs query agent regex message search by @JoshuaKGoldberg and @claude in [#1406](https://github.com/getsentry/toolkit/pull/1406)
- Mark incomplete buckets and report ingestion delay by @edwardgou-sentry in [#1441](https://github.com/getsentry/toolkit/pull/1441)
- Use Seer translation outside experimental mode by @skaasten with @sentry-junior in [#1412](https://github.com/getsentry/toolkit/pull/1412)

#### Toolkit Core

- Add shared Markdown builders for untrusted values by @BYK with @sentry-junior in [#1795](https://github.com/getsentry/toolkit/pull/1795)
- Share the API transport with the CLI by @BYK with @sentry-junior in [#1719](https://github.com/getsentry/toolkit/pull/1719)
- Share the response cache policy by @BYK with @sentry-junior in [#1704](https://github.com/getsentry/toolkit/pull/1704)

#### Tools

- Expose selected package versions for exact events by @mr-danya, @codex and 2 others with @sentry-junior in [#1293](https://github.com/getsentry/toolkit/pull/1293)
- Add find_dropped_events tool for the events-dropped endpoint by @manessaraj in [#1410](https://github.com/getsentry/toolkit/pull/1410)

#### Other

- (api-client) Share Sentry's idempotent writes with MCP and bump @sentry/api by @sentry-junior in [#1820](https://github.com/getsentry/toolkit/pull/1820)
- (arg-parsing) Accept comma-separated project slugs by @betegon, @cursoragent and @BYK in [#1377](https://github.com/getsentry/toolkit/pull/1377)
- (cli-docs) Show the install script in browsers instead of downloading it by @evanpurkhiser and @BYK with @sentry-junior in [#1992](https://github.com/getsentry/toolkit/pull/1992)
- (cloudflare) Drop the legacy MCP SDK transport from chat routes by @scttcper and @claude in [#1924](https://github.com/getsentry/toolkit/pull/1924)
- (crons) Add monitor environment deletion tool by @evanpurkhiser in [#1443](https://github.com/getsentry/toolkit/pull/1443)
- (logger) Publish the logger as @sentry/logger by @BYK with @sentry-junior in [#1773](https://github.com/getsentry/toolkit/pull/1773)
- (oauth) Store scopes Sentry actually granted as upstreamScopes by @skaasten with @sentry-junior in [#1561](https://github.com/getsentry/toolkit/pull/1561)
- (server) Return server instructions from initialize by @sentry-junior in [#1982](https://github.com/getsentry/toolkit/pull/1982)

### Bug Fixes 🐛

#### Cli

- Preserve saved transformations during dashboard edits by @nsdeschenes and @codex in [#1988](https://github.com/getsentry/toolkit/pull/1988)
- Route `sentry api` org requests to accounts on other servers by @BYK with @sentry-junior in [#1978](https://github.com/getsentry/toolkit/pull/1978)
- Give Next.js advice when no sourcemaps are found by @betegon with @sentry-junior in [#1937](https://github.com/getsentry/toolkit/pull/1937)
- Route org-scoped API requests to the account that knows the org by @BYK with @sentry-junior in [#1976](https://github.com/getsentry/toolkit/pull/1976)
- Bind the sentry mcp telemetry client so it sends anything by @BYK with @sentry-junior in [#1970](https://github.com/getsentry/toolkit/pull/1970)
- Let the CLI exit on its own instead of forcing it on macOS by @sentry-junior in [#1960](https://github.com/getsentry/toolkit/pull/1960)
- Fall back to the only organization in resolveOrg (CLI-3B) by @betegon with @sentry-junior in [#1958](https://github.com/getsentry/toolkit/pull/1958)
- Show the server's hint for rejected Explore function arguments by @BYK with @sentry-junior in [#1966](https://github.com/getsentry/toolkit/pull/1966)
- Explain Explore aggregates rejected for their argument by @betegon with @sentry-junior in [#1927](https://github.com/getsentry/toolkit/pull/1927)
- Treat Events search syntax 400s as --query mistakes by @betegon with @sentry-junior in [#1936](https://github.com/getsentry/toolkit/pull/1936)
- Report dashboard widget failures through the shared error policy by @sentry-junior in [#1929](https://github.com/getsentry/toolkit/pull/1929)
- Check for updates once per interval, not once per hour (#1957) by @BYK with @sentry-junior in [#1959](https://github.com/getsentry/toolkit/pull/1959)
- List the only organization when no project is detected (CLI-3B) by @betegon with @sentry-junior in [#1947](https://github.com/getsentry/toolkit/pull/1947)
- Use Sentry's repository name when set-commits --commit only differs in form by @betegon with @sentry-junior in [#1948](https://github.com/getsentry/toolkit/pull/1948)
- Explain set-commits --commit repositories that Sentry doesn't have by @betegon with @sentry-junior in [#1902](https://github.com/getsentry/toolkit/pull/1902)
- Run the npm package on Bun by @sergical and @claude in [#1944](https://github.com/getsentry/toolkit/pull/1944)
- Treat every OS errno from best-effort scans as expected by @betegon with @sentry-junior in [#1932](https://github.com/getsentry/toolkit/pull/1932)
- Accept glob patterns as the sourcemap upload target by @betegon with @sentry-junior in [#1934](https://github.com/getsentry/toolkit/pull/1934)
- Use the org from an org auth token when none is set (CLI-3B) by @betegon with @sentry-junior in [#1938](https://github.com/getsentry/toolkit/pull/1938)
- Skip DSN scan from $HOME and temp roots for every root reason by @betegon with @sentry-junior in [#1930](https://github.com/getsentry/toolkit/pull/1930)
- Scope explore to the project by ID, not project:<slug> by @betegon with @sentry-junior in [#1928](https://github.com/getsentry/toolkit/pull/1928)
- Keep timeout guidance and name the real cause of network errors by @betegon with @sentry-junior in [#1904](https://github.com/getsentry/toolkit/pull/1904)
- Say how to connect an integration when set-commits --auto finds no repos by @claude with @sentry-junior in [#1900](https://github.com/getsentry/toolkit/pull/1900)
- Say how to recover when set-commits --auto fails by @betegon with @sentry-junior in [#1866](https://github.com/getsentry/toolkit/pull/1866)
- Match GitLab repositories in set-commits --auto by @betegon with @sentry-junior in [#1865](https://github.com/getsentry/toolkit/pull/1865)
- Read Vercel production builds in set-commits --auto by @betegon with @sentry-junior in [#1864](https://github.com/getsentry/toolkit/pull/1864)
- Read the repository from CI variables in set-commits --auto by @betegon with @sentry-junior in [#1863](https://github.com/getsentry/toolkit/pull/1863)
- Pass SEA assets to fossilize through its API by @BYK with @sentry-junior in [#1858](https://github.com/getsentry/toolkit/pull/1858)
- Upload each slice of a fat Mach-O as its own debug file by @BYK with @sentry-junior in [#1849](https://github.com/getsentry/toolkit/pull/1849)
- Show full replay ID in human readable output of replay list by @lzhao-sentry in [#1809](https://github.com/getsentry/toolkit/pull/1809)
- Recover issue alert --condition input instead of failing by @BYK with @sentry-junior in [#1794](https://github.com/getsentry/toolkit/pull/1794)
- Warm completion caches after the setup auto-login by @sentry-junior in [#1789](https://github.com/getsentry/toolkit/pull/1789)
- Repair DB schema when telemetry is off by @BYK with @sentry-junior in [#1770](https://github.com/getsentry/toolkit/pull/1770)
- Read only the first line of an org argument by @BYK with @sentry-junior in [#1749](https://github.com/getsentry/toolkit/pull/1749)
- Render graphics with kitty and route them through tmux by @BYK and @betegon with @sentry-junior in [#1735](https://github.com/getsentry/toolkit/pull/1735)
- Keep all-digit event IDs after <short-id>/ as events by @BYK with @sentry-junior in [#1738](https://github.com/getsentry/toolkit/pull/1738)
- Improve schema discovery by @betegon in [#1658](https://github.com/getsentry/toolkit/pull/1658)
- End a flag's completion value at the next flag by @BYK with @sentry-junior in [#1708](https://github.com/getsentry/toolkit/pull/1708)
- Move the CLI to Sentry SDK v11 and its defaults by @BYK with @sentry-junior in [#1694](https://github.com/getsentry/toolkit/pull/1694)
- Serve the newer cache entry when both formats exist by @BYK with @sentry-junior in [#1703](https://github.com/getsentry/toolkit/pull/1703)
- Split whitespace and newlines in span view positional arguments by @sentry in [#1686](https://github.com/getsentry/toolkit/pull/1686)
- Stop caching events and traces for 24 hours by @BYK with @sentry-junior in [#1681](https://github.com/getsentry/toolkit/pull/1681)
- Keep the local database usable across CLI downgrades by @BYK with @sentry-junior in [#1612](https://github.com/getsentry/toolkit/pull/1612)
- Don't auto-retry non-idempotent requests; honor rate-limit reset on 429 by @BYK with @sentry-junior in [#1677](https://github.com/getsentry/toolkit/pull/1677)
- Preserve trace attributes in field projections by @betegon in [#1665](https://github.com/getsentry/toolkit/pull/1665)
- Explain rejected Explore field expressions by @betegon in [#1661](https://github.com/getsentry/toolkit/pull/1661)
- Honor event IDs after issue short IDs by @betegon in [#1662](https://github.com/getsentry/toolkit/pull/1662)
- Preserve valid Explore queries and metric expressions by @betegon in [#1660](https://github.com/getsentry/toolkit/pull/1660)
- Remove stale issue command suggestions by @betegon in [#1656](https://github.com/getsentry/toolkit/pull/1656)
- Improve missing-context recovery by @betegon in [#1634](https://github.com/getsentry/toolkit/pull/1634)
- Refresh tokens with a corrupt issued_at by @BYK with @sentry-junior in [#1648](https://github.com/getsentry/toolkit/pull/1648)
- Split paginate() limits evenly and return Sentry-compatible cursors by @BYK with @sentry-junior in [#1642](https://github.com/getsentry/toolkit/pull/1642)
- Route all limit-bounded pagination through paginate() by @BYK with @sentry-junior in [#1625](https://github.com/getsentry/toolkit/pull/1625)
- Handle malformed sourcemaps and timestamps by @BYK with @sentry-junior in [#1609](https://github.com/getsentry/toolkit/pull/1609)
- Stop dashboard revisions pagination from skipping rows by @BYK with @sentry-junior in [#1608](https://github.com/getsentry/toolkit/pull/1608)
- Match SDK variadic flags and streaming targets to the runtime by @BYK with @sentry-junior in [#1607](https://github.com/getsentry/toolkit/pull/1607)
- Silence dropped connections and bad sourcemap directories by @BYK with @sentry-junior in [#1606](https://github.com/getsentry/toolkit/pull/1606)
- Accept user.display as a replay explore field by @BYK with @sentry-junior in [#1605](https://github.com/getsentry/toolkit/pull/1605)
- Reject custom header values that fetch cannot send by @BYK with @sentry-junior in [#1604](https://github.com/getsentry/toolkit/pull/1604)
- Narrow metric alert dataset before mapping by @betegon in [#1599](https://github.com/getsentry/toolkit/pull/1599)
- Show a compact command overview for bare `sentry` by @BYK with @sentry-junior in [#1596](https://github.com/getsentry/toolkit/pull/1596)
- Send native detector datasets and conditions for metric alerts by @BYK with @sentry-junior in [#1591](https://github.com/getsentry/toolkit/pull/1591)
- Detect Homebrew Cellar installs in cli uninstall by @BYK with @sentry-junior in [#1592](https://github.com/getsentry/toolkit/pull/1592)
- Use the issues endpoint's filtered counts for release: queries by @BYK with @sentry-junior in [#1590](https://github.com/getsentry/toolkit/pull/1590)
- Trace view unable to fetch span warning when using --full/--json by @lzhao-sentry in [#1577](https://github.com/getsentry/toolkit/pull/1577)
- Install Homebrew completions from the formula by @BYK with @sentry-junior in [#1555](https://github.com/getsentry/toolkit/pull/1555)
- Require return await for returned promises by @BYK and @claude with @sentry-junior in [#1556](https://github.com/getsentry/toolkit/pull/1556)
- Strip credentials from chunk-upload URL by @sentry in [#1569](https://github.com/getsentry/toolkit/pull/1569)
- Retry interrupted GET responses across commands by @betegon in [#1548](https://github.com/getsentry/toolkit/pull/1548)
- Resolve qualified dashboard IDs by @betegon in [#1550](https://github.com/getsentry/toolkit/pull/1550)
- Preserve quoted queries in pagination hints by @betegon in [#1549](https://github.com/getsentry/toolkit/pull/1549)
- Flatten release list results for session-based sorts by @sentry-junior in [#1543](https://github.com/getsentry/toolkit/pull/1543)
- Ignore ENOTCONN from disconnected mounts during file scans by @sentry-junior in [#1544](https://github.com/getsentry/toolkit/pull/1544)
- Write ZIP64 end records for sourcemap bundles over 65535 entries by @betegon with @sentry-junior in [#1540](https://github.com/getsentry/toolkit/pull/1540)
- Support list alias for sentry cli defaults by @sentry in [#1539](https://github.com/getsentry/toolkit/pull/1539)
- Scope issue list counts to the release: filter by @BYK with @sentry-junior in [#1512](https://github.com/getsentry/toolkit/pull/1512)
- Sort every Events dataset through a shared resolver by @sentry-junior in [#1521](https://github.com/getsentry/toolkit/pull/1521)
- Repair zsh completion during setup by @MathurAditya724 and @codex in [#1524](https://github.com/getsentry/toolkit/pull/1524)
- Handle Bun debug IDs and `// @bun` pragma in sourcemap inject by @BYK with @sentry-junior in [#1515](https://github.com/getsentry/toolkit/pull/1515)
- Improve fuzzy search in selectors and completions by @betegon in [#1498](https://github.com/getsentry/toolkit/pull/1498)
- Support multiple fully-qualified log paths in log view by @sentry and @sentry-junior in [#1463](https://github.com/getsentry/toolkit/pull/1463)
- Keep regex log queries intact in --query by @JoshuaKGoldberg and @claude in [#1407](https://github.com/getsentry/toolkit/pull/1407)
- Stub transport in telemetry tests to prevent production event leakage by @sentry in [#1464](https://github.com/getsentry/toolkit/pull/1464)
- Parse trace IDs from Sentry URLs and with trailing slashes by @sentry in [#1457](https://github.com/getsentry/toolkit/pull/1457)
- Sanitize project argument newlines by @sentry in [#1456](https://github.com/getsentry/toolkit/pull/1456)
- Preserve full log IDs in human output by @betegon in [#1455](https://github.com/getsentry/toolkit/pull/1455)
- Recover logs omitted by partial scans by @betegon in [#1451](https://github.com/getsentry/toolkit/pull/1451)
- Generate accurate command references by @BYK and @codex in [#1429](https://github.com/getsentry/toolkit/pull/1429)
- Honor configured organizations for short IDs by @betegon and @codex in [#1418](https://github.com/getsentry/toolkit/pull/1418)
- Route org-auth tokens to their instance by @BYK in [#1414](https://github.com/getsentry/toolkit/pull/1414)

#### Deps

- Bump Cloudflare toolchain and pin zod to patched release by @dcramer with @sentry-junior in [#1912](https://github.com/getsentry/toolkit/pull/1912)
- Bump agents to 0.32.0 and MCP SDK to 1.32.2 by @dcramer with @sentry-junior in [#1774](https://github.com/getsentry/toolkit/pull/1774)
- Bump @modelcontextprotocol/server to 2.4.0 for fast-uri 3.1.8 by @BYK with @sentry-junior in [#1758](https://github.com/getsentry/toolkit/pull/1758)

#### Mcp

- Report the shipped version in stdio serverInfo and User-Agent by @dcramer and @BYK with @sentry-junior in [#1994](https://github.com/getsentry/toolkit/pull/1994)
- Keep the env token's startup host when serving by @BYK with @sentry-junior in [#1801](https://github.com/getsentry/toolkit/pull/1801)
- Replace lone surrogates in tool responses by @betegon and @claude with @sentry-junior in [#1790](https://github.com/getsentry/toolkit/pull/1790)
- Limit tool input elements and request body size by @BYK with @sentry-junior in [#1780](https://github.com/getsentry/toolkit/pull/1780)
- Defer find_dropped_events and lock the default tool list by @dcramer with @sentry-junior in [#1700](https://github.com/getsentry/toolkit/pull/1700)
- Retry rate-limited GETs using Sentry rate-limit reset headers by @BYK with @sentry-junior in [#1673](https://github.com/getsentry/toolkit/pull/1673)
- Rewrite AND/OR in search_issues queries before calling Sentry by @BYK and @aliu39 with @sentry-junior in [#1671](https://github.com/getsentry/toolkit/pull/1671)
- Upgrade wrangler for worker-scoped deploy tokens by @betegon in [#1570](https://github.com/getsentry/toolkit/pull/1570)
- Reduce project constraint verification delays by @betegon in [#1551](https://github.com/getsentry/toolkit/pull/1551)

#### Search Events

- Document backtick \_if aggregate syntax by @wmak and @cursoragent in [#1494](https://github.com/getsentry/toolkit/pull/1494)
- Gate Seer translation on a rollout flag by @sentry-junior in [#1447](https://github.com/getsentry/toolkit/pull/1447)

#### Server

- Mark calls to unregistered tools as failed spans by @dcramer with @sentry-junior in [#1952](https://github.com/getsentry/toolkit/pull/1952)
- Stop advertising tool list change notifications by @betegon and @codex in [#1317](https://github.com/getsentry/toolkit/pull/1317)

#### Other

- (cli-docs) Restore code block styles on MDX pages by @claude with @sentry-junior in [#2000](https://github.com/getsentry/toolkit/pull/2000)
- (cloudflare) Bucket Claude-User clients as claude, not claude-desktop by @mrduncan with @sentry-junior in [#1516](https://github.com/getsentry/toolkit/pull/1516)
- (deploy) Survive stale Cloudflare deployment reads by @dcramer with @sentry-junior in [#1701](https://github.com/getsentry/toolkit/pull/1701)
- (docs-mcp) Limit request bodies and tool input elements by @BYK with @sentry-junior in [#1784](https://github.com/getsentry/toolkit/pull/1784)
- (evals) Run the eval suite on vitest-evals 0.18 by @dcramer with @sentry-junior in [#1973](https://github.com/getsentry/toolkit/pull/1973)
- (formatting) Read camelCase metric alert evidence and link to breach data by @BYK with @sentry-junior in [#1715](https://github.com/getsentry/toolkit/pull/1715)
- (local) Show SDK exception messages and stacks by @MathurAditya724 and @codex in [#1503](https://github.com/getsentry/toolkit/pull/1503)
- (logger) Keep falsy causes and literal % in error messages by @BYK with @sentry-junior in [#1779](https://github.com/getsentry/toolkit/pull/1779)
- (mcp-core) Allow string values in events-timeseries response by @betegon with @sentry and @sentry-junior in [#1424](https://github.com/getsentry/toolkit/pull/1424)
- (tools) Preserve issue activity source attribution by @cvxluo and @codex in [#1682](https://github.com/getsentry/toolkit/pull/1682)

### Documentation 📚

#### Cli

- Point the v3 migration guide at the published codemod by @BYK with @sentry-junior in [#1977](https://github.com/getsentry/toolkit/pull/1977)
- Correct short-suffix issue IDs and document the response cache by @BYK with @sentry-junior in [#1799](https://github.com/getsentry/toolkit/pull/1799)
- Correct CLI docs drift and guard against it by @sentry-junior in [#1667](https://github.com/getsentry/toolkit/pull/1667)
- Mark destructive commands in generated references by @BYK with @sentry-junior in [#1646](https://github.com/getsentry/toolkit/pull/1646)
- Generate and check docs that mirror CLI behavior by @claude and @BYK with @sentry-junior in [#1626](https://github.com/getsentry/toolkit/pull/1626)
- Reject sentry commands in fragment code blocks by @BYK with @sentry-junior in [#1639](https://github.com/getsentry/toolkit/pull/1639)
- Move remaining fragment examples into command metadata by @BYK with @sentry-junior in [#1633](https://github.com/getsentry/toolkit/pull/1633)
- Document allow-failure via the v3 migration shim by @BYK with @sentry-junior in [#1593](https://github.com/getsentry/toolkit/pull/1593)
- Fix broken doc links and stale SDK examples by @sentry-junior in [#1542](https://github.com/getsentry/toolkit/pull/1542)
- Correct self-hosted login, upgrade, and dev setup docs by @betegon with @sentry-junior in [#1541](https://github.com/getsentry/toolkit/pull/1541)
- Fix stale issue alert migration comment by @BYK with @sentry-junior in [#1525](https://github.com/getsentry/toolkit/pull/1525)
- Document conversation query filters by @vgrozdanic in [#1460](https://github.com/getsentry/toolkit/pull/1460)

#### Other

- (mcp) Add supported harness tiers and native tool search matrix by @dcramer with @sentry-junior in [#1862](https://github.com/getsentry/toolkit/pull/1862)

### Internal Changes 🔧

#### Cli

- Take API field descriptions from @sentry/api by @BYK with @sentry-junior in [#1967](https://github.com/getsentry/toolkit/pull/1967)
- Lint against forced exits and pin update check retries by @BYK with @sentry-junior in [#1955](https://github.com/getsentry/toolkit/pull/1955)
- Prefetch issue view details for org/numeric IDs by @betegon with @sentry-junior in [#1931](https://github.com/getsentry/toolkit/pull/1931)
- Run generators in one process by @BYK with @sentry-junior in [#1939](https://github.com/getsentry/toolkit/pull/1939)
- Read output fields from generated data, not schemas by @BYK with @sentry-junior in [#1923](https://github.com/getsentry/toolkit/pull/1923)
- Write top-level briefs once and generate root help data by @BYK with @sentry-junior in [#1921](https://github.com/getsentry/toolkit/pull/1921)
- Load top-level routes from a checked-in command manifest by @BYK with @sentry-junior in [#1918](https://github.com/getsentry/toolkit/pull/1918)
- Skip loading commands for --version and leading global flags by @BYK with @sentry-junior in [#1826](https://github.com/getsentry/toolkit/pull/1826)
- Check output.schema for commands with jsonTransform by @BYK with @sentry-junior in [#1869](https://github.com/getsentry/toolkit/pull/1869)
- Type-check command yields against their output config by @BYK with @sentry-junior in [#1854](https://github.com/getsentry/toolkit/pull/1854)
- Split multi-object debug files with symbolic's ObjectFile.data() by @sentry-junior in [#1857](https://github.com/getsentry/toolkit/pull/1857)
- Use Craft's versioning.files instead of the bump script by @BYK with @sentry-junior in [#1825](https://github.com/getsentry/toolkit/pull/1825)
- Derive command output types from their output schemas by @BYK with @sentry-junior in [#1830](https://github.com/getsentry/toolkit/pull/1830)
- Code-split the npm package and the SDK like the standalone binary by @BYK with @sentry-junior in [#1843](https://github.com/getsentry/toolkit/pull/1843)
- Cover the json-transform-uses-fields lint rule by @BYK with @sentry-junior in [#1816](https://github.com/getsentry/toolkit/pull/1816)
- Add regression tests for empty actions on metric alert triggers by @sentry in [#1818](https://github.com/getsentry/toolkit/pull/1818)
- Load only the top-level route a command runs by @BYK with @sentry-junior in [#1814](https://github.com/getsentry/toolkit/pull/1814)
- Escape Markdown with the shared toolkit-core builders by @BYK with @sentry-junior in [#1805](https://github.com/getsentry/toolkit/pull/1805)
- Split the SEA binary into a bootstrap and cached chunks by @BYK with @sentry-junior in [#1810](https://github.com/getsentry/toolkit/pull/1810)
- Use Craft's built-in post-release version bump by @BYK with @sentry-junior in [#1796](https://github.com/getsentry/toolkit/pull/1796)
- Replace consola with a small in-house logger by @BYK with @sentry-junior in [#1771](https://github.com/getsentry/toolkit/pull/1771)
- Read the route tree from a registry instead of app.ts by @BYK with @sentry-junior in [#1766](https://github.com/getsentry/toolkit/pull/1766)
- Give `__complete` its own light entry point by @BYK with @sentry-junior in [#1762](https://github.com/getsentry/toolkit/pull/1762)
- Load syntax highlighting lazily and allow compiling it out by @BYK with @sentry-junior in [#1765](https://github.com/getsentry/toolkit/pull/1765)
- Bundle only Zod's English locale by @BYK with @sentry-junior in [#1763](https://github.com/getsentry/toolkit/pull/1763)
- Remove the completion-only target parsers by @BYK with @sentry-junior in [#1750](https://github.com/getsentry/toolkit/pull/1750)
- Parse alert rule positionals before the command runs by @BYK with @sentry-junior in [#1745](https://github.com/getsentry/toolkit/pull/1745)
- Parse init, project create and dashboard create arguments before run by @BYK with @sentry-junior in [#1746](https://github.com/getsentry/toolkit/pull/1746)
- Parse issue view, explain, and merge positionals before run by @BYK with @sentry-junior in [#1747](https://github.com/getsentry/toolkit/pull/1747)
- Concurrently fetch previous release commit in setCommitsAuto by @sentry in [#1748](https://github.com/getsentry/toolkit/pull/1748)
- Bind org-only and opaque-ID positionals by @BYK with @sentry-junior in [#1744](https://github.com/getsentry/toolkit/pull/1744)
- Check dashboard and issue search arguments across commands by @sentry-junior in [#1742](https://github.com/getsentry/toolkit/pull/1742)
- Parse dashboard and issue arguments with the shared ID grammar by @BYK with @sentry-junior in [#1730](https://github.com/getsentry/toolkit/pull/1730)
- Ratchet hand-parsed positionals and test argument conventions by @BYK with @sentry-junior in [#1739](https://github.com/getsentry/toolkit/pull/1739)
- Parse event view arguments with the shared ID grammar by @BYK with @sentry-junior in [#1733](https://github.com/getsentry/toolkit/pull/1733)
- Parse issue arguments with their own grammar, before the command runs by @BYK with @sentry-junior in [#1729](https://github.com/getsentry/toolkit/pull/1729)
- Parse trace logs and span list arguments before they run by @BYK with @sentry-junior in [#1728](https://github.com/getsentry/toolkit/pull/1728)
- Parse list command targets in their positional by @BYK with @sentry-junior in [#1711](https://github.com/getsentry/toolkit/pull/1711)
- Parse every kind of ID argument with one grammar by @BYK with @sentry-junior in [#1714](https://github.com/getsentry/toolkit/pull/1714)
- Skip adjacent-event lookups on project event details by @BYK with @sentry-junior in [#1712](https://github.com/getsentry/toolkit/pull/1712)
- Use the shared api-retry policy by @BYK with @sentry-junior in [#1710](https://github.com/getsentry/toolkit/pull/1710)
- Move agent-conversation list onto the org-optional target positional by @BYK with @sentry-junior in [#1709](https://github.com/getsentry/toolkit/pull/1709)
- Parse target positionals in Stricli's argument scanner by @BYK with @sentry-junior in [#1655](https://github.com/getsentry/toolkit/pull/1655)
- Centralize target syntax and lint free-text help examples by @BYK with @sentry-junior in [#1652](https://github.com/getsentry/toolkit/pull/1652)
- Move explore onto the org-optional target positional by @BYK with @sentry-junior in [#1650](https://github.com/getsentry/toolkit/pull/1650)
- Define the org/project target syntax as a PEG grammar by @claude and @BYK with @sentry-junior in [#1638](https://github.com/getsentry/toolkit/pull/1638)
- Upgrade @sentry/api to 0.400.0 by @BYK with @sentry-junior in [#1645](https://github.com/getsentry/toolkit/pull/1645)
- Generate the SDK with the TypeScript AST instead of strings by @BYK with @sentry-junior in [#1644](https://github.com/getsentry/toolkit/pull/1644)
- Upgrade @sentry/api to 0.399.0 by @BYK with @sentry-junior in [#1643](https://github.com/getsentry/toolkit/pull/1643)
- Derive replay explore fields from the @sentry/api schema by @BYK with @sentry-junior in [#1617](https://github.com/getsentry/toolkit/pull/1617)
- Filter repositories by name in set-commits --auto by @scttcper and @claude in [#1538](https://github.com/getsentry/toolkit/pull/1538)
- Alert when nightly publishing stalls by @BYK with @sentry-junior in [#1530](https://github.com/getsentry/toolkit/pull/1530)
- Upgrade the API SDK with shared error compatibility by @betegon in [#1507](https://github.com/getsentry/toolkit/pull/1507)
- Mock browser in trace logs --web test by @JoshuaKGoldberg and @claude in [#1417](https://github.com/getsentry/toolkit/pull/1417)
- Smoke-test native macOS arm64 binary by @BYK in [#1416](https://github.com/getsentry/toolkit/pull/1416)

#### Deps

- Upgrade vitest to v5 by @scttcper and @claude in [#1757](https://github.com/getsentry/toolkit/pull/1757)
- Bump vite from 6.4.4 to 6.4.5 by @dependabot in [#1734](https://github.com/getsentry/toolkit/pull/1734)
- Bump @sentry/api to 0.425.0 by @BYK with @sentry-junior in [#1723](https://github.com/getsentry/toolkit/pull/1723)
- Bump sharp from 0.35.4 to 0.35.5 by @BYK with @dependabot and @sentry-junior in [#1425](https://github.com/getsentry/toolkit/pull/1425)
- Share one @sentry/api version through the pnpm catalog by @BYK with @sentry-junior in [#1672](https://github.com/getsentry/toolkit/pull/1672)
- Bump body-parser from 2.2.2 to 2.4.0 by @BYK with @dependabot and @sentry-junior in [#1641](https://github.com/getsentry/toolkit/pull/1641)
- Bump zod from 4.5.4 to 4.6.6 by @BYK with @dependabot and @sentry-junior in [#1640](https://github.com/getsentry/toolkit/pull/1640)
- Align Wrangler through the workspace catalog by @betegon in [#1598](https://github.com/getsentry/toolkit/pull/1598)
- Bump hono from 4.13.8 to 4.13.11 by @dependabot in [#1567](https://github.com/getsentry/toolkit/pull/1567)
- Update Vite 6 and Vite 8 dependencies by @codex with @dependabot in [#1562](https://github.com/getsentry/toolkit/pull/1562)
- Bump @modelcontextprotocol/server from 2.0.0 to 2.3.0 by @codex with @dependabot in [#1566](https://github.com/getsentry/toolkit/pull/1566)
- Bump @modelcontextprotocol/sdk from 1.31.0 to 1.32.0 by @dependabot in [#1565](https://github.com/getsentry/toolkit/pull/1565)
- Bump Sentry JavaScript SDK catalog to 11.6.0 by @cleptric with @sentry-junior in [#1450](https://github.com/getsentry/toolkit/pull/1450)
- Bump @modelcontextprotocol/sdk from 1.30.0 to 1.31.0 by @dependabot in [#1428](https://github.com/getsentry/toolkit/pull/1428)

#### Deps Dev

- Bump @hono/node-server from 2.1.1 to 2.1.3 by @dependabot in [#1707](https://github.com/getsentry/toolkit/pull/1707)
- Bump undici from 7.24.4 to 7.30.1 by @BYK with @dependabot and @sentry-junior in [#1685](https://github.com/getsentry/toolkit/pull/1685)

#### Docs Mcp

- Deploy from Toolkit after main CI by @betegon in [#1664](https://github.com/getsentry/toolkit/pull/1664)
- Migrate docs Worker to Toolkit by @betegon in [#1597](https://github.com/getsentry/toolkit/pull/1597)

#### Lint

- Enable type-aware Oxlint rules disabled in #1556 by @BYK with @sentry-junior in [#1578](https://github.com/getsentry/toolkit/pull/1578)
- Remove Biome from Toolkit by @BYK in [#1426](https://github.com/getsentry/toolkit/pull/1426)

#### Mcp

- Always send MCP telemetry to the CLI's project by @BYK with @sentry-junior in [#1969](https://github.com/getsentry/toolkit/pull/1969)
- Call shared replay endpoints by @BYK with @sentry-junior in [#1850](https://github.com/getsentry/toolkit/pull/1850)
- Type metric evidence against generated @sentry/api schema by @sentry-junior in [#1822](https://github.com/getsentry/toolkit/pull/1822)
- Load the server stack only when the stdio server starts by @BYK with @sentry-junior in [#1764](https://github.com/getsentry/toolkit/pull/1764)
- Call shared organization endpoints from SentryApiService by @sentry-junior in [#1741](https://github.com/getsentry/toolkit/pull/1741)
- Send SentryApiService requests through a shared request core by @sentry-junior in [#1737](https://github.com/getsentry/toolkit/pull/1737)
- Send Sentry API requests through the shared transport by @BYK with @sentry-junior in [#1722](https://github.com/getsentry/toolkit/pull/1722)
- Move issue and event reads onto @sentry/api by @BYK with @sentry-junior in [#1713](https://github.com/getsentry/toolkit/pull/1713)
- Use events-timeseries for search_events time series by @edwardgou-sentry in [#1431](https://github.com/getsentry/toolkit/pull/1431)

#### Release

- Update .craft.yml for craft 3.9.0 by @BYK with @sentry-junior in [#1915](https://github.com/getsentry/toolkit/pull/1915)
- Enable Craft AI changelog summaries by @MathurAditya724 with @sentry-junior in [#1716](https://github.com/getsentry/toolkit/pull/1716)

#### Toolkit Core

- Move pagination, cache, retry, and transport under api-client by @BYK with @sentry-junior in [#1736](https://github.com/getsentry/toolkit/pull/1736)
- Start the shared API client with errors and response reading by @sentry-junior in [#1732](https://github.com/getsentry/toolkit/pull/1732)
- Share the response cache policy with the MCP by @BYK with @sentry-junior in [#1688](https://github.com/getsentry/toolkit/pull/1688)
- Use the published @sentry/search-syntax package by @BYK with @sentry-junior in [#1689](https://github.com/getsentry/toolkit/pull/1689)
- Share limit-bounded pagination with the MCP by @BYK with @sentry-junior in [#1683](https://github.com/getsentry/toolkit/pull/1683)

#### Other

- (api) Skip adjacent-event lookups on event details by @BYK with @sentry-junior in [#1705](https://github.com/getsentry/toolkit/pull/1705)
- (cloudflare) Align test runtime with Wrangler by @betegon in [#1676](https://github.com/getsentry/toolkit/pull/1676)
- (deploy) Skip superseded deploys instead of failing them by @dcramer with @sentry-junior in [#1920](https://github.com/getsentry/toolkit/pull/1920)
- (mcp-cloudflare) Remove unused better-sqlite3 dependency by @BYK with @sentry-junior in [#1941](https://github.com/getsentry/toolkit/pull/1941)
- (node) Bump Node pins to 22.23.4 and 24.22.1 by @geoffg-sentry with @sentry-junior in [#1576](https://github.com/getsentry/toolkit/pull/1576)
- (test) Fall back to a placeholder SENTRY_CLIENT_ID for fork PRs by @BYK with @sentry-junior in [#1804](https://github.com/getsentry/toolkit/pull/1804)
- Finish the @sentry/api follow-ups from #1942 by @BYK with @sentry-junior in [#1961](https://github.com/getsentry/toolkit/pull/1961)
- Use the @sentry/api client and delete the toolkit-core copy by @BYK with @sentry-junior in [#1942](https://github.com/getsentry/toolkit/pull/1942)
- Give the PR risk label test job its own check name by @BYK with @sentry-junior in [#1847](https://github.com/getsentry/toolkit/pull/1847)
- Run package checks from the test.yml matrix by @BYK with @sentry-junior in [#1778](https://github.com/getsentry/toolkit/pull/1778)
- Prefer spread over Array.from() repo-wide by @BYK with @sentry-junior in [#1724](https://github.com/getsentry/toolkit/pull/1724)
- Check formatting with oxfmt in lint by @JoshuaKGoldberg and @claude in [#1547](https://github.com/getsentry/toolkit/pull/1547)

### Other

- Use Sentry SDK calls for MCP organization lists by @BYK in [#1462](https://github.com/getsentry/toolkit/pull/1462)
- Share Sentry resource identity types across CLI and MCP by @BYK in [#1449](https://github.com/getsentry/toolkit/pull/1449)
- Share credential-scoped region lookup caching by @BYK in [#1445](https://github.com/getsentry/toolkit/pull/1445)
- Share strict Sentry origin checks across CLI and MCP by @BYK in [#1444](https://github.com/getsentry/toolkit/pull/1444)
- Share Sentry API URLs and bearer headers by @BYK in [#1442](https://github.com/getsentry/toolkit/pull/1442)
- Share API path segment encoding across CLI and MCP by @BYK in [#1439](https://github.com/getsentry/toolkit/pull/1439)
- Make root docs the shared Toolkit home by @BYK in [#1438](https://github.com/getsentry/toolkit/pull/1438)
- Use the Sentry Link parser for MCP pagination by @BYK in [#1436](https://github.com/getsentry/toolkit/pull/1436)
- Share OAuth device polling outcomes across CLI and MCP by @BYK in [#1434](https://github.com/getsentry/toolkit/pull/1434)
- Import shared Sentry host helper directly by @BYK in [#1433](https://github.com/getsentry/toolkit/pull/1433)
- Share Sentry hostname recognition across CLI and MCP by @BYK in [#1430](https://github.com/getsentry/toolkit/pull/1430)
- Share OAuth device polling intervals between CLI and MCP by @BYK in [#1423](https://github.com/getsentry/toolkit/pull/1423)
- Adopt Oxc lint and format tooling for MCP and root by @BYK in [#1419](https://github.com/getsentry/toolkit/pull/1419)
- Keep generated CLI skill versions in sync after releases by @BYK in [#1415](https://github.com/getsentry/toolkit/pull/1415)

## 0.47.0

### New Features ✨

#### Cli

- Add replay download command by @gggritso in [#1392](https://github.com/getsentry/toolkit/pull/1392)
- Add dsn list command by @betegon in [#1365](https://github.com/getsentry/toolkit/pull/1365)
- Add feedback spam command by @betegon in [#1372](https://github.com/getsentry/toolkit/pull/1372)
- Add feedback unresolve command by @betegon in [#1369](https://github.com/getsentry/toolkit/pull/1369)
- Add feedback resolve command by @betegon in [#1366](https://github.com/getsentry/toolkit/pull/1366)

#### Other

- (search) Split search_events into dataset-specific tools by @sentry-junior in [#1374](https://github.com/getsentry/toolkit/pull/1374)

### Bug Fixes 🐛

#### Cli

- Validate repository list responses by @betegon in [#1364](https://github.com/getsentry/toolkit/pull/1364)
- Preserve a 401 on the final request attempt by @betegon in [#1370](https://github.com/getsentry/toolkit/pull/1370)

#### Other

- (api) Accept null legacy event context by @betegon in [#1353](https://github.com/getsentry/toolkit/pull/1353)
- (cloudflare) Upload built Worker and SPA assets by @BYK in [#1400](https://github.com/getsentry/toolkit/pull/1400)

### Internal Changes 🔧

- Update SDK to v11.1.0 and migrate tags to attributes by @JPeer264 in [#1347](https://github.com/getsentry/toolkit/pull/1347)

### Other

- Install CLI nightlies from Toolkit GHCR by @BYK in [#1403](https://github.com/getsentry/toolkit/pull/1403)
- Test the exact production Worker version before promotion by @BYK in [#1399](https://github.com/getsentry/toolkit/pull/1399)
- Move Cloudflare token to protected production environment by @BYK in [#1394](https://github.com/getsentry/toolkit/pull/1394)
- Publish Toolkit CLI nightlies to GHCR by @BYK in [#1393](https://github.com/getsentry/toolkit/pull/1393)
- Restore CLI changelog with automatic workspace notes by @BYK in [#1362](https://github.com/getsentry/toolkit/pull/1362)
- Restore guarded MCP production deployment by @BYK in [#1359](https://github.com/getsentry/toolkit/pull/1359)
- Regenerate CLI skill files for 0.47.0 by @BYK in [#1360](https://github.com/getsentry/toolkit/pull/1360)

## 0.46.0

### New Features ✨

- Move the CLI and its documentation to [getsentry/toolkit](https://github.com/getsentry/toolkit), preserving their Git history. Stable installers now fetch exact `cli@` releases from Toolkit, with a legacy fallback only when Toolkit returns 404, in [#1354](https://github.com/getsentry/toolkit/pull/1354).
- Configure Toolkit to publish the CLI binaries, npm package, Homebrew formula, and website in [#1354](https://github.com/getsentry/toolkit/pull/1354).

### Bug Fixes 🐛

- Keep CLI typechecking offline and support the ignored API schema in fresh checkouts in [#1320](https://github.com/getsentry/toolkit/pull/1320).
- Parse compact GitHub release responses, skip prerelease tags for stable installations, and preserve setup and upgrade compatibility in [#1320](https://github.com/getsentry/toolkit/pull/1320).
- Silence Seer errors on self-hosted instances without suppressing SaaS telemetry in [getsentry/cli#1651](https://github.com/getsentry/cli/pull/1651).
- Keep the v3 migration shim working for a release named `new` in [#1320](https://github.com/getsentry/toolkit/pull/1320).

### Documentation 📚

- Point the CLI website's GitHub link to Toolkit in [#1358](https://github.com/getsentry/toolkit/pull/1358).

## 0.45.0

### New Features ✨

#### Dashboard

- Render graphics with Spleen by @MathurAditya724 in [#1521](https://github.com/getsentry/cli/pull/1521)
- Add heatmap display type by @jared-outpost in [#1395](https://github.com/getsentry/cli/pull/1395)

#### Local

- Add Vercel Analytics by @MathurAditya724 in [#1563](https://github.com/getsentry/cli/pull/1563)
- Add browser viewer for local telemetry by @MathurAditya724 in [#1560](https://github.com/getsentry/cli/pull/1560)
- Add agent debugging stream by @MathurAditya724 in [#1538](https://github.com/getsentry/cli/pull/1538)

#### Status

- Probe Statuspage summary directly instead of host heuristic by @jared-outpost in [#1510](https://github.com/getsentry/cli/pull/1510)
- Add `sentry status` command group by @jared-outpost in [#1494](https://github.com/getsentry/cli/pull/1494)

#### Other

- (cli) Add toolkit upgrade bridge by @BYK in [#1569](https://github.com/getsentry/cli/pull/1569)
- (config) Follow XDG Base Directory spec for config location by @jared-outpost in [#1503](https://github.com/getsentry/cli/pull/1503)
- (errors) Wire up no-silent-catch lint rule, drop ratchet baseline by @jared-outpost in [#1532](https://github.com/getsentry/cli/pull/1532)
- (init) Track completion-screen actions in run telemetry by @betegon in [#1534](https://github.com/getsentry/cli/pull/1534)
- (telemetry) Refresh coding agent detection by @betegon in [#1571](https://github.com/getsentry/cli/pull/1571)

### Bug Fixes 🐛

#### Cli

- Log UID resolution failures in sentry cli fix by @cursor in [#1541](https://github.com/getsentry/cli/pull/1541)
- Handle empty regionUrl from self-hosted Sentry by @sentry in [#1522](https://github.com/getsentry/cli/pull/1522)

#### Dashboard

- Use revision restore endpoint by @skaasten in [#1529](https://github.com/getsentry/cli/pull/1529)
- Cap high-DPI graphics canvases by @MathurAditya724 in [#1527](https://github.com/getsentry/cli/pull/1527)
- Log graphics renderer selection by @MathurAditya724 in [#1508](https://github.com/getsentry/cli/pull/1508)
- Render graphics on kitty terminals without cell geometry by @jared-outpost in [#1507](https://github.com/getsentry/cli/pull/1507)

#### Init

- Stop recording skipped verification as an error by @betegon in [#1544](https://github.com/getsentry/cli/pull/1544)
- Gate unsupported --features and tag dry-run runs by @betegon in [#1535](https://github.com/getsentry/cli/pull/1535)

#### Telemetry

- Log process-tree walk failures in agent detection by @cursor in [#1542](https://github.com/getsentry/cli/pull/1542)
- Silence CliError for process exit code 1 by @sentry in [#1449](https://github.com/getsentry/cli/pull/1449)

#### Other

- (alerts) Remove deprecated transactions dataset by @mjq in [#1516](https://github.com/getsentry/cli/pull/1516)
- (arg-parsing) Handle space-separated event IDs from agents by @sentry in [#1530](https://github.com/getsentry/cli/pull/1530)
- (dashboards) Remove references to removed datasets by @mjq in [#1515](https://github.com/getsentry/cli/pull/1515)
- (dif) Log errors in tryProguard and tryObject catch blocks by @cursor in [#1513](https://github.com/getsentry/cli/pull/1513)
- (docs) Explain regional model unavailability by @MathurAditya724 in [#1537](https://github.com/getsentry/cli/pull/1537)
- (event) Prevent immediate retry of rate-limited org in event view fallback by @sentry in [#1566](https://github.com/getsentry/cli/pull/1566)
- (explore) Send a stable sort on errors/discover so cursor pagination is deterministic by @jared-outpost in [#1520](https://github.com/getsentry/cli/pull/1520)
- (lint) Force-ignore output.ts from Biome type analysis (200k limit) by @betegon in [#1536](https://github.com/getsentry/cli/pull/1536)
- (org) Log region URL parse failures in org list by @cursor in [#1539](https://github.com/getsentry/cli/pull/1539)
- (scope-recovery) Log error in hasActiveOAuthGrant catch block by @cursor in [#1511](https://github.com/getsentry/cli/pull/1511)
- (sdk) Derive the published SentryOptions type from its source by @JPeer264 in [#1500](https://github.com/getsentry/cli/pull/1500)
- (sourcemap) Let `inject` run without authentication by @Gyeonghun-Park in [#1526](https://github.com/getsentry/cli/pull/1526)
- (version-check) Log errors in maybePrefetchPatches catch blocks by @cursor in [#1512](https://github.com/getsentry/cli/pull/1512)

### Documentation 📚

- Weekly documentation audit — add sentry docs/status coverage, install flags, plugin syntax by @cursor in [#1514](https://github.com/getsentry/cli/pull/1514)

### Internal Changes 🔧

- (build) Stream normalization + ZIP emission for uploads by @jared-outpost in [#1498](https://github.com/getsentry/cli/pull/1498)
- Remove PR risk experiment workflow by @betegon in [#1570](https://github.com/getsentry/cli/pull/1570)
- Reference renamed coverage action by @MathurAditya724 in [#1533](https://github.com/getsentry/cli/pull/1533)
- Regenerate docs by @github-actions[bot] in [398ae52a](https://github.com/getsentry/cli/commit/398ae52a740cedc89add2567eb6e36821ee6ca40)
- Regenerate docs by @github-actions[bot] in [d2894a18](https://github.com/getsentry/cli/commit/d2894a187c484f995ff07903f65c54628e7fc1ae)

### Other

- explore: document sortable-dataset contract, drop dead discover entry by @jared-outpost in [#1524](https://github.com/getsentry/cli/pull/1524)

## 0.44.1

### Bug Fixes 🐛

- (sourcemap) Adopt a debug ID already present on the sourcemap by @msonnb in [#1496](https://github.com/getsentry/cli/pull/1496)

### Documentation 📚

- (cli) Drop hijacked consoledonottrack.com link by @sentry-junior in [#1504](https://github.com/getsentry/cli/pull/1504)

### Internal Changes 🔧

- Regenerate docs by @github-actions[bot] in [4892858f](https://github.com/getsentry/cli/commit/4892858f3be6abcfd5eb161e54af714c296e1d4e)

## 0.44.0

### New Features ✨

#### Docs

- Add query loading feedback by @MathurAditya724 in [#1475](https://github.com/getsentry/cli/pull/1475)
- Add docs command suite by @MathurAditya724 in [#1457](https://github.com/getsentry/cli/pull/1457)

#### Errors

- Replace silent-catch ratchet with a biome lint rule by @jared-outpost in [#1487](https://github.com/getsentry/cli/pull/1487)
- Enforce silent-catch check with a ratchet baseline by @jared-outpost in [#1471](https://github.com/getsentry/cli/pull/1471)

#### Other

- (api) Add shared paginate() helper for list endpoints by @jared-outpost in [#1486](https://github.com/getsentry/cli/pull/1486)
- (dashboard) Render complete dashboards as sixel by @jared-outpost in [#1410](https://github.com/getsentry/cli/pull/1410)
- (init) Support project-aware feature selection by @betegon in [#1455](https://github.com/getsentry/cli/pull/1455)
- (sdk) Add headers option to createSentrySDK by @JPeer264 in [#1465](https://github.com/getsentry/cli/pull/1465)
- (skill) Steer agents away from manual org/project discovery by @jared-outpost in [#1479](https://github.com/getsentry/cli/pull/1479)
- (ui) Add kitty graphics protocol support for inline images by @jared-outpost in [#1484](https://github.com/getsentry/cli/pull/1484)

### Bug Fixes 🐛

#### Cli

- Remediate vulnerable dependencies by @BYK in [#1495](https://github.com/getsentry/cli/pull/1495)
- Close undici global dispatcher on exit by @jared-outpost in [#1488](https://github.com/getsentry/cli/pull/1488)
- Force-exit safety net for all commands, not just init by @jared-outpost in [#1396](https://github.com/getsentry/cli/pull/1396)
- Rename AI conversations to agent conversations by @ArthurKnaus in [#1485](https://github.com/getsentry/cli/pull/1485)

#### Other

- (api) Report empty error responses by @BYK in [#1452](https://github.com/getsentry/cli/pull/1452)
- (conversations) Cap per_page at API_MAX_PER_PAGE and add auto-pagination by @cursor in [#1458](https://github.com/getsentry/cli/pull/1458)
- (dashboard) Scale Cozette sixel text by @BYK in [#1454](https://github.com/getsentry/cli/pull/1454)
- (db) Fix TDZ ReferenceError in getConfigDir by @sentry in [#1456](https://github.com/getsentry/cli/pull/1456)
- (lint) Flag three-arg autoPaginate in prefer-paginate-helper by @jared-outpost in [#1489](https://github.com/getsentry/cli/pull/1489)
- (release) Make missing git remote for set-commits --auto actionable by @jared-outpost in [#1474](https://github.com/getsentry/cli/pull/1474)
- (resolve) Skip org/project discovery when the DSN already identifies the target by @jared-outpost in [#1476](https://github.com/getsentry/cli/pull/1476)
- (schema) Report no-match searches instead of dumping the full list by @jared-outpost in [#1466](https://github.com/getsentry/cli/pull/1466)
- (sdk) Honor explicit token precedence by @MathurAditya724 in [#1464](https://github.com/getsentry/cli/pull/1464)
- (seer) Add debug logging to silent catch blocks in seer-trial by @cursor in [#1460](https://github.com/getsentry/cli/pull/1460)
- (telemetry) Add debug logging to silent catch blocks in completion-telemetry by @cursor in [#1459](https://github.com/getsentry/cli/pull/1459)

### Documentation 📚

- (agentic-usage) Add dotagents install path by @jared-outpost in [#1492](https://github.com/getsentry/cli/pull/1492)
- Weekly documentation audit — fix DSN table, Zod→Valibot drift, missing env vars, new commands by @cursor in [#1461](https://github.com/getsentry/cli/pull/1461)

### Internal Changes 🔧

- Add darwin-arm64 support to PR builds by @BYK in [#1490](https://github.com/getsentry/cli/pull/1490)
- Fix another syntax error by @BYK in [b3a4edfa](https://github.com/getsentry/cli/commit/b3a4edfa314b6cd89a52ef92a36338f75374b0c3)
- Fix syntax error by @BYK in [92853b30](https://github.com/getsentry/cli/commit/92853b30d3258631e905628e7b77507b5016a1d3)
- Fix eval-skill runs by @BYK in [#1483](https://github.com/getsentry/cli/pull/1483)
- Remove leftover Bun polyfills from the npm bundle by @jared-outpost in [#1468](https://github.com/getsentry/cli/pull/1468)
- Regenerate docs by @github-actions[bot] in [9850495c](https://github.com/getsentry/cli/commit/9850495cb1cddb5303df22e0602cdd4523a986a5)

## 0.43.0

### New Features ✨

#### Cli

- Add completion command by @MunifTanjim in [#1427](https://github.com/getsentry/cli/pull/1427)
- Persist agent-skills preference and improve skill docs by @jared-outpost in [#1408](https://github.com/getsentry/cli/pull/1408)

#### Init

- Redesign the completion screen around the first error by @betegon in [#1444](https://github.com/getsentry/cli/pull/1444)
- Add bounded stateless file reads by @betegon in [#1437](https://github.com/getsentry/cli/pull/1437)
- Echo workflow request IDs when resuming by @betegon in [#1436](https://github.com/getsentry/cli/pull/1436)
- Add feature setup review by @betegon in [#1413](https://github.com/getsentry/cli/pull/1413)

#### Other

- (docs) Add Vercel analytics and speed insights by @betegon in [#1399](https://github.com/getsentry/cli/pull/1399)
- (upgrade) Add --no-agent-skills flag by @jared-outpost in [#1407](https://github.com/getsentry/cli/pull/1407)

### Bug Fixes 🐛

#### Init

- Require explicit zero workflow exit by @betegon in [#1451](https://github.com/getsentry/cli/pull/1451)
- Start the plugin-installer handoff at the top of the screen by @betegon in [#1448](https://github.com/getsentry/cli/pull/1448)
- Align local file read policy by @betegon in [#1447](https://github.com/getsentry/cli/pull/1447)
- Stop duplicating step checks in the activity log by @betegon in [#1439](https://github.com/getsentry/cli/pull/1439)
- Keep protocol metadata out of local tools by @betegon in [#1438](https://github.com/getsentry/cli/pull/1438)
- Apply file changes safely by @betegon in [#1435](https://github.com/getsentry/cli/pull/1435)

#### Other

- (auth) Request team admin OAuth scope by @betegon in [#1373](https://github.com/getsentry/cli/pull/1373)
- (bundle) Stop writing a Bun polyfill onto globalThis by @JPeer264 in [#1421](https://github.com/getsentry/cli/pull/1421)
- (cli) Guard markdown rendering against undefined input by @sentry in [#1422](https://github.com/getsentry/cli/pull/1422)
- (dsn) Ignore docs placeholder DSNs by @sentry-junior in [#1416](https://github.com/getsentry/cli/pull/1416)
- (event) Handle issue short ID as second positional arg by @sentry in [#1420](https://github.com/getsentry/cli/pull/1420)
- (explore) Translate --environment to query for non-replays by @sentry in [#1442](https://github.com/getsentry/cli/pull/1442)
- (issue) Handle object headers in buildRequestMarkdown by @sentry in [#1441](https://github.com/getsentry/cli/pull/1441)
- (log) Handle org/log-id shorthand to prevent ContextError by @sentry in [#1445](https://github.com/getsentry/cli/pull/1445)
- (proguard) Restore leading slash in DIF assemble name by @gabriellanata in [#1372](https://github.com/getsentry/cli/pull/1372)
- (sdk) Pass each positional argument as its own argv token by @JPeer264 in [#1415](https://github.com/getsentry/cli/pull/1415)
- (snapshots) Create all-unchanged selective uploads by @betegon in [#1398](https://github.com/getsentry/cli/pull/1398)
- (span) Handle invalid trace ID in tryAutoSplitSpanArg by @sentry in [#1443](https://github.com/getsentry/cli/pull/1443)
- (trace) Scope trace/span list by numeric project ID by @MathurAditya724 in [#1364](https://github.com/getsentry/cli/pull/1364)

### Documentation 📚

- Weekly documentation audit — fix Zod→Valibot drift, stale versions, dataset list by @cursor in [#1400](https://github.com/getsentry/cli/pull/1400)

### Internal Changes 🔧

#### Init

- Simplify V2 file reads by @betegon in [#1450](https://github.com/getsentry/cli/pull/1450)
- Make list_dir bounded and metadata-only by @betegon in [#1446](https://github.com/getsentry/cli/pull/1446)

#### Other

- (deps) Upgrade Mastra client to 1.38 by @betegon in [#1411](https://github.com/getsentry/cli/pull/1411)
- Regenerate docs by @github-actions[bot] in [90768e40](https://github.com/getsentry/cli/commit/90768e40d7e0033aae5c126cd5b3309de271a236)

### Other

- upgrade eval agent models to sonnet-5 and gpt-5.6-luna by @jared-outpost in [#1393](https://github.com/getsentry/cli/pull/1393)

## 0.42.2

### Internal Changes 🔧

- Regenerate docs by @github-actions[bot] in [0f9320ae](https://github.com/getsentry/cli/commit/0f9320ae2dda2eea0c60543438de886f38188c81)

## 0.42.1

### Internal Changes 🔧

- (cli) Remove remaining zod usage, migrate to valibot by @jared-outpost in [#1389](https://github.com/getsentry/cli/pull/1389)
- Deploy docs through Vercel by @BYK in [#1391](https://github.com/getsentry/cli/pull/1391)
- Regenerate docs by @github-actions[bot] in [f805991b](https://github.com/getsentry/cli/commit/f805991b68b95800fb1a53da4ab838f12aba3e78)

## 0.42.0

### New Features ✨

- (auth) Make bare sentry auth run login by @sentry-junior in [#1380](https://github.com/getsentry/cli/pull/1380)
- (platform) Add `sentry platform list` command by @betegon in [#1366](https://github.com/getsentry/cli/pull/1366)

### Bug Fixes 🐛

#### Init

- Sort and align selector options by @betegon in [#1387](https://github.com/getsentry/cli/pull/1387)
- Improve task panel readability by @betegon in [#1386](https://github.com/getsentry/cli/pull/1386)
- Keep select prompts within terminal by @betegon in [#1385](https://github.com/getsentry/cli/pull/1385)
- Refresh auth before wizard startup by @betegon in [#1384](https://github.com/getsentry/cli/pull/1384)

#### Other

- (conversation) Parse details envelope instead of bare span array by @MathurAditya724 in [#1365](https://github.com/getsentry/cli/pull/1365)
- (explore) Remove deprecated `discover` and `transactions` datasets by @mjq in [#1368](https://github.com/getsentry/cli/pull/1368)
- (skill) Update Explore (`/events/`) datasets by @mjq in [#1369](https://github.com/getsentry/cli/pull/1369)
- Cap API per_page, guard null alert names, fix log hasMore logic by @cursor in [#1158](https://github.com/getsentry/cli/pull/1158)

### Documentation 📚

- Documentation audit — fix version claims, license, agent coverage, and auth examples by @cursor in [#1350](https://github.com/getsentry/cli/pull/1350)

### Internal Changes 🔧

#### Cli

- Migrate replay SDK validator from zod to valibot by @jared-outpost in [#1388](https://github.com/getsentry/cli/pull/1388)
- Migrate self-contained runtime validation from zod to valibot by @jared-outpost in [#1370](https://github.com/getsentry/cli/pull/1370)

#### Other

- (deps-dev) Bump hono from 4.12.33 to 4.12.34 in the npm_and_yarn group across 1 directory by @dependabot in [#1358](https://github.com/getsentry/cli/pull/1358)
- Remove disabled changelog-preview workflow by @oioki in [#1360](https://github.com/getsentry/cli/pull/1360)
- Remove accidental command-metadata.json by @jared-outpost in [#1359](https://github.com/getsentry/cli/pull/1359)
- Regenerate docs by @github-actions[bot] in [aa7f660d](https://github.com/getsentry/cli/commit/aa7f660d8e3d0b2236f067976447cbc683112121)

## 0.41.0

### New Features ✨

- (docs) Deploy CLI docs to Cloudflare with Craft by @jared-outpost in [#1354](https://github.com/getsentry/cli/pull/1354)
- (help) Support JSON output for --help flags by @jared-outpost in [#1337](https://github.com/getsentry/cli/pull/1337)
- (local) Inject Spotlight as a Wrangler Worker binding by @MathurAditya724 in [#1351](https://github.com/getsentry/cli/pull/1351)
- (project) Create multiple projects in one command by @betegon in [#1191](https://github.com/getsentry/cli/pull/1191)
- Add `sentry agent-conversation` command group for inspecting AI agent transcripts by @sergical in [#1020](https://github.com/getsentry/cli/pull/1020)

### Bug Fixes 🐛

#### Alert

- Normalize dataset aliases in metric alert commands by @sentry in [#1356](https://github.com/getsentry/cli/pull/1356)
- Handle missing conditions/actions in issue alert view by @sentry in [#1331](https://github.com/getsentry/cli/pull/1331)

#### Alerts

- Seed logicType/conditions when issue alert edit adds first action filter by @jared-outpost in [#1336](https://github.com/getsentry/cli/pull/1336)
- Migrate metric alert mutations to detectors API by @jared-outpost in [#1338](https://github.com/getsentry/cli/pull/1338)
- Create and edit issue alert rules via org-scoped /workflows/ by @betegon in [#1223](https://github.com/getsentry/cli/pull/1223)

#### Issue

- Case-insensitive short-ID detection for issue list recovery by @betegon in [#1210](https://github.com/getsentry/cli/pull/1210)
- Reject issue-1-style command-token args by @betegon in [#1209](https://github.com/getsentry/cli/pull/1209)

#### Local

- Don't abort when the port is held by an unhealthy sidecar by @MathurAditya724 in [#1344](https://github.com/getsentry/cli/pull/1344)
- Warn when the event stream cannot be attached by @MathurAditya724 in [#1343](https://github.com/getsentry/cli/pull/1343)
- Tail events in `run` when a server already owns the port by @MathurAditya724 in [#1342](https://github.com/getsentry/cli/pull/1342)
- Print one timestamp per event line and identify as a Spot… by @MathurAditya724 in [#1341](https://github.com/getsentry/cli/pull/1341)

#### Upgrade

- Delta apply progress bar shows percentage only (no GB scare) by @BYK in [#1355](https://github.com/getsentry/cli/pull/1355)
- Restrict delta patch from-version to same major.minor series by @BYK in [#1329](https://github.com/getsentry/cli/pull/1329)
- Use generated-patch from-version + close output fd synchronously by @BYK in [#1327](https://github.com/getsentry/cli/pull/1327)

#### Other

- (auth) Name .sentryclirc as token source in ignored-token hint by @jared-outpost in [#1346](https://github.com/getsentry/cli/pull/1346)
- (dashboard) Correctly validate span and tracemetrics aggregates by @sentry in [#1295](https://github.com/getsentry/cli/pull/1295)
- (docs) Remove footer GitHub icon covered by install banner by @sentry-junior in [#1324](https://github.com/getsentry/cli/pull/1324)
- (fs) Ignore ETIMEDOUT in scandir on network mounts by @sentry in [#1217](https://github.com/getsentry/cli/pull/1217)
- (logs) Correct severity query examples by @jamieQ in [#1328](https://github.com/getsentry/cli/pull/1328)
- (npm) Route bare "zlib" imports through the ESM namespace shim by @JPeer264 in [#1357](https://github.com/getsentry/cli/pull/1357)

### Documentation 📚

- (lore) Persist the project-create colon-syntax decision by @betegon in [#1352](https://github.com/getsentry/cli/pull/1352)

### Internal Changes 🔧

#### Cli

- Move --version/--help into the Stricli scanner, delete argv-glue by @jared-outpost in [#1348](https://github.com/getsentry/cli/pull/1348)
- Replace argv-hoist preprocessor with a Stricli top-level-flags patch by @jared-outpost in [#1340](https://github.com/getsentry/cli/pull/1340)

#### Deps

- Bump binpatch ^0.3.1 → ^0.4.0 by @BYK in [#1326](https://github.com/getsentry/cli/pull/1326)
- Bump the npm_and_yarn group across 2 directories with 3 updates by @dependabot in [#1322](https://github.com/getsentry/cli/pull/1322)

#### Other

- (api) Adopt SDK types for the projects domain by @betegon in [#1213](https://github.com/getsentry/cli/pull/1213)
- (upgrade) Adopt BYK/binpatch action for delta patch generation/publish by @BYK in [#1330](https://github.com/getsentry/cli/pull/1330)
- Fix 13 dependabot alerts via pnpm overrides + remove stale docs lockfile by @BYK in [#1332](https://github.com/getsentry/cli/pull/1332)
- Pre-shape repo into pnpm-workspace monorepo layout by @BYK in [#1254](https://github.com/getsentry/cli/pull/1254)
- Regenerate docs by @github-actions[bot] in [0b43edad](https://github.com/getsentry/cli/commit/0b43edad47386844ece1f9f288310e2683afce49)

## 0.40.0

### New Features ✨

- (api) Render image attachments inline via sixel on capable terminals by @jared-outpost in [#1310](https://github.com/getsentry/cli/pull/1310)
- (feedback) Add list and view commands by @betegon in [#1266](https://github.com/getsentry/cli/pull/1266)

### Bug Fixes 🐛

- (alert) Guard against undefined conditions/actions in list command by @sentry in [#1313](https://github.com/getsentry/cli/pull/1313)
- (auth) Clarify access token expiry wording by @betegon in [#1315](https://github.com/getsentry/cli/pull/1315)
- (fs) Ignore ELOOP errors during file scanning by @sentry in [#1320](https://github.com/getsentry/cli/pull/1320)
- (local) Point `trace view --web` at the trace detail route by @sergical in [#1314](https://github.com/getsentry/cli/pull/1314)
- (log) Scope log queries by numeric project ID by @jared-outpost in [#1318](https://github.com/getsentry/cli/pull/1318)
- (logger) Render log timestamps in local time instead of UTC by @MathurAditya724 in [#1311](https://github.com/getsentry/cli/pull/1311)
- (replays) Use `events` data source for issue replay count by @mjq in [#1316](https://github.com/getsentry/cli/pull/1316)

### Internal Changes 🔧

- (lint) Prevent generic isRecord guards by @betegon in [#1272](https://github.com/getsentry/cli/pull/1272)
- Regenerate docs by @github-actions[bot] in [3e292ee4](https://github.com/getsentry/cli/commit/3e292ee4beb5c8254e0f020d2bfaf64fa16a7132)

## 0.39.0

### New Features ✨

#### Build

- Support iOS XCArchive and IPA upload by @BYK in [#1185](https://github.com/getsentry/cli/pull/1185)
- Collect git/VCS metadata for build upload by @BYK in [#1174](https://github.com/getsentry/cli/pull/1174)
- Add `build upload` for Android APK/AAB by @BYK in [#1172](https://github.com/getsentry/cli/pull/1172)
- Add `build download` command for preprod artifacts by @BYK in [#1170](https://github.com/getsentry/cli/pull/1170)

#### Debug Files

- Add find command by @BYK in [#1189](https://github.com/getsentry/cli/pull/1189)
- Add --il2cpp-mapping for Unity IL2CPP line mappings by @BYK in [#1165](https://github.com/getsentry/cli/pull/1165)
- Extract embedded Portable PDBs from managed PEs by @BYK in [#1163](https://github.com/getsentry/cli/pull/1163)
- Scan inside .zip archives on upload by @BYK in [#1141](https://github.com/getsentry/cli/pull/1141)
- Honor server upload limits and add --derived-data by @BYK in [#1140](https://github.com/getsentry/cli/pull/1140)
- Add upload command (core) by @BYK in [#1139](https://github.com/getsentry/cli/pull/1139)
- Add print-sources command by @BYK in [#1138](https://github.com/getsentry/cli/pull/1138)

#### React Native

- Close remaining legacy parity gaps by @BYK in [#1198](https://github.com/getsentry/cli/pull/1198)
- Add xcode command by @BYK in [#1193](https://github.com/getsentry/cli/pull/1193)
- Add gradle command by @BYK in [#1192](https://github.com/getsentry/cli/pull/1192)

#### Release

- Add --from to scope set-commits to a local range by @betegon in [#1197](https://github.com/getsentry/cli/pull/1197)
- Filter set-commits by path for monorepos (CLI-339) by @betegon in [#1159](https://github.com/getsentry/cli/pull/1159)

#### Snapshots

- Add upload command by @BYK in [#1186](https://github.com/getsentry/cli/pull/1186)
- Add `snapshots diff` by @BYK in [#1179](https://github.com/getsentry/cli/pull/1179)
- Add `snapshots download` by @BYK in [#1176](https://github.com/getsentry/cli/pull/1176)

#### Other

- (banner) Sixel image banner on capable terminals by @BYK in [#1187](https://github.com/getsentry/cli/pull/1187)
- (ci) Add PR risk experiment workflow by @betegon in [#1129](https://github.com/getsentry/cli/pull/1129)
- (db) Support Node.js 18+ for the npm package via WASM SQLite fallback by @BYK in [#1260](https://github.com/getsentry/cli/pull/1260)
- (info) Add info command by @BYK in [#1190](https://github.com/getsentry/cli/pull/1190)
- (init) Measure interactive prompt wait time by @betegon in [#1257](https://github.com/getsentry/cli/pull/1257)
- (local) Surface trace IDs, attribute table, and fix AI filter by @jared-outpost in [#1133](https://github.com/getsentry/cli/pull/1133)
- (upgrade) Progress bars for delta-patch apply and full download by @BYK in [#1281](https://github.com/getsentry/cli/pull/1281)
- Add ESM export by @JPeer264 in [#1288](https://github.com/getsentry/cli/pull/1288)
- Replace CLI banner with block-art SENTRY wordmark by @BYK in [#1169](https://github.com/getsentry/cli/pull/1169)

### Bug Fixes 🐛

#### Alerts

- Read metric alert rules from org-scoped /detectors/ by @jared-outpost in [#1275](https://github.com/getsentry/cli/pull/1275)
- Delete issue alert rules via org-scoped /workflows/ by @betegon in [#1216](https://github.com/getsentry/cli/pull/1216)
- Read issue alert rules from org-scoped /workflows/ by @betegon in [#1215](https://github.com/getsentry/cli/pull/1215)

#### Auth

- Only treat 401/403 as an invalid token on login (CLI-19) by @BYK in [#1153](https://github.com/getsentry/cli/pull/1153)
- Add alerts:read and alerts:write to default OAuth scopes by @sergical in [#1137](https://github.com/getsentry/cli/pull/1137)

#### Ci

- Use temp config dir in npm smoke test to prevent WASM SQLite crash by @MathurAditya724 in [#1282](https://github.com/getsentry/cli/pull/1282)
- Clear auth tokens in npm smoke test to prevent WASM SQLite crash by @MathurAditya724 in [#1278](https://github.com/getsentry/cli/pull/1278)
- Grant PR risk write permission by @betegon in [#1136](https://github.com/getsentry/cli/pull/1136)
- Allow PR risk labels by @betegon in [#1135](https://github.com/getsentry/cli/pull/1135)

#### Debug Files

- Accurate upload count and preserve --require-all hint by @BYK in [#1167](https://github.com/getsentry/cli/pull/1167)
- Exit non-zero when files are dropped for size by @BYK in [#1146](https://github.com/getsentry/cli/pull/1146)
- Map targeted object for --il2cpp-mapping + free WASM handles by @BYK in [#1166](https://github.com/getsentry/cli/pull/1166)

#### Error Reporting

- Stop reporting network fetch failures as crashes (CLI-16W) by @BYK in [#1152](https://github.com/getsentry/cli/pull/1152)
- Silence search-query parse 400s (CLI-FA) by @BYK in [#1151](https://github.com/getsentry/cli/pull/1151)
- Silence ContextError to stop crash reports (CLI-3B) by @BYK in [#1149](https://github.com/getsentry/cli/pull/1149)

#### Event

- Recognize numeric issue IDs and bare 'latest' in 'event view' by @sentry in [#1297](https://github.com/getsentry/cli/pull/1297)
- Correctly parse project/event-id in view command by @sentry in [#1263](https://github.com/getsentry/cli/pull/1263)

#### Init

- Allow org admins to create projects when member creation is disabled by @MathurAditya724 in [#1284](https://github.com/getsentry/cli/pull/1284)
- Retry transient auth validation once by @betegon in [#1271](https://github.com/getsentry/cli/pull/1271)
- Keep Ink task progress in sync by @betegon in [#1259](https://github.com/getsentry/cli/pull/1259)
- Terminate verification process trees by @betegon in [#1258](https://github.com/getsentry/cli/pull/1258)
- Preserve welcome banner alignment by @betegon in [#1255](https://github.com/getsentry/cli/pull/1255)
- Extend API timeout to 210 seconds by @betegon in [#1252](https://github.com/getsentry/cli/pull/1252)

#### Issue

- Ensure --into flag is resolved with multiple positional args by @sentry in [#1256](https://github.com/getsentry/cli/pull/1256)
- Stop collapsing stats on piped output and JSON defaults by @betegon in [#1221](https://github.com/getsentry/cli/pull/1221)
- Report issue not found instead of project not found by @betegon in [#1207](https://github.com/getsentry/cli/pull/1207)
- Accept multi-line issue identifiers by keeping first line (CLI-1G1) by @BYK in [#1148](https://github.com/getsentry/cli/pull/1148)

#### Release

- Polish --from ref errors and dashed-value parsing by @betegon in [#1203](https://github.com/getsentry/cli/pull/1203)
- Make set-commits --clear actually clear commits by @betegon in [#1196](https://github.com/getsentry/cli/pull/1196)

#### Resolution

- Correct hint for bare suffix in org/suffix issue ID by @sentry in [#1296](https://github.com/getsentry/cli/pull/1296)
- Prevent duplicate org in trace ID resolution by @sentry in [#1289](https://github.com/getsentry/cli/pull/1289)

#### Upgrade

- Nightly discovery hits wrong GHCR package (silent 404 → full-download fallback) by @BYK in [#1304](https://github.com/getsentry/cli/pull/1304)
- Bound untrusted patch newSize to prevent pre-verification OOM by @BYK in [#1279](https://github.com/getsentry/cli/pull/1279)

#### Other

- (agent-skills) Write skill files atomically to prevent partial reads by @BYK in [#1144](https://github.com/getsentry/cli/pull/1144)
- (api) Stream binary responses without UTF-8 decoding by @sentry-junior in [#1305](https://github.com/getsentry/cli/pull/1305)
- (arg-parsing) Allow project display names with spaces in org/project argument by @sentry in [#1116](https://github.com/getsentry/cli/pull/1116)
- (cli) Allow '=' as key-value separator for tags and extra flags by @sentry in [#1285](https://github.com/getsentry/cli/pull/1285)
- (db) Recover WASM SQLite locks via PID sentinel, not a 60s age window by @BYK in [#1261](https://github.com/getsentry/cli/pull/1261)
- (dsn) Ignore EINVAL from readdirSync on special files by @sentry in [#1286](https://github.com/getsentry/cli/pull/1286)
- (errors) Surface user search-query 400s as ValidationError, keep CLI-built 400s reported (CLI-FA) by @BYK in [#1154](https://github.com/getsentry/cli/pull/1154)
- (local) Handle standalone span items, Cloudflare SDK source, and warn level by @MathurAditya724 in [#1276](https://github.com/getsentry/cli/pull/1276)
- (metrics) Prevent duplicate metric suggestions in error by @sentry in [#1299](https://github.com/getsentry/cli/pull/1299)
- (resolve) Guide users to org/project instead of silencing the auto-detect error (CLI-3B) by @BYK in [#1155](https://github.com/getsentry/cli/pull/1155)
- (resolve-target) Hint numeric project IDs in 404 suggestions by @betegon in [#1208](https://github.com/getsentry/cli/pull/1208)
- (seer) Read sentry_run_id instead of the deprecated run_id by @trevor-e in [#1224](https://github.com/getsentry/cli/pull/1224)
- (sourcemap) Derive debug ID from JS + map so distinct chunks don't collide (#3350) by @BYK in [#1162](https://github.com/getsentry/cli/pull/1162)
- (span) Correctly parse multi-segment trace targets in single-arg view by @sentry in [#1283](https://github.com/getsentry/cli/pull/1283)
- (trace) Allow 'trace view' to work with org-scoped targets by @sentry in [#1291](https://github.com/getsentry/cli/pull/1291)
- Guard response.json() and validate external API response shapes by @cursor in [#1301](https://github.com/getsentry/cli/pull/1301)

### Documentation 📚

#### Site

- Update og images by @betegon in [#1188](https://github.com/getsentry/cli/pull/1188)
- Use brand fonts (Dammit Sans headings, Rubik body) by @BYK in [#1183](https://github.com/getsentry/cli/pull/1183)
- Adopt new Sentry CLI brand lockup + app-icon favicon by @BYK in [#1181](https://github.com/getsentry/cli/pull/1181)

#### Other

- (debug-files) Drop planned --symbol-maps (BCSymbolMap) support by @BYK in [#1168](https://github.com/getsentry/cli/pull/1168)
- (getting-started) Remove redundant Installation heading, fix platform support table by @sergical in [#1195](https://github.com/getsentry/cli/pull/1195)
- (lore) Mark multi-region fan-out entry as superseded by @betegon in [#1214](https://github.com/getsentry/cli/pull/1214)
- Add v3→v4 migration guide (sentry-cli → sentry) by @BYK in [#1201](https://github.com/getsentry/cli/pull/1201)
- Note `sentry cli setup` for package manager installs by @sergical in [#1204](https://github.com/getsentry/cli/pull/1204)
- Refresh README banner with new brand art + gradient by @BYK in [#1178](https://github.com/getsentry/cli/pull/1178)
- Note ambiguous-width limitation of block-art banner by @BYK in [#1177](https://github.com/getsentry/cli/pull/1177)

### Internal Changes 🔧

#### Deps

- Bump js-yaml to 3.15.0 via pnpm override by @betegon in [#1206](https://github.com/getsentry/cli/pull/1206)
- Bump @sentry/api to 0.253.0 and adopt token operationIds by @betegon in [#1194](https://github.com/getsentry/cli/pull/1194)
- Add content assertions for Sentry tree-shaking patches by @BYK in [#1175](https://github.com/getsentry/cli/pull/1175)
- Bump patched deps to latest and regenerate patches by @BYK in [#1173](https://github.com/getsentry/cli/pull/1173)
- Pin patched dependency keys to exact versions by @BYK in [#1171](https://github.com/getsentry/cli/pull/1171)

#### Docs

- Bump starlight theme to 0.8.0 by @sentry-junior in [#1287](https://github.com/getsentry/cli/pull/1287)
- Clean up PR previews on close + scheduled safety-net sweep by @BYK in [#1202](https://github.com/getsentry/cli/pull/1202)

#### Upgrade

- Adopt binpatch@0.3.0 for delta self-update by @BYK in [#1298](https://github.com/getsentry/cli/pull/1298)
- Vectorize bspatch diff-add with SWAR (4x faster apply) by @BYK in [#1280](https://github.com/getsentry/cli/pull/1280)

#### Other

- (debug-files) Scan paths via shared walkFiles walker by @BYK in [#1150](https://github.com/getsentry/cli/pull/1150)
- (eval) Support OpenRouter for skill-eval and init-eval judges by @MathurAditya724 in [#1306](https://github.com/getsentry/cli/pull/1306)
- (organizations) List orgs from control silo in a single call by @betegon in [#1212](https://github.com/getsentry/cli/pull/1212)
- (snapshots) Stream-extract downloaded archives by @BYK in [#1184](https://github.com/getsentry/cli/pull/1184)
- Bump binpatch ^0.3.0 → ^0.3.1 by @BYK in [#1309](https://github.com/getsentry/cli/pull/1309)
- Load .env.local in tsx and cli dev scripts by @MathurAditya724 in [#1227](https://github.com/getsentry/cli/pull/1227)
- Pin Node to exact patched versions via central env vars by @BYK in [#1145](https://github.com/getsentry/cli/pull/1145)
- Regenerate docs by @github-actions[bot] in [def1a782](https://github.com/getsentry/cli/commit/def1a782ffdb52a1e97fcf6571ca24a61e9c7a99)

## 0.38.0

### New Features ✨

#### Debug Files

- Add bundle-sources command by @BYK in [#1126](https://github.com/getsentry/cli/pull/1126)
- Migrate DIF parser to the Archive/ObjectFile API by @BYK in [#1124](https://github.com/getsentry/cli/pull/1124)

#### Other

- (issue) Default to recommended sort on Sentry SaaS by @BYK in [#1123](https://github.com/getsentry/cli/pull/1123)
- `debug-files check` — parse DIFs via @sentry/symbolic (WASM) by @BYK in [#1109](https://github.com/getsentry/cli/pull/1109)
- Implement `debug-files bundle-jvm` command by @BYK in [#1089](https://github.com/getsentry/cli/pull/1089)

### Bug Fixes 🐛

- (alias) Only strip common word prefix from slugs that start with it by @BYK in [#1131](https://github.com/getsentry/cli/pull/1131)
- (auth) Apply host-trust gate to auto-login by @betegon in [#1122](https://github.com/getsentry/cli/pull/1122)
- (cli) Make `sentry cli --version` print the version by @BYK in [#1128](https://github.com/getsentry/cli/pull/1128)
- (init) Rotate spinner messages during long plan-codemods wait by @jared-outpost in [#1108](https://github.com/getsentry/cli/pull/1108)
- (local) Surface trace events inline in `sentry local run` by @jared-outpost in [#1105](https://github.com/getsentry/cli/pull/1105)
- (logs) Replace .parse() with .safeParse() to prevent ZodError crash on self-hosted by @jared-outpost in [#1096](https://github.com/getsentry/cli/pull/1096)
- (upgrade) Create missing install dir and skip stale stored path by @BYK in [#1125](https://github.com/getsentry/cli/pull/1125)

### Internal Changes 🔧

#### Deps

- Bump astro from 6.3.7 to 6.4.6 in /docs in the npm_and_yarn group across 1 directory by @dependabot in [#1113](https://github.com/getsentry/cli/pull/1113)
- Bump vulnerable transitive deps to patch GHSA advisories by @BYK in [#1106](https://github.com/getsentry/cli/pull/1106)

#### Other

- (deps-dev) Bump esbuild from 0.25.12 to 0.28.1 in the npm_and_yarn group across 1 directory by @dependabot in [#1101](https://github.com/getsentry/cli/pull/1101)
- (upgrade) Apply delta patch chains in memory with cached base reads by @BYK in [#1127](https://github.com/getsentry/cli/pull/1127)
- Fix 5 dependabot alerts via pnpm overrides by @BYK in [#1130](https://github.com/getsentry/cli/pull/1130)
- Regenerate docs by @github-actions[bot] in [f1f60303](https://github.com/getsentry/cli/commit/f1f603036aecac16048498e32f60d27dffd5a227)

## 0.37.0

### New Features ✨

- Remove 25 response-type `as unknown as` casts from API layer by @jared-outpost in [#1090](https://github.com/getsentry/cli/pull/1090)
- Implement `code-mappings upload` command by @BYK in [#1086](https://github.com/getsentry/cli/pull/1086)
- Implement `dart-symbol-map upload` command by @BYK in [#1085](https://github.com/getsentry/cli/pull/1085)
- Implement `cli uninstall` command by @BYK in [#1084](https://github.com/getsentry/cli/pull/1084)
- Implement `bash-hook` command for shell error reporting by @BYK in [#1083](https://github.com/getsentry/cli/pull/1083)

### Bug Fixes 🐛

- (build) Ignore NODE_OPTIONS in the SEA binary to keep the V8 code cache valid by @BYK in [#1092](https://github.com/getsentry/cli/pull/1092)
- (dashboard) Guard against undefined titles in list and resolve by @jared-outpost in [#1097](https://github.com/getsentry/cli/pull/1097)
- (init) Show actionable error when org is over its member limit by @betegon in [#1091](https://github.com/getsentry/cli/pull/1091)
- Handle slashes in default branch names for code-mappings by @BYK in [#1088](https://github.com/getsentry/cli/pull/1088)
- Use shared git helpers for code-mappings repo inference by @BYK in [#1087](https://github.com/getsentry/cli/pull/1087)
- Resolve silent error swallowing and unsafe type coercion by @BYK in [#1082](https://github.com/getsentry/cli/pull/1082)

### Documentation 📚

- Reset .lore.md with latest state by @BYK in [9d3d21e9](https://github.com/getsentry/cli/commit/9d3d21e95ef78e40c1fbb823e09b218314bdb5a4)
- Enable Starlight agent markdown by @dcramer in [#1093](https://github.com/getsentry/cli/pull/1093)

### Internal Changes 🔧

- Regenerate docs by @github-actions[bot] in [04b84fb8](https://github.com/getsentry/cli/commit/04b84fb8fbf61becbbd54e8f164f61c092ae5ee8)

## 0.36.0

### New Features ✨

#### Local

- Add --verify, --timeout, auto-detect dev script, post-init verification by @MathurAditya724 in [#998](https://github.com/getsentry/cli/pull/998)
- Inject all framework spotlight prefixes; document DSN-less capture and -f ai filter by @sergical in [#1034](https://github.com/getsentry/cli/pull/1034)

#### Other

- (alert) Add alert CRUD commands by @betegon in [#579](https://github.com/getsentry/cli/pull/579)
- (auth) Add --scope/-s and --read-only flags to login and refresh by @RaeesBhatti in [#1032](https://github.com/getsentry/cli/pull/1032)
- (monitor) Add cron monitor check-ins (monitor run / list) by @BYK in [#1069](https://github.com/getsentry/cli/pull/1069)
- (proguard) Add 'proguard upload' command (chunk-upload of R8/ProGuard mappings) by @BYK in [#1074](https://github.com/getsentry/cli/pull/1074)
- (sourcemap) Handle inline base64 sourcemaps in inject/upload by @BYK in [#1065](https://github.com/getsentry/cli/pull/1065)
- Add release archive/restore, sourcemap resolve, proguard uuid by @BYK in [#1058](https://github.com/getsentry/cli/pull/1058)
- Add send-event and send-envelope commands with DSN auth by @BYK in [#921](https://github.com/getsentry/cli/pull/921)

### Bug Fixes 🐛

#### Init

- Skip artifact dirs in project listing by @betegon in [#1081](https://github.com/getsentry/cli/pull/1081)
- Mirror onboarding project creation by @betegon in [#1077](https://github.com/getsentry/cli/pull/1077)
- Harden install command execution by @betegon in [#1045](https://github.com/getsentry/cli/pull/1045)
- Handle setup service auth failures by @betegon in [#1076](https://github.com/getsentry/cli/pull/1076)
- Stop reporting cancelled wizard prompts by @betegon in [#1075](https://github.com/getsentry/cli/pull/1075)
- Avoid stale resume replays by @betegon in [#1064](https://github.com/getsentry/cli/pull/1064)
- Validate apply-patchset paths generically by @betegon in [#1042](https://github.com/getsentry/cli/pull/1042)

#### Issue

- Validate org/project prefix in parseWithHash slash path by @BYK in [#1049](https://github.com/getsentry/cli/pull/1049)
- Handle GitHub-style #SHORTID in issue identifiers by @BYK in [#1048](https://github.com/getsentry/cli/pull/1048)

#### Other

- (cache) Atomic writes to prevent torn-read deletion of valid cache entries by @BYK in [#1056](https://github.com/getsentry/cli/pull/1056)
- (deps) Bump @sentry/api to 0.180.0 and fix downstream type errors by @betegon in [#1066](https://github.com/getsentry/cli/pull/1066)
- (local) Re-emit SIGINT/SIGTERM after cleanup in verify mode by @MathurAditya724 in [#1073](https://github.com/getsentry/cli/pull/1073)
- (stricli) Stop advertising -H as the --help-all alias by @BYK in [#1057](https://github.com/getsentry/cli/pull/1057)
- (upgrade) Resolve symlinks before self-copy guard in installBinary by @sergical in [#1046](https://github.com/getsentry/cli/pull/1046)
- Break circular import causing KNOWN_CURL_DIRS TDZ crash by @BYK in [#1072](https://github.com/getsentry/cli/pull/1072)
- Address unresolved review comments from #1058 by @BYK in [#1067](https://github.com/getsentry/cli/pull/1067)
- Address self-review findings from #1058 by @BYK in [#1063](https://github.com/getsentry/cli/pull/1063)
- Consolidate Cursor BugBot PRs (#908, #947, #973, #1023, #1044) by @BYK in [#1051](https://github.com/getsentry/cli/pull/1051)
- Preserve TTY in dev mode by inlining tsx invocation by @BYK in [#1026](https://github.com/getsentry/cli/pull/1026)

### Documentation 📚

- (proguard) Note SHA-1 is required for v5 UUID, not security by @BYK in [#1059](https://github.com/getsentry/cli/pull/1059)
- Unify BugBot audit fixes and stop AGENTS.md tree drift by @BYK in [#1050](https://github.com/getsentry/cli/pull/1050)

### Internal Changes 🔧

- (auto-paginate) Fix over-strict cursor contract at exact page boundary by @BYK in [#1060](https://github.com/getsentry/cli/pull/1060)
- (docs) Bump @sentry/starlight-theme to 0.7.0 by @sentry-junior in [#1016](https://github.com/getsentry/cli/pull/1016)
- Remove scratch migration doc, stale lore, and harden patch check by @BYK in [#1062](https://github.com/getsentry/cli/pull/1062)
- Regenerate docs by @github-actions[bot] in [297934ee](https://github.com/getsentry/cli/commit/297934ee592daf409d5a84e5b71846df3c024f4e)

## 0.35.0

### New Features ✨

#### Local

- Render OTel semantic attributes in transaction output by @BYK in [#1015](https://github.com/getsentry/cli/pull/1015)
- Add local dev server for capturing SDK events by @MathurAditya724 in [#888](https://github.com/getsentry/cli/pull/888)

#### Other

- (cli) Add `sentry cli import` for .sentryclirc migration by @BYK in [#987](https://github.com/getsentry/cli/pull/987)
- (init) Show AI-generated feature blurbs in setup summary by @betegon in [#982](https://github.com/getsentry/cli/pull/982)
- (project) Fall back to org-scoped endpoint for member project creation by @betegon in [#1030](https://github.com/getsentry/cli/pull/1030)
- Build macOS binaries natively for V8 code cache by @BYK in [#1014](https://github.com/getsentry/cli/pull/1014)

### Bug Fixes 🐛

#### Ci

- Replace deprecated macos-13 runner with ubuntu-latest for darwin-x64 by @BYK in [#1039](https://github.com/getsentry/cli/pull/1039)
- Use correct Apple signing secret names by @BYK in [#1006](https://github.com/getsentry/cli/pull/1006)

#### Dashboard

- Escape author field in revision table by @MathurAditya724 in [#1001](https://github.com/getsentry/cli/pull/1001)
- Align revision schema with actual API response by @sentry-junior in [#1000](https://github.com/getsentry/cli/pull/1000)

#### Init

- Fall back to no-platform on 400 invalid platform from registry by @betegon in [#1036](https://github.com/getsentry/cli/pull/1036)
- Recover run-level stale resume errors by @betegon in [#1025](https://github.com/getsentry/cli/pull/1025)
- Tag wizard.outcome on all early-exit paths by @betegon in [#1005](https://github.com/getsentry/cli/pull/1005)
- Match formatError priority order for WizardError message by @betegon in [#981](https://github.com/getsentry/cli/pull/981)
- Surface wizard exit code and command stderr in Sentry events (CLI-1JA) by @betegon in [#980](https://github.com/getsentry/cli/pull/980)
- Replace confusing classifyArgs errors with specific ValidationError messages by @betegon in [#979](https://github.com/getsentry/cli/pull/979)
- Add --app flag and actionable errors for non-interactive monorepo runs by @betegon in [#977](https://github.com/getsentry/cli/pull/977)
- Improve multi-org error message for agentic use by @betegon in [#974](https://github.com/getsentry/cli/pull/974)
- Enrich 401 Unauthorized errors with actionable guidance by @betegon in [#971](https://github.com/getsentry/cli/pull/971)

#### Issue

- Add JSON fields schema to issue view command by @BYK in [#1029](https://github.com/getsentry/cli/pull/1029)
- Conditionally collapse lifetime to preserve count/userCount/firstSeen/lastSeen by @BYK in [#985](https://github.com/getsentry/cli/pull/985)

#### Other

- (auth) Surface .sentryclirc source in self-hosted login errors by @betegon in [#976](https://github.com/getsentry/cli/pull/976)
- (build) Run hole-punch before signing to preserve code signature by @BYK in [#1037](https://github.com/getsentry/cli/pull/1037)
- (explore) Use tracemetrics dataset instead of metricsEnhanced by @MathurAditya724 in [#995](https://github.com/getsentry/cli/pull/995)
- (sdk) Apply Stricli flag defaults in SDK invoke path by @BYK in [#1027](https://github.com/getsentry/cli/pull/1027)
- Improve Sentry issue grouping to eliminate duplicate issues by @BYK in [#1028](https://github.com/getsentry/cli/pull/1028)
- Use file-local createRequire for relative lazy requires in src/ by @betegon in [#1008](https://github.com/getsentry/cli/pull/1008)
- Address low-priority review items from Bun→Node migration by @BYK in [#991](https://github.com/getsentry/cli/pull/991)
- Address review comments from Bun→Node migration PRs by @BYK in [#989](https://github.com/getsentry/cli/pull/989)

### Documentation 📚

- Fix stale Bun references and add systemic doc drift checks by @BYK in [#1024](https://github.com/getsentry/cli/pull/1024)
- Add esbuild bundling rules for require() in AGENTS.md by @BYK in [#1011](https://github.com/getsentry/cli/pull/1011)
- Migrate to @sentry/starlight-theme by @sentry-junior in [#996](https://github.com/getsentry/cli/pull/996)

### Internal Changes 🔧

- (init) Regression test for only-Tracing blurb bug by @betegon in [#983](https://github.com/getsentry/cli/pull/983)
- Update fossilize to 0.8.1 (fix cross-compile strip crash) by @BYK in [#1038](https://github.com/getsentry/cli/pull/1038)
- Update fossilize to 0.7.0 (built-in strip) by @BYK in [#1021](https://github.com/getsentry/cli/pull/1021)
- Strip debug symbols from Node binaries (-17 MiB) by @BYK in [#1019](https://github.com/getsentry/cli/pull/1019)
- Use Node 24 LTS for binary builds + explicit tree shaking by @BYK in [#1018](https://github.com/getsentry/cli/pull/1018)
- Defer heavy imports for ~6x faster shell completions by @BYK in [#1017](https://github.com/getsentry/cli/pull/1017)
- Add deeper smoke tests for binary and npm bundle by @BYK in [#1013](https://github.com/getsentry/cli/pull/1013)
- Update fossilize to 0.6.0 (V8 code cache support) by @BYK in [#1012](https://github.com/getsentry/cli/pull/1012)
- Replace Bun.build with fossilize for Node SEA binaries by @BYK in [#1003](https://github.com/getsentry/cli/pull/1003)
- Remove Bun artifacts and convert remaining Bun APIs by @BYK in [#1002](https://github.com/getsentry/cli/pull/1002)
- Replace bun run with tsx/pnpm across scripts and CI by @BYK in [#999](https://github.com/getsentry/cli/pull/999)
- Migrate test runner from bun:test to vitest by @BYK in [#997](https://github.com/getsentry/cli/pull/997)
- Replace remaining Bun APIs (zstd, mmap, CryptoHasher, file writer) by @BYK in [#986](https://github.com/getsentry/cli/pull/986)
- Replace Bun APIs with Node.js equivalents by @BYK in [#984](https://github.com/getsentry/cli/pull/984)
- Add SQLite adapter to decouple from bun:sqlite by @BYK in [#970](https://github.com/getsentry/cli/pull/970)
- Switch package manager from bun to pnpm by @BYK in [#967](https://github.com/getsentry/cli/pull/967)
- Regenerate docs by @github-actions[bot] in [419373cf](https://github.com/getsentry/cli/commit/419373cf0f8bbe1d3eaac7ee3306d6d0ff639bcf)

## 0.34.0

### New Features ✨

#### Init

- Tag wizard.outcome:context_error for non-interactive failures by @betegon in [#959](https://github.com/getsentry/cli/pull/959)
- Tag wizard.outcome on cli.command span by @betegon in [#948](https://github.com/getsentry/cli/pull/948)

#### Other

- (docs) Add Plausible analytics by @sergical in [#964](https://github.com/getsentry/cli/pull/964)
- (explore) Add --metric flag for auto-resolving tracemetrics format by @MathurAditya724 in [#927](https://github.com/getsentry/cli/pull/927)
- (seer) Send referrer 'api.cli' on autofix API calls by @sentry-junior in [#965](https://github.com/getsentry/cli/pull/965)
- Migrate autofix to agent-based (explorer) endpoint by @MathurAditya724 in [#962](https://github.com/getsentry/cli/pull/962)
- Show upgrade nudge when command fails and newer version exists by @MathurAditya724 in [#957](https://github.com/getsentry/cli/pull/957)

### Bug Fixes 🐛

#### Init

- Recover gracefully when org listing returns 403 by @betegon in [#963](https://github.com/getsentry/cli/pull/963)
- Recover from stale-step resume when workflow already advanced by @betegon in [#949](https://github.com/getsentry/cli/pull/949)
- Recover from member project-creation restriction by @betegon in [#960](https://github.com/getsentry/cli/pull/960)
- Thread existing project platform as detect-platform hint by @betegon in [#945](https://github.com/getsentry/cli/pull/945)
- Correct step display order in progress checklist by @betegon in [#944](https://github.com/getsentry/cli/pull/944)

#### Plan

- Surface context when Seer produces no solution by @MathurAditya724 in [#953](https://github.com/getsentry/cli/pull/953)
- Only show progress from current step by @MathurAditya724 in [#954](https://github.com/getsentry/cli/pull/954)

#### Other

- (telemetry) Use startSpan instead of startSpanManual for root span by @MathurAditya724 in [#955](https://github.com/getsentry/cli/pull/955)
- (tls) Apply custom CA certificates to all fetch call sites (CLI-1KW) by @BYK in [#966](https://github.com/getsentry/cli/pull/966)

### Internal Changes 🔧

- Regenerate docs by @github-actions[bot] in [e9f3a7aa](https://github.com/getsentry/cli/commit/e9f3a7aa1ea0ee270eeda044c45360688b70afd7)

## 0.33.0

### New Features ✨

- (dashboard) Add revision history and restore commands by @MathurAditya724 in [#936](https://github.com/getsentry/cli/pull/936)

### Bug Fixes 🐛

#### Init

- Simplify LoggingUI output for non-TTY consumers by @MathurAditya724 in [#941](https://github.com/getsentry/cli/pull/941)
- Enable interactive Ink UI for npx/Node via ESM sidecar by @MathurAditya724 in [#938](https://github.com/getsentry/cli/pull/938)

### Internal Changes 🔧

- Remove dead isBunRuntime() export by @MathurAditya724 in [#943](https://github.com/getsentry/cli/pull/943)
- Regenerate docs by @github-actions[bot] in [a4da8bd1](https://github.com/getsentry/cli/commit/a4da8bd1daa609aa520088c9fcaaa9036e285657)

## 0.32.0

### New Features ✨

#### Replay

- Paginate replay segment downloads by @dcramer in [#910](https://github.com/getsentry/cli/pull/910)
- Add first-class replay querying and inspection by @dcramer in [#904](https://github.com/getsentry/cli/pull/904)

#### Other

- (event) Support multi-event view with newline-separated IDs (CLI-1HT) by @BYK in [#903](https://github.com/getsentry/cli/pull/903)
- (init) Replace OpenTUI with Ink for the wizard UI by @MathurAditya724 in [#885](https://github.com/getsentry/cli/pull/885)
- (log) Show custom attributes in log view by @betegon in [#914](https://github.com/getsentry/cli/pull/914)
- Update @sentry/api to 0.133.0 and adopt pagination improvements by @MathurAditya724 in [#915](https://github.com/getsentry/cli/pull/915)
- Show org identity for sntrys_ tokens in whoami (CLI-1KG) by @BYK in [#905](https://github.com/getsentry/cli/pull/905)

### Bug Fixes 🐛

#### Init

- Restore ?bridge=1 cache-bust for dev mode by @MathurAditya724 in [#934](https://github.com/getsentry/cli/pull/934)
- Tighten feedback banner copy by @betegon in [#933](https://github.com/getsentry/cli/pull/933)
- Extend workflow API timeout by @betegon in [#932](https://github.com/getsentry/cli/pull/932)
- Pre-bundle Ink sidecar so it loads from $bunfs by @MathurAditya724 in [#929](https://github.com/getsentry/cli/pull/929)
- Suppress ASCII banner for agent-driven invocations by @MathurAditya724 in [#894](https://github.com/getsentry/cli/pull/894)

#### Other

- (archive) Accept 'forever' as a valid --until value by @BYK in [#918](https://github.com/getsentry/cli/pull/918)
- (auth) Bake public OAuth client ID as fallback in getClientId() by @BYK in [#916](https://github.com/getsentry/cli/pull/916)
- (dsn) Detect framework-prefixed DSN env vars in .env files and process.env by @cursor in [#852](https://github.com/getsentry/cli/pull/852)
- (feedback) Prompt interactively when message is missing in TTY by @MathurAditya724 in [#923](https://github.com/getsentry/cli/pull/923)
- (install) Pass through no-agent-skills flag by @elucid in [#919](https://github.com/getsentry/cli/pull/919)
- (issue) Accept 1 positional + --into as valid merge (CLI-1AE) by @BYK in [#920](https://github.com/getsentry/cli/pull/920)

### Internal Changes 🔧

- Update @sentry/api to ^0.141.0 by @MathurAditya724 in [#924](https://github.com/getsentry/cli/pull/924)
- Add warden.toml to enable Warden analysis on PRs by @MathurAditya724 in [#926](https://github.com/getsentry/cli/pull/926)
- Add stderr.write lint rule and document repo standards gaps by @BYK in [#906](https://github.com/getsentry/cli/pull/906)
- Regenerate docs by @github-actions[bot] in [c450b3e3](https://github.com/getsentry/cli/commit/c450b3e30481f50b08ba32fc76395b831ed7dac9)

## 0.31.0

### New Features ✨

#### Issue

- Replace individual archive flags with unified --until by @BYK in [#898](https://github.com/getsentry/cli/pull/898)
- Add archive command for ignoring/archiving issues by @BYK in [#891](https://github.com/getsentry/cli/pull/891)

#### Other

- (sourcemap) Add parity flags and sourceMappingURL following by @BYK in [#890](https://github.com/getsentry/cli/pull/890)
- (telemetry) Normalize agent tag into structured agent/version/role fields by @BYK in [#896](https://github.com/getsentry/cli/pull/896)

### Bug Fixes 🐛

#### Api

- Centralize 403 Forbidden enrichment with actionable hints (CLI-1JG) by @BYK in [#892](https://github.com/getsentry/cli/pull/892)
- Cap per_page at 100 and fill open-ended date ranges by @BYK in [#884](https://github.com/getsentry/cli/pull/884)

#### Dashboard

- Add URL auto-recovery and 404 suggestions (CLI-1K0) by @BYK in [#895](https://github.com/getsentry/cli/pull/895)
- Enrich 400 errors on create to surface plan-limit messages (CLI-1J8) by @BYK in [#893](https://github.com/getsentry/cli/pull/893)

#### Other

- (db) Handle null row in getInstanceId re-fetch (CLI-1J0) by @BYK in [#900](https://github.com/getsentry/cli/pull/900)
- (init) Preserve scope/path separators in project slugs by @MathurAditya724 in [#886](https://github.com/getsentry/cli/pull/886)
- (telemetry) Strip small IDs and org/project paths in ResolutionError grouping by @BYK in [#902](https://github.com/getsentry/cli/pull/902)
- (test) Prevent detect-agent property test flake by @BYK in [#899](https://github.com/getsentry/cli/pull/899)
- (time-range) Use UTC date methods for 90-day backfill calculation by @BYK in [#897](https://github.com/getsentry/cli/pull/897)
- (tls) Support custom CA certificates for corporate proxies (CLI-1K6) by @BYK in [#901](https://github.com/getsentry/cli/pull/901)

### Internal Changes 🔧

- Regenerate docs by @github-actions[bot] in [43045b86](https://github.com/getsentry/cli/commit/43045b86dd5f1c48d20e463781fef348eed38ad1)
- Regenerate docs by @github-actions[bot] in [19646a19](https://github.com/getsentry/cli/commit/19646a19271720da42184eaba059f235c67c8a8c)

## 0.30.0

### Security 🔒

- Scope tokens to hosts to prevent credential exfiltration by @BYK in [#844](https://github.com/getsentry/cli/pull/844)

### New Features ✨

- (docs) Auto-generate driftable doc sections (supersedes #851) by @BYK in [#873](https://github.com/getsentry/cli/pull/873)
- (explore) Auto-paginate queryEvents to support --limit > 100 by @BYK in [#874](https://github.com/getsentry/cli/pull/874)
- (help) Add common flags section and cache-age hints (#785) by @BYK in [#859](https://github.com/getsentry/cli/pull/859)
- (telemetry) Compress outgoing Sentry envelopes with zstd by @BYK in [#843](https://github.com/getsentry/cli/pull/843)
- Standardize exit codes across all CLI commands by @BYK in [#882](https://github.com/getsentry/cli/pull/882)
- Add `sentry explore` command for aggregate event queries by @BYK in [#857](https://github.com/getsentry/cli/pull/857)
- Add hidden --org/--project global flags for LLM compatibility by @BYK in [#856](https://github.com/getsentry/cli/pull/856)

### Bug Fixes 🐛

#### Api

- Throw ValidationError for user-input failures in api command (CLI-1GC) by @BYK in [#855](https://github.com/getsentry/cli/pull/855)
- Guard listOrganizations against non-array SDK responses (CLI-1CQ) by @BYK in [#854](https://github.com/getsentry/cli/pull/854)

#### Other

- (arg-parsing) Handle colon-separated issue identifiers (CLI-PH) by @BYK in [#868](https://github.com/getsentry/cli/pull/868)
- (auth) Short-circuit whoami for org auth tokens (CLI-1AZ) by @BYK in [#841](https://github.com/getsentry/cli/pull/841)
- (completions) Handle permission errors gracefully in installCompletions (CLI-1A5) by @BYK in [#867](https://github.com/getsentry/cli/pull/867)
- (init) Suppress raw ANSI escape sequences when output is piped by @BYK in [#879](https://github.com/getsentry/cli/pull/879)
- (log) Add ID column, --fields in human mode, and swapped-arg recovery by @BYK in [#871](https://github.com/getsentry/cli/pull/871)
- (search-query) Make normalizeQuery quote-aware to prevent corrupting quoted values by @BYK in [#881](https://github.com/getsentry/cli/pull/881)
- (sourcemap) Error on zero pairs + restore docs sourcemap emission by @BYK in [#846](https://github.com/getsentry/cli/pull/846)
- (span-list) Query all projects in trace mode for cross-project traces by @BYK in [#878](https://github.com/getsentry/cli/pull/878)
- (telemetry) Skip os.cpus() in NodeContext to prevent crash on restricted systems (CLI-1ED) by @BYK in [#876](https://github.com/getsentry/cli/pull/876)
- (test) Isolate repositories test to prevent response cache bleed by @BYK in [#864](https://github.com/getsentry/cli/pull/864)
- Auto-repair malformed search queries and fix telemetry object serialization (CLI-FA) by @BYK in [#872](https://github.com/getsentry/cli/pull/872)
- Use human-readable byte sizes in upgrade verbose output by @BYK in [#866](https://github.com/getsentry/cli/pull/866)
- Replace dead-end @latest selector error hint with actionable alternative (CLI-1ET) by @BYK in [#865](https://github.com/getsentry/cli/pull/865)

### Internal Changes 🔧

- (api) Migrate dashboards.ts CRUD to SDK functions by @MathurAditya724 in [#863](https://github.com/getsentry/cli/pull/863)
- (auth) Memoize hasStoredAuthCredentials to avoid per-request SQL read by @BYK in [#869](https://github.com/getsentry/cli/pull/869)
- (search-query) Generic normalizeQuery pipeline for pre-parse query repair (CLI-FA) by @BYK in [#880](https://github.com/getsentry/cli/pull/880)
- (sourcemap-upload) Skip ZIP-level DEFLATE when wire codec compresses (62% CPU, 5.9% wire) by @BYK in [#849](https://github.com/getsentry/cli/pull/849)
- Cache resolved project info after create and init by @BYK in [#877](https://github.com/getsentry/cli/pull/877)
- Generalize resolveOrgProjectTarget to support org-all mode by @BYK in [#875](https://github.com/getsentry/cli/pull/875)
- Collapse test/isolated/ into test/lib and test/commands by @BYK in [#840](https://github.com/getsentry/cli/pull/840)
- Adopt bun test --isolate --parallel for ~2.9x CI speedup by @BYK in [#839](https://github.com/getsentry/cli/pull/839)
- Regenerate docs by @github-actions[bot] in [c0693387](https://github.com/getsentry/cli/commit/c069338731d79c8780dbf6f1af27c0a012469c94)

## 0.29.1

### Bug Fixes 🐛

- (polyfill) Add missing Bun.file().stat() shim for npm distribution by @BYK in [#838](https://github.com/getsentry/cli/pull/838)

### Internal Changes 🔧

- (deps) Bump Bun from 1.3.11 to 1.3.13 by @BYK in [#837](https://github.com/getsentry/cli/pull/837)
- Regenerate docs by @github-actions[bot] in [ff574c98](https://github.com/getsentry/cli/commit/ff574c983076aab38f1e657d9623bdee0c85ec65)

## 0.29.0

### Security 🔒

- (deps) Upgrade docs to Astro 6 / Starlight 0.38 by @BYK in [#816](https://github.com/getsentry/cli/pull/816)

### New Features ✨

- (auth) Hint when env token is shadowed by stored OAuth (#785) by @BYK in [#790](https://github.com/getsentry/cli/pull/790)
- (cache) Scope response cache per active identity (#785) by @BYK in [#788](https://github.com/getsentry/cli/pull/788)
- (help) Add Environment Variables section to branded help (#785) by @BYK in [#786](https://github.com/getsentry/cli/pull/786)
- (issue) Add resolve, unresolve (reopen), and merge commands by @BYK in [#778](https://github.com/getsentry/cli/pull/778)
- (scan) Pure-TS ripgrep-compatible scanner + DSN migration + perf overhaul by @BYK in [#791](https://github.com/getsentry/cli/pull/791)
- (sourcemap-upload) Add zstd compression support by @BYK in [#823](https://github.com/getsentry/cli/pull/823)

### Bug Fixes 🐛

#### Dashboard

- Auto-default --limit for grouped widgets (CLI-WW) by @BYK in [#799](https://github.com/getsentry/cli/pull/799)
- Accept dataset aliases (errors, transactions, metrics) (CLI-JG) by @BYK in [#800](https://github.com/getsentry/cli/pull/800)

#### Init

- Restore /dev/tty workaround on macOS only by @BYK in [#836](https://github.com/getsentry/cli/pull/836)
- Add force-exit safety net for Bun fresh+readline hang by @BYK in [#833](https://github.com/getsentry/cli/pull/833)
- Release stdin handle to unblock event loop on wizard exit by @BYK in [#831](https://github.com/getsentry/cli/pull/831)
- Cancel in-flight Mastra requests on teardown by @BYK in [#825](https://github.com/getsentry/cli/pull/825)
- Harden /dev/tty teardown and adopt Symbol.dispose by @BYK in [#824](https://github.com/getsentry/cli/pull/824)
- Release /dev/tty handle on all exit paths by @betegon in [#802](https://github.com/getsentry/cli/pull/802)
- Send dirListing/fileCache/existingSentry via initialState by @betegon in [#796](https://github.com/getsentry/cli/pull/796)
- Force process exit after wizard completes by @betegon in [#782](https://github.com/getsentry/cli/pull/782)

#### Other

- (api) Clone request body per retry + classify timeouts (CLI-1D6) by @BYK in [#829](https://github.com/getsentry/cli/pull/829)
- (arg-parsing) Throw ValidationError (not raw Error) for format errors by @BYK in [#793](https://github.com/getsentry/cli/pull/793)
- (dsn) Skip non-regular env files during detection by @elucid in [#806](https://github.com/getsentry/cli/pull/806)
- (error-reporting) Fall back to message prefix for ValidationError without field by @BYK in [#776](https://github.com/getsentry/cli/pull/776)
- (errors) Surface real API errors and granular scopes in 403s (#785) by @BYK in [#789](https://github.com/getsentry/cli/pull/789)
- (hex-id) Auto-recover malformed hex IDs in view commands (CLI-16G) by @BYK in [#777](https://github.com/getsentry/cli/pull/777)
- (upgrade) Verify downloaded binary exists before spawn (CLI-1D3) by @BYK in [#827](https://github.com/getsentry/cli/pull/827)
- (ux) Rate-limit update banner and silence /api/0/ auto-fix (#785) by @BYK in [#787](https://github.com/getsentry/cli/pull/787)

### Documentation 📚

- Fix auth token precedence, update stale architecture tree, and documentation audit report by @cursor in [#783](https://github.com/getsentry/cli/pull/783)

### Internal Changes 🔧

#### Deps

- Bump @sentry/node-core to 10.50.0 by @BYK in [#834](https://github.com/getsentry/cli/pull/834)
- Drop Node 20 support, pin CI Node 24 for docs build by @BYK in [#817](https://github.com/getsentry/cli/pull/817)
- Upgrade @sentry/api 0.94.0 -> 0.113.0 + type cleanup by @BYK in [#803](https://github.com/getsentry/cli/pull/803)

#### Init

- Remove /dev/tty forwarding workaround and force-exit safety net by @BYK in [#835](https://github.com/getsentry/cli/pull/835)
- Tighten list-dir hot loop + emit POSIX paths by @BYK in [#815](https://github.com/getsentry/cli/pull/815)
- Migrate grep/glob tools to src/lib/scan/ by @BYK in [#797](https://github.com/getsentry/cli/pull/797)
- Trim deprecated --features help entries by @MathurAditya724 in [#781](https://github.com/getsentry/cli/pull/781)

#### Scan

- Transport grep worker line pool as bytes by @BYK in [#826](https://github.com/getsentry/cli/pull/826)
- Fast-path known-binary extensions in classifyByExtension by @BYK in [#822](https://github.com/getsentry/cli/pull/822)
- Dual-path walker — parallel bulk, serial early-exit by @BYK in [#821](https://github.com/getsentry/cli/pull/821)
- Parallel grep via worker pool with binary-transferable matches by @BYK in [#807](https://github.com/getsentry/cli/pull/807)
- Rewrite walker hot path with sync I/O + manual string ops by @BYK in [#805](https://github.com/getsentry/cli/pull/805)
- Literal prefilter + lazy line counting in readAndGrep by @BYK in [#804](https://github.com/getsentry/cli/pull/804)

#### Other

- (api) Pass ?collapse=organization on project detail fetches by @BYK in [#818](https://github.com/getsentry/cli/pull/818)
- (auth) Memoize getAuthToken and refreshToken row read (CLI-13V) by @BYK in [#828](https://github.com/getsentry/cli/pull/828)
- (cache) Centralize mutation invalidation at the HTTP layer (#792) by @BYK in [#801](https://github.com/getsentry/cli/pull/801)
- (fs) Add safeReadFile helper for FIFO-safe config reads by @BYK in [#819](https://github.com/getsentry/cli/pull/819)
- (issue) Skip redundant API lookups via project+issue-org caches by @BYK in [#794](https://github.com/getsentry/cli/pull/794)
- (scan,dsn) Trim session cruft from comment-heavy files by @BYK in [#810](https://github.com/getsentry/cli/pull/810)
- (sentry-client) Scope fetch mocks to a per-test URL marker by @BYK in [#832](https://github.com/getsentry/cli/pull/832)
- (sourcemap) Migrate discoverFilePairs to walkFiles by @BYK in [#811](https://github.com/getsentry/cli/pull/811)
- Skip docs preview deploy on fork PRs by @BYK in [#814](https://github.com/getsentry/cli/pull/814)
- Unblock fork PRs (SENTRY_CLIENT_ID fallback + fork-safe checkout) by @BYK in [#813](https://github.com/getsentry/cli/pull/813)
- Disable Bun autoload of .env and bunfig.toml in compiled CLI by @BYK in [#808](https://github.com/getsentry/cli/pull/808)
- Regenerate docs by @github-actions[bot] in [58a84035](https://github.com/getsentry/cli/commit/58a8403504e1cf30e6bd8e302f5e042f1a83393e)

## 0.28.1

### Bug Fixes 🐛

#### Init

- Use isatty(0) for TTY detection and add diagnostic probe by @BYK in [#767](https://github.com/getsentry/cli/pull/767)
- Reuse detected existing project data by @betegon in [#766](https://github.com/getsentry/cli/pull/766)
- Ensure project reuse and spinner states by @MathurAditya724 in [#763](https://github.com/getsentry/cli/pull/763)

#### Other

- (arg-parsing) Accept underscores in Sentry slugs (#770) by @BYK in [#771](https://github.com/getsentry/cli/pull/771)
- (ci) Scope build-binary and build-docs to production environment by @BYK in [#773](https://github.com/getsentry/cli/pull/773)
- (dsn) Limit concurrent stat() calls in project root detection (CLI-19A) by @BYK in [#768](https://github.com/getsentry/cli/pull/768)
- (project-create) Preserve ApiError type so 4xx errors are silenced by @BYK in [#775](https://github.com/getsentry/cli/pull/775)
- (resolve-target) Reference original input in fuzzy-recovery warnings (#772) by @BYK in [#774](https://github.com/getsentry/cli/pull/774)
- (telemetry) Reduce Sentry issue fragmentation with stable fingerprinting by @BYK in [#769](https://github.com/getsentry/cli/pull/769)

### Internal Changes 🔧

- Regenerate docs by @github-actions[bot] in [e02799c1](https://github.com/getsentry/cli/commit/e02799c1cb4a4c35ec981e1973a9b0dee78f2ae7)

## 0.28.0

### New Features ✨

- (build) Add musl binaries for Alpine Linux support by @BYK in [#762](https://github.com/getsentry/cli/pull/762)
- (custom-headers) Add SENTRY_CUSTOM_HEADERS for self-hosted proxy auth by @BYK in [#761](https://github.com/getsentry/cli/pull/761)
- (init) Pre-supply existingSentry to eliminate roundtrip by @betegon in [#755](https://github.com/getsentry/cli/pull/755)

### Bug Fixes 🐛

- (arg-parsing) Normalize spaces in slugs and trim whitespace in issue IDs (CLI-14M, CLI-16M) by @BYK in [#757](https://github.com/getsentry/cli/pull/757)
- (ci) Install libstdc++/libgcc for Alpine smoke test and add musl to PR matrix by @BYK in [#765](https://github.com/getsentry/cli/pull/765)
- (search) Rewrite OR queries to in-list syntax across all --query commands (CLI-16J) by @BYK in [#758](https://github.com/getsentry/cli/pull/758)
- (upgrade) Retry spawn on EBUSY for Windows Defender file locking (CLI-16E) by @BYK in [#756](https://github.com/getsentry/cli/pull/756)

### Internal Changes 🔧

- (init) Split tools and preflight by @betegon in [#764](https://github.com/getsentry/cli/pull/764)
- (time-range) Parse --period at flag level via parsePeriod by @BYK in [#760](https://github.com/getsentry/cli/pull/760)
- Regenerate docs by @github-actions[bot] in [34bf056d](https://github.com/getsentry/cli/commit/34bf056d0bca3cc90f0287dbda44bc1c140d64b2)

## 0.27.0

### New Features ✨

- (cli) Add `sentry cli defaults` command for persistent settings by @BYK in [#721](https://github.com/getsentry/cli/pull/721)
- (docs) Auto-generate driftable documentation sections by @BYK in [#739](https://github.com/getsentry/cli/pull/739)
- (issue-list) Add search syntax docs, case-insensitive AND/OR, and JSON syntax reference by @BYK in [#738](https://github.com/getsentry/cli/pull/738)
- (setup) Install agent skills for detected roots by @betegon in [#747](https://github.com/getsentry/cli/pull/747)
- (trace) Consistent project filtering across trace commands (#737) by @BYK in [#743](https://github.com/getsentry/cli/pull/743)
- (trace-view) Expose span attributes in trace and span views by @BYK in [#742](https://github.com/getsentry/cli/pull/742)

### Bug Fixes 🐛

#### Event View

- Validate event ID format before API call (CLI-156) by @BYK in [#751](https://github.com/getsentry/cli/pull/751)
- Add cross-org fallback when event not found by @BYK in [#744](https://github.com/getsentry/cli/pull/744)

#### Init

- Treat no-op edits as passthrough instead of throwing by @betegon in [#731](https://github.com/getsentry/cli/pull/731)
- Remove JSON minification that breaks edit-based codemods by @betegon in [#719](https://github.com/getsentry/cli/pull/719)

#### Issue List

- Auto-recover when user passes issue short ID instead of project slug by @BYK in [#750](https://github.com/getsentry/cli/pull/750)
- Auto-correct AND and reject OR in --query to prevent 400 by @BYK in [#727](https://github.com/getsentry/cli/pull/727)

#### Resolve

- Address review comments and add tests for fuzzy project recovery by @BYK in [#732](https://github.com/getsentry/cli/pull/732)
- Fuzzy auto-recovery for project slug resolution by @BYK in [#728](https://github.com/getsentry/cli/pull/728)

#### Upgrade

- Contextual error messages for offline cache miss (CLI-13Z) by @BYK in [#752](https://github.com/getsentry/cli/pull/752)
- Detect npm install method from node_modules path by @BYK in [#723](https://github.com/getsentry/cli/pull/723)
- Add shell option on Windows for .cmd package managers by @BYK in [#722](https://github.com/getsentry/cli/pull/722)

#### Other

- (ci) Add retry logic to ORAS/bsdiff downloads and upgrade ORAS by @BYK in [#741](https://github.com/getsentry/cli/pull/741)
- (dashboard) Remove overly restrictive dataset-display cross-validation by @BYK in [#720](https://github.com/getsentry/cli/pull/720)
- (delta-upgrade) Filter non-versioned nightly tags from GHCR patch generation by @BYK in [#753](https://github.com/getsentry/cli/pull/753)
- (errors) Improve ContextError wording for auto-detect failures by @BYK in [#726](https://github.com/getsentry/cli/pull/726)
- (issue) Support share issue URLs by @BYK in [#718](https://github.com/getsentry/cli/pull/718)
- (release-delete) Enrich error for releases with health data (CLI-14K) by @BYK in [#749](https://github.com/getsentry/cli/pull/749)
- (telemetry) Rename isClientApiError to isUserApiError and exclude 400 by @BYK in [#729](https://github.com/getsentry/cli/pull/729)
- Bug fixes from Sentry error monitoring (CLI-FR, CLI-RN) + auth default by @BYK in [#740](https://github.com/getsentry/cli/pull/740)

### Internal Changes 🔧

- Regenerate skill files by @github-actions[bot] in [ca16b2ff](https://github.com/getsentry/cli/commit/ca16b2ff3501fa65fc57f208e29e01d38b474eb8)

## 0.26.1

### Bug Fixes 🐛

- (build) Normalize Windows backslash paths for sourcemap resolution by @BYK in [#714](https://github.com/getsentry/cli/pull/714)
- (dashboard) Guard sort param by dataset in widget table queries by @BYK in [#715](https://github.com/getsentry/cli/pull/715)
- (test) Silence "unexpected fetch call to" warnings in unit tests by @BYK in [#716](https://github.com/getsentry/cli/pull/716)

## 0.26.0

### New Features ✨

#### Docs

- Deploy main branch preview alongside PR previews by @BYK in [#707](https://github.com/getsentry/cli/pull/707)
- Enable sourcemap upload, releases, and environment tracking by @BYK in [#705](https://github.com/getsentry/cli/pull/705)

#### Init

- Pre-read common config files to reduce round-trips by @betegon in [#704](https://github.com/getsentry/cli/pull/704)
- Add grep and glob local-op handlers by @betegon in [#703](https://github.com/getsentry/cli/pull/703)
- Add fuzzy edit replacers and edits-based apply-patchset by @betegon in [#698](https://github.com/getsentry/cli/pull/698)

#### Other

- (cli) Hoist global flags from any argv position and add -v alias by @BYK in [#709](https://github.com/getsentry/cli/pull/709)
- (commands) Add buildRouteMap wrapper with standard subcommand aliases by @BYK in [#690](https://github.com/getsentry/cli/pull/690)
- (config) Support .sentryclirc config file for per-directory defaults by @BYK in [#693](https://github.com/getsentry/cli/pull/693)
- (install) Add SENTRY_INIT env var to run wizard after install by @betegon in [#685](https://github.com/getsentry/cli/pull/685)
- (release) Surface adoption and health metrics in list and view (#463) by @BYK in [#680](https://github.com/getsentry/cli/pull/680)
- (telemetry) Add agent detection tag for AI coding tools by @betegon in [#687](https://github.com/getsentry/cli/pull/687)

### Bug Fixes 🐛

#### Dashboard

- Add --layout flag to widget add for predictable placement by @BYK in [#700](https://github.com/getsentry/cli/pull/700)
- Render tracemetrics widgets in dashboard view by @BYK in [#695](https://github.com/getsentry/cli/pull/695)

#### Init

- Add size guard and deduplicate JSON minification in preReadCommonFiles by @betegon in [#713](https://github.com/getsentry/cli/pull/713)
- Narrow command validation to actual shell injection vectors by @betegon in [#697](https://github.com/getsentry/cli/pull/697)

#### Other

- (build) Enable sourcemap resolution for compiled binaries by @BYK in [#701](https://github.com/getsentry/cli/pull/701)
- (cache) --fresh flag now updates cache with fresh response by @BYK in [#708](https://github.com/getsentry/cli/pull/708)
- (eval) Ground LLM judge with command reference to prevent false negatives by @BYK in [#712](https://github.com/getsentry/cli/pull/712)
- (init,feedback) Default to tracing only in feature select and attach user email to feedback by @MathurAditya724 in [#688](https://github.com/getsentry/cli/pull/688)
- (setup) Handle read-only .claude directory in sandboxed environments by @BYK in [#702](https://github.com/getsentry/cli/pull/702)
- Inject auth token into generated .env.sentry-build-plugin files by @MathurAditya724 in [#706](https://github.com/getsentry/cli/pull/706)

### Internal Changes 🔧

- (docs) Gitignore generated command docs, extract fragments by @BYK in [#696](https://github.com/getsentry/cli/pull/696)
- (eval) Replace OpenAI with Anthropic SDK in init-eval judge by @betegon in [#683](https://github.com/getsentry/cli/pull/683)
- (init) Use markdown pipeline for spinner messages by @betegon in [#686](https://github.com/getsentry/cli/pull/686)
- Regenerate skill files and command docs by @github-actions[bot] in [584ec0e0](https://github.com/getsentry/cli/commit/584ec0e001611873197c52a01156bef1c4fe9431)

## 0.25.0

### New Features ✨

- (event) Add 'sentry event list' command for issue-scoped event listing by @BYK in [#671](https://github.com/getsentry/cli/pull/671)
- (init) Add detect-sentry local-op for cross-language Sentry detection by @betegon in [#657](https://github.com/getsentry/cli/pull/657)
- (issue) Add `sentry issue events` command (#632) by @BYK in [#654](https://github.com/getsentry/cli/pull/654)
- (period) Support absolute date ranges in --period flag by @BYK in [#674](https://github.com/getsentry/cli/pull/674)

### Bug Fixes 🐛

#### Init

- Run commands without shell to eliminate injection surface by @betegon in [#665](https://github.com/getsentry/cli/pull/665)
- Use opendir for listDir and validate symlinks during traversal by @betegon in [#663](https://github.com/getsentry/cli/pull/663)
- Rename 'Custom Metrics' feature label to 'Metrics' by @MathurAditya724 in [#659](https://github.com/getsentry/cli/pull/659)
- Add reactFeatures to feature display info by @MathurAditya724 in [#658](https://github.com/getsentry/cli/pull/658)
- Generate spinner messages from payload params instead of server detail by @MathurAditya724 in [#655](https://github.com/getsentry/cli/pull/655)

#### Other

- (auth) Fall back to OAuth when env token lacks endpoint permissions by @BYK in [#673](https://github.com/getsentry/cli/pull/673)
- (errors) Separate informational notes from actionable alternatives in ContextError by @BYK in [#651](https://github.com/getsentry/cli/pull/651)
- (skill-gen) Eliminate manual maps to prevent undocumented commands by @BYK in [#670](https://github.com/getsentry/cli/pull/670)
- Three bug fixes from Sentry telemetry (CLI-SC, CLI-QZ, CLI-WD) by @cursor in [#664](https://github.com/getsentry/cli/pull/664)
- Fix set-commits --auto, document release workflow pitfalls by @BYK in [#650](https://github.com/getsentry/cli/pull/650)

### Internal Changes 🔧

#### Init

- Use shared YES_FLAG and add -y alias constant by @betegon in [#681](https://github.com/getsentry/cli/pull/681)
- Reuse resolveOrCreateTeam for wizard team resolution by @betegon in [#679](https://github.com/getsentry/cli/pull/679)
- Route wizard errors through framework error pipeline by @betegon in [#678](https://github.com/getsentry/cli/pull/678)
- Use guardNonInteractive for TTY check by @betegon in [#677](https://github.com/getsentry/cli/pull/677)
- Use shared DRY_RUN_FLAG and add -n alias by @betegon in [#676](https://github.com/getsentry/cli/pull/676)
- Reuse resolveOrg for offline-first org detection by @betegon in [#666](https://github.com/getsentry/cli/pull/666)
- Use mdKvTable and renderMarkdown for wizard summary by @betegon in [#661](https://github.com/getsentry/cli/pull/661)

#### Other

- Extract createProjectWithDsn to deduplicate project creation by @betegon in [#667](https://github.com/getsentry/cli/pull/667)
- Regenerate skill files and command docs by @github-actions[bot] in [eb1b19e7](https://github.com/getsentry/cli/commit/eb1b19e70a31e44695e0b84b7ce76a7928f7c828)

### Other

- Update custom.css by @stevenplewis in [#653](https://github.com/getsentry/cli/pull/653)

## 0.24.1

### Bug Fixes 🐛

- (ci) Fix set-commits --auto and add checkout/URL to sentry-release workflow by @BYK in [#649](https://github.com/getsentry/cli/pull/649)
- (upgrade) Add blank lines around changelog in upgrade output by @BYK in [#642](https://github.com/getsentry/cli/pull/642)

### Internal Changes 🔧

- Restore sentry/ org prefix in sentry-release workflow by @BYK in [#648](https://github.com/getsentry/cli/pull/648)
- Use production environment for sentry-release auth token by @BYK in [#645](https://github.com/getsentry/cli/pull/645)
- Fix sentry-release workflow Node.js version and add manual trigger by @BYK in [#643](https://github.com/getsentry/cli/pull/643)
- Regenerate skill files and command docs by @github-actions[bot] in [59c820e4](https://github.com/getsentry/cli/commit/59c820e430d04f4816b35cc463f4d08102512fa4)

## 0.24.0

### New Features ✨

#### Telemetry

- Add cache hit rate metric across all cache systems by @BYK in [#638](https://github.com/getsentry/cli/pull/638)
- Add performance instrumentation and CLI Performance dashboard by @BYK in [#625](https://github.com/getsentry/cli/pull/625)
- Upgrade Sentry SDK to 10.47.0 and enable runtime metrics by @BYK in [#622](https://github.com/getsentry/cli/pull/622)

#### Other

- (auth) Show token expiry in days/weeks instead of raw hours by @BYK in [#620](https://github.com/getsentry/cli/pull/620)
- (ci) Add delta patch generation for stable releases by @BYK in [#618](https://github.com/getsentry/cli/pull/618)
- (commands) Add shared helpers and buildDeleteCommand for mutation commands by @BYK in [#639](https://github.com/getsentry/cli/pull/639)
- (dashboard) Render text widget markdown content in dashboard view by @BYK in [#624](https://github.com/getsentry/cli/pull/624)
- (release) Add release command group and CI finalization by @BYK in [#628](https://github.com/getsentry/cli/pull/628)
- (traces) Expose custom span attributes and improve agent guidance by @BYK in [#623](https://github.com/getsentry/cli/pull/623)
- Improve unknown command UX with aliases, default routing, and suggestions by @BYK in [#635](https://github.com/getsentry/cli/pull/635)

### Bug Fixes 🐛

#### Telemetry

- Exclude OutputError from Sentry exception capture (CLI-PK) by @BYK in [#629](https://github.com/getsentry/cli/pull/629)
- Derive environment from CLI_VERSION instead of NODE_ENV by @BYK in [#627](https://github.com/getsentry/cli/pull/627)

#### Other

- (build) Use esbuild for binary bundling to fix minifier collision bug by @BYK in [#619](https://github.com/getsentry/cli/pull/619)
- (ci) Restore GH_TOKEN for gh CLI steps in generate-patches by @BYK in [#634](https://github.com/getsentry/cli/pull/634)
- (commands) Add regression test for Stricli numberParser defaults (#640) by @BYK in [#641](https://github.com/getsentry/cli/pull/641)
- (init) Prompt for team selection when user belongs to multiple teams by @betegon in [#621](https://github.com/getsentry/cli/pull/621)
- (polyfill) Add missing Bun API polyfills for npm distribution by @BYK in [#637](https://github.com/getsentry/cli/pull/637)
- (upgrade) Remove "What's new" header from changelog output by @BYK in [#626](https://github.com/getsentry/cli/pull/626)

### Documentation 📚

- Add tracemetrics dataset guidance and validate aggregate format by @BYK in [#636](https://github.com/getsentry/cli/pull/636)

### Internal Changes 🔧

- (deps) Upgrade @sentry/api from 0.54.0 to 0.94.0 by @BYK in [#630](https://github.com/getsentry/cli/pull/630)
- Remove stale debug-level stderr assertions and fix logger state leak by @BYK in [#631](https://github.com/getsentry/cli/pull/631)
- Regenerate skill files and command docs by @github-actions[bot] in [e01b2520](https://github.com/getsentry/cli/commit/e01b2520ff6c858e032d2714e4e16168bdeef926)

## 0.23.0

### New Features ✨

- (auth) Enforce auth by default in buildCommand by @betegon in [#611](https://github.com/getsentry/cli/pull/611)
- (skill) Add eval framework to measure SKILL.md effectiveness by @BYK in [#602](https://github.com/getsentry/cli/pull/602)
- (telemetry) Add seer.outcome span tag for Seer command metrics by @BYK in [#609](https://github.com/getsentry/cli/pull/609)
- (upgrade) Show changelog summary during CLI upgrade by @BYK in [#594](https://github.com/getsentry/cli/pull/594)

### Bug Fixes 🐛

#### Upgrade

- Prevent spinner freeze during delta patch application by @BYK in [#608](https://github.com/getsentry/cli/pull/608)
- Indent changelog, add emoji to heading, hide empty sections by @BYK in [#604](https://github.com/getsentry/cli/pull/604)

#### Other

- (build) Disable identifier minification to fix marked crash by @betegon in [#617](https://github.com/getsentry/cli/pull/617)
- (dashboard) Reject MRI queries with actionable tracemetrics guidance by @BYK in [#601](https://github.com/getsentry/cli/pull/601)
- (init) Prompt/spinner ordering by @betegon in [#610](https://github.com/getsentry/cli/pull/610)
- (skill) Avoid unnecessary auth, reinforce auto-detection, fix field examples by @BYK in [#599](https://github.com/getsentry/cli/pull/599)
- (test) Fix CI hang, auth guard tests, and PR #610 test rewrite by @betegon in [#616](https://github.com/getsentry/cli/pull/616)
- 2 bug fixes — subcommand crash, negative span depth, pagination JSON parse by @cursor in [#607](https://github.com/getsentry/cli/pull/607)

### Documentation 📚

- (skill) Document dashboard widget constraints and deprecated datasets by @BYK in [#605](https://github.com/getsentry/cli/pull/605)
- Fix documentation gaps and embed skill files at build time by @cursor in [#606](https://github.com/getsentry/cli/pull/606)

### Internal Changes 🔧

- Regenerate skill files and command docs by @github-actions[bot] in [664362ca](https://github.com/getsentry/cli/commit/664362cab8a999b0f96bb62b9cfd648db846b0b5)

## 0.22.0

### New Features ✨

- (dashboard) Add layout/position flags to widget edit and add commands by @BYK in [#591](https://github.com/getsentry/cli/pull/591)
- (init) Surface server-provided detail in spinner messages by @MathurAditya724 in [#588](https://github.com/getsentry/cli/pull/588)
- AsyncIterable streaming support for library SDK by @BYK in [#586](https://github.com/getsentry/cli/pull/586)

### Bug Fixes 🐛

#### Dashboard

- Normalize numeric org IDs from DSN auto-detection by @BYK in [#593](https://github.com/getsentry/cli/pull/593)
- Show actionable error messages instead of raw API errors by @BYK in [#592](https://github.com/getsentry/cli/pull/592)

#### Other

- (auth) Skip stale cached user info for env var tokens in `auth status` by @BYK in [#589](https://github.com/getsentry/cli/pull/589)
- (upgrade) Move delta patch log.info outside spinner callback by @BYK in [#590](https://github.com/getsentry/cli/pull/590)

### Internal Changes 🔧

- Remove upstream issue templates for Sentry SDK light exports by @MathurAditya724 in [#596](https://github.com/getsentry/cli/pull/596)
- Regenerate skill files and command docs by @github-actions[bot] in [0276f760](https://github.com/getsentry/cli/commit/0276f760f0d5b9596b8208a1066156eb935c04cb)

## 0.21.0

### New Features ✨

#### Dashboard

- Add pagination and glob filtering to dashboard list by @BYK in [#560](https://github.com/getsentry/cli/pull/560)
- Add a full chart rendering engine for `sentry dashboard view` that transforms widget data into rich terminal visualizations. by @BYK in [#555](https://github.com/getsentry/cli/pull/555)

#### Init

- Propagate sentry-trace headers to wizard API calls by @betegon in [#567](https://github.com/getsentry/cli/pull/567)
- Treat bare slug as new project name when not found by @BYK in [#554](https://github.com/getsentry/cli/pull/554)

#### Other

- (formatters) Colorize SQL in DB span descriptions by @BYK in [#546](https://github.com/getsentry/cli/pull/546)
- (output) Add Zod schema registration to OutputConfig for self-documenting JSON fields by @BYK in [#582](https://github.com/getsentry/cli/pull/582)
- (telemetry) Report unknown commands to Sentry by @BYK in [#563](https://github.com/getsentry/cli/pull/563)
- Expose CLI as a programmatic library by @BYK in [#565](https://github.com/getsentry/cli/pull/565)
- Bidirectional cursor pagination (-c next / -c prev) by @BYK in [#564](https://github.com/getsentry/cli/pull/564)
- Add `sentry sourcemap inject` and `sentry sourcemap upload` commands by @BYK in [#547](https://github.com/getsentry/cli/pull/547)
- Native debug ID injection and sourcemap upload by @BYK in [#543](https://github.com/getsentry/cli/pull/543)

### Bug Fixes 🐛

#### Dashboard

- Fix table widget rendering and timeseries bar chart width by @BYK in [#584](https://github.com/getsentry/cli/pull/584)
- Validate display types against all datasets by @betegon in [#577](https://github.com/getsentry/cli/pull/577)
- Auto-clamp widget limit instead of erroring by @BYK in [#573](https://github.com/getsentry/cli/pull/573)
- Default issue dataset table columns to ["issue"] by @betegon in [#570](https://github.com/getsentry/cli/pull/570)
- Scale timeseries bar width to fill chart area by @BYK in [#562](https://github.com/getsentry/cli/pull/562)
- Resolve dashboard by ID/slug in addition to title by @BYK in [#559](https://github.com/getsentry/cli/pull/559)

#### Event

- Detect SHORT-ID/EVENT-ID format in event view by @BYK in [#574](https://github.com/getsentry/cli/pull/574)
- Auto-fallback to org-wide search when event 404s in project by @BYK in [#575](https://github.com/getsentry/cli/pull/575)

#### Other

- (api) Show meaningful message for network errors instead of '0 Unknown' by @BYK in [#572](https://github.com/getsentry/cli/pull/572)
- (event-view) Auto-redirect issue short IDs in two-arg form (CLI-MP) by @BYK in [#558](https://github.com/getsentry/cli/pull/558)
- (help) Show help when user passes `help` as positional arg by @BYK in [#561](https://github.com/getsentry/cli/pull/561)
- (issue) Auto-redirect bare org slug to org-all mode in issue list by @BYK in [#576](https://github.com/getsentry/cli/pull/576)
- (log) Use 30d default period and show newest logs first by @sergical in [#568](https://github.com/getsentry/cli/pull/568)
- Reject @-selectors in parseOrgProjectArg with helpful redirect by @BYK in [#557](https://github.com/getsentry/cli/pull/557)

### Documentation 📚

- Add missing command pages for trace, span, sourcemap, repo, trial, schema by @sergical in [#569](https://github.com/getsentry/cli/pull/569)

### Internal Changes 🔧

#### Coverage

- Use informational-patch input instead of sed hack by @BYK in [#544](https://github.com/getsentry/cli/pull/544)
- Make checks informational on release branches by @BYK in [#541](https://github.com/getsentry/cli/pull/541)

#### Event

- Replace "latest" magic string with @latest sentinel constant by @BYK in [#583](https://github.com/getsentry/cli/pull/583)
- Deduplicate span tree building into shared helper by @BYK in [#581](https://github.com/getsentry/cli/pull/581)

#### Other

- (api) Collapse stats on issue detail endpoints to save 100-300ms by @BYK in [#551](https://github.com/getsentry/cli/pull/551)
- (ci) Upgrade GitHub Actions to Node 24 runtime by @BYK in [#542](https://github.com/getsentry/cli/pull/542)
- (db) DRY up database layer with shared helpers and lint enforcement by @BYK in [#550](https://github.com/getsentry/cli/pull/550)
- (docs) Polish sidebar, header, focus, and code block UX by @sergical in [#580](https://github.com/getsentry/cli/pull/580)
- (issue-list) Use collapse parameter to skip unused Snuba queries by @BYK in [#545](https://github.com/getsentry/cli/pull/545)
- Bump Bun from 1.3.9 to 1.3.11 by @BYK in [#552](https://github.com/getsentry/cli/pull/552)
- Regenerate skill files by @github-actions[bot] in [ec1ffe28](https://github.com/getsentry/cli/commit/ec1ffe2810eb5054ac7aa81ba9dac7bfccedb1fd)

## 0.20.0

### New Features ✨

- (install) Support SENTRY_VERSION env var for version pinning by @BYK in [#537](https://github.com/getsentry/cli/pull/537)

### Bug Fixes 🐛

#### Event

- Detect org/ISSUE-SHORT-ID in event view single-arg path (CLI-9K) by @BYK in [#529](https://github.com/getsentry/cli/pull/529)
- Auto-redirect issue short IDs in event view (CLI-JR) by @BYK in [#524](https://github.com/getsentry/cli/pull/524)

#### Other

- (api) Strip api/0/ prefix and exclude NodeSystemError integration (CLI-K1) by @BYK in [#523](https://github.com/getsentry/cli/pull/523)
- (dashboard) Add missing datasets to agent guidance by @betegon in [#522](https://github.com/getsentry/cli/pull/522)
- (docs) Overscroll popup — curl command + click-to-copy by @betegon in [#531](https://github.com/getsentry/cli/pull/531)
- (init) Resolve numeric org ID from DSN and prompt when Sentry already configured by @betegon in [#532](https://github.com/getsentry/cli/pull/532)
- (polling) Move spinner from stderr to stdout to prevent consola collision by @BYK in [#533](https://github.com/getsentry/cli/pull/533)
- (telemetry) Set sentry.org tag in issue explain and plan commands by @BYK in [#534](https://github.com/getsentry/cli/pull/534)
- Handle invalid URLs gracefully in response cache (CLI-GC) by @BYK in [#528](https://github.com/getsentry/cli/pull/528)
- Avoid double-prefixing in buildCommandHint for slashed args (CLI-8C) by @BYK in [#527](https://github.com/getsentry/cli/pull/527)
- Handle full short IDs and numeric IDs in multi-slash issue args (CLI-KC, CLI-B6) by @BYK in [#526](https://github.com/getsentry/cli/pull/526)
- Auto-recovery for wrong entity types across commands (CLI-G6, CLI-K6, CLI-JR) by @BYK in [#525](https://github.com/getsentry/cli/pull/525)

### Documentation 📚

- (init) Add documentation and experimental notice for sentry init by @betegon in [#530](https://github.com/getsentry/cli/pull/530)

### Internal Changes 🔧

- (telemetry) Centralize sentry.org/project tags in resolution functions by @BYK in [#538](https://github.com/getsentry/cli/pull/538)
- Regenerate skill files by @github-actions[bot] in [22b5281d](https://github.com/getsentry/cli/commit/22b5281de8f7833b2a2a5d0f3b771aff0daab2ec)

## 0.19.0

### New Features ✨

#### Dashboard

- Add layout guidance and widget type reference for agents by @betegon in [#521](https://github.com/getsentry/cli/pull/521)
- Add widget add, edit, and delete commands by @betegon in [#407](https://github.com/getsentry/cli/pull/407)

#### Telemetry

- Include user email in Sentry telemetry context by @BYK in [#513](https://github.com/getsentry/cli/pull/513)
- Track TTY vs non-TTY invocations via metric by @betegon in [#482](https://github.com/getsentry/cli/pull/482)

#### Other

- (help) Fuzzy "Did you mean?" suggestions for command typos by @BYK in [#516](https://github.com/getsentry/cli/pull/516)
- (upgrade) Add progress spinners for version check and download phases by @BYK in [#515](https://github.com/getsentry/cli/pull/515)
- External sourcemap upload for compiled binaries by @BYK in [#518](https://github.com/getsentry/cli/pull/518)
- Dynamic cache-backed shell completions with fuzzy matching by @BYK in [#465](https://github.com/getsentry/cli/pull/465)

### Bug Fixes 🐛

- (completions) Populate project cache from listProjects by @betegon in [#517](https://github.com/getsentry/cli/pull/517)
- (help) Hide ASCII banner when stdout is not a TTY by @betegon in [#501](https://github.com/getsentry/cli/pull/501)
- (json) Flatten view command JSON output for --fields filtering by @BYK in [#495](https://github.com/getsentry/cli/pull/495)
- (polling) Throw TimeoutError instead of bare Error on timeout by @BYK in [#503](https://github.com/getsentry/cli/pull/503)
- (project) Fallback to org listing when bare slug matches an organization by @betegon in [#475](https://github.com/getsentry/cli/pull/475)
- (setup) Auto-configure zsh fpath for shell completions by @betegon in [#509](https://github.com/getsentry/cli/pull/509)
- (skill) Include widget subcommands in generated skill files by @betegon in [#519](https://github.com/getsentry/cli/pull/519)
- Isolate multiregion 403 tests from env-var auth tokens by @BYK in [#514](https://github.com/getsentry/cli/pull/514)
- Only mention token scopes in 403 errors for env-var tokens by @BYK in [#512](https://github.com/getsentry/cli/pull/512)
- Suggest similar projects on project-search miss (CLI-A4) by @BYK in [#511](https://github.com/getsentry/cli/pull/511)
- Preserve ApiError type in Seer handler + suggest trial start command (CLI-N, CLI-1D/BW/98) by @BYK in [#510](https://github.com/getsentry/cli/pull/510)
- Add 403 scope guidance to issue list error handling (CLI-97) by @BYK in [#508](https://github.com/getsentry/cli/pull/508)
- Propagate 403 from multi-region fan-out instead of returning empty list (CLI-89) by @BYK in [#507](https://github.com/getsentry/cli/pull/507)
- Lowercase project slug in URL-parsed issue short IDs (CLI-C8 follow-up) by @BYK in [#506](https://github.com/getsentry/cli/pull/506)
- Handle EIO stream errors gracefully in bin.ts by @BYK in [#505](https://github.com/getsentry/cli/pull/505)
- Use fuzzyMatch for similar project suggestions and add tests (CLI-C0) by @BYK in [#504](https://github.com/getsentry/cli/pull/504)
- Use resolved org in numeric issue ID 404 hint (CLI-BT) by @BYK in [#502](https://github.com/getsentry/cli/pull/502)
- Include API endpoint in error messages for better diagnostics (CLI-BS) by @BYK in [#500](https://github.com/getsentry/cli/pull/500)
- Enrich 403 on org listing with token scope guidance (CLI-89) by @BYK in [#498](https://github.com/getsentry/cli/pull/498)
- Add 400 suggestions to org-all issue list path (CLI-BY) by @BYK in [#497](https://github.com/getsentry/cli/pull/497)
- Lowercase project slug in issue arg parsing (CLI-C8) by @BYK in [#496](https://github.com/getsentry/cli/pull/496)
- Enrich short ID 404 with org context and suggestions (CLI-A1) by @BYK in [#494](https://github.com/getsentry/cli/pull/494)
- Suggest similar projects when project not found in org (CLI-C0) by @BYK in [#493](https://github.com/getsentry/cli/pull/493)
- Event 404 hint should suggest different project, not repeat failing command by @BYK in [#492](https://github.com/getsentry/cli/pull/492)
- Enrich event 404 errors with retention and format suggestions (CLI-6F) by @BYK in [#491](https://github.com/getsentry/cli/pull/491)
- Add actionable suggestions for 400 Bad Request on issue list (CLI-BM, CLI-7B) by @BYK in [#489](https://github.com/getsentry/cli/pull/489)
- Detect issue short IDs passed to issue list (CLI-C3) by @BYK in [#488](https://github.com/getsentry/cli/pull/488)
- Add Glob.match() polyfill + improve auto-detect diagnostics (CLI-7T) by @BYK in [#487](https://github.com/getsentry/cli/pull/487)
- Add org-slug pre-check to dispatchOrgScopedList (CLI-9A) by @BYK in [#485](https://github.com/getsentry/cli/pull/485)

### Documentation 📚

- (dashboard) Add documentation for dashboard and widget commands by @betegon in [#520](https://github.com/getsentry/cli/pull/520)

### Internal Changes 🔧

- (init) Run org detection in background during preamble by @MathurAditya724 in [#443](https://github.com/getsentry/cli/pull/443)
- (issue) Skip getProject round-trip in project-search resolution by @betegon in [#473](https://github.com/getsentry/cli/pull/473)
- (resolve) Carry project data through resolution to eliminate redundant getProject calls by @BYK in [#486](https://github.com/getsentry/cli/pull/486)
- (telemetry) Convert is_tty metric to span tag by @betegon in [#499](https://github.com/getsentry/cli/pull/499)
- HTTP latency optimizations — diagnostics, cache warming, concurrency limits by @BYK in [#490](https://github.com/getsentry/cli/pull/490)
- Switch from @sentry/bun to @sentry/node-core/light (~170ms startup savings) by @BYK in [#474](https://github.com/getsentry/cli/pull/474)
- Regenerate skill files by @github-actions[bot] in [b7b240ec](https://github.com/getsentry/cli/commit/b7b240ece3c2b1617b00f4be2cac3fcba6248143)

## 0.18.1

### Bug Fixes 🐛

- (init) Sync wizard feature metadata with supported flags by @MathurAditya724 in [#471](https://github.com/getsentry/cli/pull/471)
- Accept nullable user fields in OAuth token response by @BYK in [#470](https://github.com/getsentry/cli/pull/470)

### Internal Changes 🔧

- Regenerate skill files by @github-actions[bot] in [77603fc3](https://github.com/getsentry/cli/commit/77603fc3fc4464a5507d3db55720bc760c524c48)

## 0.18.0

### New Features ✨

- (span) Make span list dual-mode and add --period flag by @BYK in [#461](https://github.com/getsentry/cli/pull/461)
- Refactor SKILL.md into modular reference files by @BYK in [#458](https://github.com/getsentry/cli/pull/458)

### Bug Fixes 🐛

- (constants) Normalize bare hostnames in SENTRY_HOST/SENTRY_URL by @BYK in [#467](https://github.com/getsentry/cli/pull/467)
- (dsn) Treat EISDIR and ENOTDIR as ignorable file errors by @BYK in [#464](https://github.com/getsentry/cli/pull/464)
- (test) Use os.tmpdir() for test temp directories by @BYK in [#457](https://github.com/getsentry/cli/pull/457)
- Make piped output human-readable instead of raw CommonMark by @BYK in [#462](https://github.com/getsentry/cli/pull/462)
- Clean up upgrade output and hide empty table headers by @BYK in [#459](https://github.com/getsentry/cli/pull/459)
- Improve error messages — fix ContextError/ResolutionError misuse by @BYK in [#456](https://github.com/getsentry/cli/pull/456)

### Documentation 📚

- Add key principles and API schema workflow to agent guidance by @BYK in [#466](https://github.com/getsentry/cli/pull/466)

### Internal Changes 🔧

- (list) Align all list commands to issue list standards by @BYK in [#453](https://github.com/getsentry/cli/pull/453)

## 0.17.0

### New Features ✨

- (dashboard) Add dashboard list, view, and create commands by @betegon in [#406](https://github.com/getsentry/cli/pull/406)
- (upgrade) Add --offline flag and automatic offline fallback by @BYK in [#450](https://github.com/getsentry/cli/pull/450)
- Add distributed tracing for Sentry backend by @BYK in [#455](https://github.com/getsentry/cli/pull/455)
- Add project delete command by @MathurAditya724 in [#397](https://github.com/getsentry/cli/pull/397)
- Add `sentry schema` command for API introspection by @BYK in [#437](https://github.com/getsentry/cli/pull/437)

### Bug Fixes 🐛

- (dsn) Prevent hang during DSN auto-detection in repos with test fixtures by @BYK in [#445](https://github.com/getsentry/cli/pull/445)
- (formatters) Pad priority labels for consistent TRIAGE column alignment by @MathurAditya724 in [#449](https://github.com/getsentry/cli/pull/449)
- (upgrade) Remove hard chain depth cap for nightly delta upgrades by @BYK in [#444](https://github.com/getsentry/cli/pull/444)
- Improve CLI output for auth login and upgrade flows by @BYK in [#454](https://github.com/getsentry/cli/pull/454)

### Internal Changes 🔧

- Cache org listing in listOrganizations + DSN shortcut for issue view by @betegon in [#446](https://github.com/getsentry/cli/pull/446)

## 0.16.0

### New Features ✨

#### Init

- Support org/project positional to pin org and project name by @MathurAditya724 in [#428](https://github.com/getsentry/cli/pull/428)
- Show feedback hint after successful setup by @betegon in [#430](https://github.com/getsentry/cli/pull/430)
- Add --team flag to relay team selection to project creation by @MathurAditya724 in [#403](https://github.com/getsentry/cli/pull/403)
- Enforce canonical feature display order by @betegon in [#388](https://github.com/getsentry/cli/pull/388)
- Accept multiple delimiter formats for --features flag by @betegon in [#386](https://github.com/getsentry/cli/pull/386)
- Add git safety checks before wizard modifies files by @betegon in [#379](https://github.com/getsentry/cli/pull/379)
- Add experimental warning before wizard runs by @betegon in [#378](https://github.com/getsentry/cli/pull/378)
- Add init command for guided Sentry project setup by @betegon in [#283](https://github.com/getsentry/cli/pull/283)

#### Issue List

- Auto-compact when table exceeds terminal height by @BYK in [#395](https://github.com/getsentry/cli/pull/395)
- Redesign table to match Sentry web UI by @BYK in [#372](https://github.com/getsentry/cli/pull/372)

#### Other

- (auth) Allow re-authentication without manual logout by @BYK in [#417](https://github.com/getsentry/cli/pull/417)
- (trial) Auto-prompt for Seer trial + sentry trial list/start commands by @BYK in [#399](https://github.com/getsentry/cli/pull/399)
- Add --json flag to help command for agent introspection by @BYK in [#432](https://github.com/getsentry/cli/pull/432)
- Add `sentry span list` and `sentry span view` commands by @betegon in [#393](https://github.com/getsentry/cli/pull/393)
- Support SENTRY_HOST as alias for SENTRY_URL by @betegon in [#409](https://github.com/getsentry/cli/pull/409)
- Add --dry-run flag to mutating commands by @BYK in [#387](https://github.com/getsentry/cli/pull/387)
- Return-based output with OutputConfig on buildCommand by @BYK in [#380](https://github.com/getsentry/cli/pull/380)
- Add --fields flag for context-window-friendly JSON output by @BYK in [#373](https://github.com/getsentry/cli/pull/373)
- Magic `@` selectors (`@latest`, `@most_frequent`) for issue commands by @BYK in [#371](https://github.com/getsentry/cli/pull/371)
- Input hardening against agent hallucinations by @BYK in [#370](https://github.com/getsentry/cli/pull/370)
- Add response caching for read-only API calls by @BYK in [#330](https://github.com/getsentry/cli/pull/330)

### Bug Fixes 🐛

#### Dsn

- Make code scanner monorepo-aware and extend --fresh to bypass DSN cache by @betegon in [#420](https://github.com/getsentry/cli/pull/420)
- Prevent silent exit during uncached DSN auto-detection (#411) by @BYK in [#414](https://github.com/getsentry/cli/pull/414)

#### Init

- Align multiselect hint lines with clack's visual frame by @MathurAditya724 in [#435](https://github.com/getsentry/cli/pull/435)
- Make URLs clickable with OSC 8 terminal hyperlinks by @MathurAditya724 in [#423](https://github.com/getsentry/cli/pull/423)
- Remove implementation detail from help text by @betegon in [#385](https://github.com/getsentry/cli/pull/385)
- Truncate uncommitted file list to first 5 entries by @MathurAditya724 in [#381](https://github.com/getsentry/cli/pull/381)

#### Other

- (api) Convert --data to query params for GET requests by @BYK in [#383](https://github.com/getsentry/cli/pull/383)
- (docs) Remove double borders and fix column alignment on landing page tables by @betegon in [#369](https://github.com/getsentry/cli/pull/369)
- (help) Hide plural aliases from help output by @betegon in [#441](https://github.com/getsentry/cli/pull/441)
- (trace) Show span IDs in trace view and fix event_id mapping by @betegon in [#400](https://github.com/getsentry/cli/pull/400)
- Show human-friendly names in trial list and surface plan trials by @BYK in [#412](https://github.com/getsentry/cli/pull/412)
- Add trace ID validation to trace view + UUID dash-stripping by @BYK in [#375](https://github.com/getsentry/cli/pull/375)

### Documentation 📚

- (commands) Add alias info to subcommand help output by @betegon in [#442](https://github.com/getsentry/cli/pull/442)
- Update AGENTS.md with patterns from span commands work by @BYK in [#433](https://github.com/getsentry/cli/pull/433)
- Update credential storage docs and remove stale config.json references by @betegon in [#408](https://github.com/getsentry/cli/pull/408)

### Internal Changes 🔧

#### Init

- Remove --force flag by @betegon in [#377](https://github.com/getsentry/cli/pull/377)
- Remove dead determine-pm step label by @betegon in [#374](https://github.com/getsentry/cli/pull/374)

#### Tests

- Consolidate unit tests subsumed by property tests by @BYK in [#422](https://github.com/getsentry/cli/pull/422)
- Remove redundant and low-value tests by @BYK in [#418](https://github.com/getsentry/cli/pull/418)

#### Other

- (lint) Enforce command output conventions via Biome plugins by @BYK in [#439](https://github.com/getsentry/cli/pull/439)
- (log/list) Convert non-follow paths to return CommandOutput by @BYK in [#410](https://github.com/getsentry/cli/pull/410)
- Unified trace-target parsing and resolution by @BYK in [#438](https://github.com/getsentry/cli/pull/438)
- Centralize slug normalization warning in parseOrgProjectArg by @BYK in [#436](https://github.com/getsentry/cli/pull/436)
- Unify commands as generators with HumanRenderer factory, remove stdout plumbing by @BYK in [#416](https://github.com/getsentry/cli/pull/416)
- Convert list command handlers to return data instead of writing stdout by @BYK in [#404](https://github.com/getsentry/cli/pull/404)
- Split api-client.ts into focused domain modules by @BYK in [#405](https://github.com/getsentry/cli/pull/405)
- Migrate non-streaming commands to CommandOutput with markdown rendering by @BYK in [#398](https://github.com/getsentry/cli/pull/398)
- Convert Tier 2-3 commands to return-based output and consola by @BYK in [#394](https://github.com/getsentry/cli/pull/394)
- Convert remaining Tier 1 commands to return-based output by @BYK in [#382](https://github.com/getsentry/cli/pull/382)
- Converge Tier 1 commands to writeOutput helper by @BYK in [#376](https://github.com/getsentry/cli/pull/376)

### Other

- Minify JSON on read and pretty-print on write in init local ops by @MathurAditya724 in [#396](https://github.com/getsentry/cli/pull/396)

## 0.15.0

### New Features ✨

- (project) Display platform suggestions in multi-column tables by @betegon in [#365](https://github.com/getsentry/cli/pull/365)

### Bug Fixes 🐛

- (log-view) Support multiple log IDs and validate hex format by @BYK in [#362](https://github.com/getsentry/cli/pull/362)
- (logs) Harden log schemas against API response format variations by @BYK in [#361](https://github.com/getsentry/cli/pull/361)
- Improve argument parsing for common user mistakes by @BYK in [#363](https://github.com/getsentry/cli/pull/363)

### Internal Changes 🔧

- (delta-upgrade) Lazy chain walk, GHCR retry, parallel I/O, offline cache by @BYK in [#360](https://github.com/getsentry/cli/pull/360)
- Use --timeout CLI flag for model-based test timeouts by @BYK in [#367](https://github.com/getsentry/cli/pull/367)

## 0.14.0

### New Features ✨

#### Trace

- Add cursor pagination to `trace list` by @BYK in [#324](https://github.com/getsentry/cli/pull/324)
- Add `sentry trace logs` subcommand (#247) by @BYK in [#311](https://github.com/getsentry/cli/pull/311)

#### Other

- (api) Add --data/-d flag and auto-detect JSON body in fields by @BYK in [#320](https://github.com/getsentry/cli/pull/320)
- (formatters) Render all terminal output as markdown by @BYK in [#297](https://github.com/getsentry/cli/pull/297)
- (install) Add Sentry error telemetry to install script by @BYK in [#334](https://github.com/getsentry/cli/pull/334)
- (issue-list) Global limit with fair distribution, compound cursor, and richer progress by @BYK in [#306](https://github.com/getsentry/cli/pull/306)
- (log-list) Add --trace flag to filter logs by trace ID by @BYK in [#329](https://github.com/getsentry/cli/pull/329)
- (logger) Add consola-based structured logging with Sentry integration by @BYK in [#338](https://github.com/getsentry/cli/pull/338)
- (project) Add `project create` command by @betegon in [#237](https://github.com/getsentry/cli/pull/237)
- (upgrade) Add binary delta patching via TRDIFF10/bsdiff by @BYK in [#327](https://github.com/getsentry/cli/pull/327)
- Support SENTRY_AUTH_TOKEN and SENTRY_TOKEN env vars for headless auth by @BYK in [#356](https://github.com/getsentry/cli/pull/356)
- Improve markdown rendering styles by @BYK in [#342](https://github.com/getsentry/cli/pull/342)

### Bug Fixes 🐛

#### Api

- Use numeric project ID to avoid "not actively selected" error by @betegon in [#312](https://github.com/getsentry/cli/pull/312)
- Use limit param for issues endpoint page size by @BYK in [#309](https://github.com/getsentry/cli/pull/309)
- Auto-correct ':' to '=' in --field values with a warning by @BYK in [#302](https://github.com/getsentry/cli/pull/302)

#### Formatters

- Expand streaming table to fill terminal width by @betegon in [#314](https://github.com/getsentry/cli/pull/314)
- Fix HTML entities and escaped underscores in table output by @betegon in [#313](https://github.com/getsentry/cli/pull/313)

#### Setup

- Suppress agent skills and welcome messages on upgrade by @BYK in [#328](https://github.com/getsentry/cli/pull/328)
- Suppress shell completion messages on upgrade by @BYK in [#326](https://github.com/getsentry/cli/pull/326)

#### Upgrade

- Detect downgrades and skip delta attempt by @BYK in [#358](https://github.com/getsentry/cli/pull/358)
- Check GHCR for nightly version existence instead of GitHub Releases by @BYK in [#352](https://github.com/getsentry/cli/pull/352)
- Replace Bun.mmap with arrayBuffer on all platforms by @BYK in [#343](https://github.com/getsentry/cli/pull/343)
- Replace Bun.mmap with arrayBuffer on macOS to prevent SIGKILL by @BYK in [#340](https://github.com/getsentry/cli/pull/340)
- Use MAP_PRIVATE mmap to prevent macOS SIGKILL during delta upgrade by @BYK in [#339](https://github.com/getsentry/cli/pull/339)

#### Other

- (ci) Generate JUnit XML to silence codecov-action warnings by @BYK in [#300](https://github.com/getsentry/cli/pull/300)
- (install) Fix nightly digest extraction on macOS by @BYK in [#331](https://github.com/getsentry/cli/pull/331)
- (logger) Inject --verbose and --log-level as proper Stricli flags by @BYK in [#353](https://github.com/getsentry/cli/pull/353)
- (nightly) Push to GHCR from artifacts dir so layer titles are bare filenames by @BYK in [#301](https://github.com/getsentry/cli/pull/301)
- (project create) Auto-correct dot-separated platform to hyphens by @BYK in [#336](https://github.com/getsentry/cli/pull/336)
- (region) Resolve DSN org prefix at resolution layer by @BYK in [#316](https://github.com/getsentry/cli/pull/316)
- (test) Handle 0/-0 in getComparator anti-symmetry property test by @BYK in [#308](https://github.com/getsentry/cli/pull/308)
- (trace-logs) Timestamp_precise is a number, not a string by @BYK in [#323](https://github.com/getsentry/cli/pull/323)

### Documentation 📚

- Document SENTRY_URL and self-hosted setup by @BYK in [#337](https://github.com/getsentry/cli/pull/337)

### Internal Changes 🔧

#### Api

- Upgrade @sentry/api to 0.21.0, remove raw HTTP pagination workarounds by @BYK in [#321](https://github.com/getsentry/cli/pull/321)
- Wire listIssuesPaginated through @sentry/api SDK for type safety by @BYK in [#310](https://github.com/getsentry/cli/pull/310)

#### Other

- (craft) Add sentry-release-registry target by @BYK in [#325](https://github.com/getsentry/cli/pull/325)
- (errors) Return Result type from withAuthGuard, expand auto-login to expired tokens by @BYK in [#359](https://github.com/getsentry/cli/pull/359)
- (project create) Migrate human output to markdown rendering system by @BYK in [#341](https://github.com/getsentry/cli/pull/341)
- (telemetry) Add child spans to delta upgrade for bottleneck identification by @BYK in [#355](https://github.com/getsentry/cli/pull/355)
- (upgrade) Use copy-then-mmap for zero JS heap during delta patching by @BYK in [#344](https://github.com/getsentry/cli/pull/344)

## 0.13.0

### New Features ✨

- (issue-list) Add --period flag, pagination progress, and count abbreviation by @BYK in [#289](https://github.com/getsentry/cli/pull/289)
- (nightly) Distribute via GHCR instead of GitHub Releases by @BYK in [#298](https://github.com/getsentry/cli/pull/298)
- (upgrade) Add nightly release channel by @BYK in [#292](https://github.com/getsentry/cli/pull/292)

### Bug Fixes 🐛

- (brew) Handle root-owned config dir from sudo installs by @BYK in [#288](https://github.com/getsentry/cli/pull/288)
- (ci) Use github context for compressed artifact upload condition by @BYK in [#299](https://github.com/getsentry/cli/pull/299)
- (errors) Add ResolutionError for not-found/ambiguous resolution failures by @BYK in [#293](https://github.com/getsentry/cli/pull/293)
- (issue) Improve numeric issue ID resolution with org context and region routing by @BYK in [#294](https://github.com/getsentry/cli/pull/294)
- (setup) Show actual shell name instead of "unknown" for unsupported shells by @BYK in [#287](https://github.com/getsentry/cli/pull/287)
- Optimized the docs images by @MathurAditya724 in [#291](https://github.com/getsentry/cli/pull/291)

### Internal Changes 🔧

- Correct nightly artifact path in publish-nightly job by @BYK in [#295](https://github.com/getsentry/cli/pull/295)
- Only showing status about changed files in codecov by @MathurAditya724 in [#286](https://github.com/getsentry/cli/pull/286)

## 0.12.0

### New Features ✨

- (event) Resolve ID across all orgs when no project context is available by @BYK in [#285](https://github.com/getsentry/cli/pull/285)
- (release) Add Homebrew install support by @BYK in [#277](https://github.com/getsentry/cli/pull/277)
- (setup) Install bash completions as fallback for unsupported shells by @BYK in [#282](https://github.com/getsentry/cli/pull/282)
- Support SENTRY_ORG and SENTRY_PROJECT environment variables by @BYK in [#280](https://github.com/getsentry/cli/pull/280)

### Bug Fixes 🐛

- (fetch) Preserve Content-Type header for SDK requests on Node.js by @BYK in [#276](https://github.com/getsentry/cli/pull/276)
- (help) Document target patterns and trailing-slash significance by @BYK in [#272](https://github.com/getsentry/cli/pull/272)
- (issue-list) Auto-paginate --limit beyond 100 by @BYK in [#274](https://github.com/getsentry/cli/pull/274)
- (npm) Add Node.js >= 22 version guard to npm bundle by @BYK in [#269](https://github.com/getsentry/cli/pull/269)
- (telemetry) Fix commands importing buildCommand directly from @stricli/core by @BYK in [#275](https://github.com/getsentry/cli/pull/275)
- Support numeric project IDs in project slug resolution by @BYK in [#284](https://github.com/getsentry/cli/pull/284)
- Detect subcommand names passed as positional target patterns by @BYK in [#281](https://github.com/getsentry/cli/pull/281)
- Improve error quality and prevent token leak in telemetry by @BYK in [#279](https://github.com/getsentry/cli/pull/279)

### Internal Changes 🔧

- (org) Use shared list-command constants in org list by @BYK in [#273](https://github.com/getsentry/cli/pull/273)

## 0.11.0

### New Features ✨

#### Build

- Add hole-punch tool to reduce compressed binary size by @BYK in [#245](https://github.com/getsentry/cli/pull/245)
- Add gzip-compressed binary downloads by @BYK in [#244](https://github.com/getsentry/cli/pull/244)

#### Other

- (args) Parse Sentry web URLs as CLI arguments by @BYK in [#252](https://github.com/getsentry/cli/pull/252)
- (auth) Switch to /auth/ endpoint and add whoami command by @BYK in [#266](https://github.com/getsentry/cli/pull/266)
- (list) Add pagination and consistent target parsing to all list commands by @BYK in [#262](https://github.com/getsentry/cli/pull/262)

### Bug Fixes 🐛

#### Telemetry

- Reduce noise from version-check JSON parse errors by @BYK in [#253](https://github.com/getsentry/cli/pull/253)
- Skip Sentry reporting for 4xx API errors by @BYK in [#251](https://github.com/getsentry/cli/pull/251)
- Handle EPIPE errors from piped stdout gracefully by @BYK in [#250](https://github.com/getsentry/cli/pull/250)
- Upgrade Sentry SDK to 10.39.0 and remove custom patches by @BYK in [#249](https://github.com/getsentry/cli/pull/249)

#### Other

- (commands) Support org/project/id as single positional arg by @BYK in [#261](https://github.com/getsentry/cli/pull/261)
- (db) Handle readonly database gracefully instead of crashing by @betegon in [#235](https://github.com/getsentry/cli/pull/235)
- (errors) Show meaningful detail instead of [object Object] in API errors by @BYK in [#259](https://github.com/getsentry/cli/pull/259)
- (issue-list) Propagate original errors instead of wrapping in plain Error by @BYK in [#254](https://github.com/getsentry/cli/pull/254)
- (polyfill) Add exited promise and stdin to Bun.spawn Node.js polyfill by @BYK in [#248](https://github.com/getsentry/cli/pull/248)
- (project-list) Add pagination and flexible target parsing by @BYK in [#221](https://github.com/getsentry/cli/pull/221)
- (test) Prevent mock.module() leak from breaking test:isolated by @BYK in [#260](https://github.com/getsentry/cli/pull/260)
- (upgrade) Remove v prefix from release URLs and work around Bun.write streaming bug by @BYK in [#243](https://github.com/getsentry/cli/pull/243)
- Repair pagination_cursors composite PK and isolate test suites by @BYK in [#265](https://github.com/getsentry/cli/pull/265)

### Internal Changes 🔧

- (build) Replace local hole-punch script with binpunch package by @BYK in [#246](https://github.com/getsentry/cli/pull/246)
- Use @sentry/api client for requests by @MathurAditya724 in [#226](https://github.com/getsentry/cli/pull/226)

## 0.10.0

### New Features ✨

- (formatters) Add Seer fixability score to issue list and detail views by @betegon in [#234](https://github.com/getsentry/cli/pull/234)
- (team) Add `team list` command by @betegon in [#238](https://github.com/getsentry/cli/pull/238)

### Bug Fixes 🐛

#### Telemetry

- Use SDK session integration instead of manual management by @BYK in [#232](https://github.com/getsentry/cli/pull/232)
- Correct runtime context for Bun binary by @BYK in [#231](https://github.com/getsentry/cli/pull/231)

#### Other

- (setup) Use correct auth command in install welcome message by @betegon in [#241](https://github.com/getsentry/cli/pull/241)
- (tests) Centralize test config dir lifecycle to prevent env var pollution by @BYK in [#242](https://github.com/getsentry/cli/pull/242)

## 0.9.1

### New Features ✨

#### Cli

- Add setup command for shell integration by @BYK in [#213](https://github.com/getsentry/cli/pull/213)
- Add plural command aliases for list commands by @betegon in [#209](https://github.com/getsentry/cli/pull/209)

#### Other

- (formatters) Display span duration in span tree by @betegon in [#219](https://github.com/getsentry/cli/pull/219)
- (log) Add view command to display log entry details by @betegon in [#212](https://github.com/getsentry/cli/pull/212)
- (repo) Add repo list command by @betegon in [#222](https://github.com/getsentry/cli/pull/222)
- (setup) Auto-install Claude Code agent skill during setup by @BYK in [#216](https://github.com/getsentry/cli/pull/216)
- (trace) Add trace list and view commands by @betegon in [#218](https://github.com/getsentry/cli/pull/218)

### Bug Fixes 🐛

#### Upgrade

- Handle EPERM in isProcessRunning for cross-user locks by @BYK in [#211](https://github.com/getsentry/cli/pull/211)
- Replace curl pipe with direct binary download by @BYK in [#208](https://github.com/getsentry/cli/pull/208)

#### Other

- (craft) Use regex pattern for binary artifact matching by @BYK in [#230](https://github.com/getsentry/cli/pull/230)
- (deps) Move runtime dependencies to devDependencies by @BYK in [#225](https://github.com/getsentry/cli/pull/225)

### Documentation 📚

- (log) Add documentation for sentry log view command by @betegon in [#214](https://github.com/getsentry/cli/pull/214)
- Add documentation for log command by @betegon in [#210](https://github.com/getsentry/cli/pull/210)

### Internal Changes 🔧

#### Ci

- Auto-commit SKILL.md when stale by @betegon in [#224](https://github.com/getsentry/cli/pull/224)
- Remove merge-artifacts job with Craft 2.21.1 by @BYK in [#215](https://github.com/getsentry/cli/pull/215)

#### Other

- (project) Replace --org flag with org/project positional by @betegon in [#223](https://github.com/getsentry/cli/pull/223)
- (setup) Unify binary placement via setup --install by @BYK in [#217](https://github.com/getsentry/cli/pull/217)
- Rename CI workflow to Build and fix artifact filter by @BYK in [#229](https://github.com/getsentry/cli/pull/229)
- Handle fork PRs in SKILL.md auto-commit by @BYK in [#227](https://github.com/getsentry/cli/pull/227)
- Enable minify for standalone binaries by @BYK in [#220](https://github.com/getsentry/cli/pull/220)

### Other

- release: 0.9.0 by @BYK in [1452e02c](https://github.com/getsentry/cli/commit/1452e02ca3e359388a4e84578e8dad81f63f3f2d)

## 0.9.0

### New Features ✨

#### Cli

- Add setup command for shell integration by @BYK in [#213](https://github.com/getsentry/cli/pull/213)
- Add plural command aliases for list commands by @betegon in [#209](https://github.com/getsentry/cli/pull/209)

#### Other

- (formatters) Display span duration in span tree by @betegon in [#219](https://github.com/getsentry/cli/pull/219)
- (log) Add view command to display log entry details by @betegon in [#212](https://github.com/getsentry/cli/pull/212)
- (repo) Add repo list command by @betegon in [#222](https://github.com/getsentry/cli/pull/222)
- (setup) Auto-install Claude Code agent skill during setup by @BYK in [#216](https://github.com/getsentry/cli/pull/216)
- (trace) Add trace list and view commands by @betegon in [#218](https://github.com/getsentry/cli/pull/218)

### Bug Fixes 🐛

#### Upgrade

- Handle EPERM in isProcessRunning for cross-user locks by @BYK in [#211](https://github.com/getsentry/cli/pull/211)
- Replace curl pipe with direct binary download by @BYK in [#208](https://github.com/getsentry/cli/pull/208)

#### Other

- (deps) Move runtime dependencies to devDependencies by @BYK in [#225](https://github.com/getsentry/cli/pull/225)

### Documentation 📚

- (log) Add documentation for sentry log view command by @betegon in [#214](https://github.com/getsentry/cli/pull/214)
- Add documentation for log command by @betegon in [#210](https://github.com/getsentry/cli/pull/210)

### Internal Changes 🔧

#### Ci

- Auto-commit SKILL.md when stale by @betegon in [#224](https://github.com/getsentry/cli/pull/224)
- Remove merge-artifacts job with Craft 2.21.1 by @BYK in [#215](https://github.com/getsentry/cli/pull/215)

#### Other

- (project) Replace --org flag with org/project positional by @betegon in [#223](https://github.com/getsentry/cli/pull/223)
- (setup) Unify binary placement via setup --install by @BYK in [#217](https://github.com/getsentry/cli/pull/217)
- Rename CI workflow to Build and fix artifact filter by @BYK in [#229](https://github.com/getsentry/cli/pull/229)
- Handle fork PRs in SKILL.md auto-commit by @BYK in [#227](https://github.com/getsentry/cli/pull/227)
- Enable minify for standalone binaries by @BYK in [#220](https://github.com/getsentry/cli/pull/220)

## 0.8.0

### New Features ✨

- (auth) Add token command and remove /users/me/ dependency by @BYK in [#207](https://github.com/getsentry/cli/pull/207)

### Bug Fixes 🐛

- (alias) Fix alias generation and highlighting for prefix-related slugs by @BYK in [#203](https://github.com/getsentry/cli/pull/203)

### Internal Changes 🔧

- (commands) Replace --org/--project flags with positional args for event view by @BYK in [#205](https://github.com/getsentry/cli/pull/205)

### Other

- test: add tests for resolveFromProjectSearch to increase coverage by @BYK in [#206](https://github.com/getsentry/cli/pull/206)
- test: add tests for project-cache and env-file modules by @BYK in [#200](https://github.com/getsentry/cli/pull/200)

## 0.7.0

### New Features ✨

#### Dsn

- Infer project from directory name when DSN detection fails by @BYK in [#178](https://github.com/getsentry/cli/pull/178)
- Add project root detection for automatic DSN discovery by @BYK in [#159](https://github.com/getsentry/cli/pull/159)

#### Other

- (auth) Auto-trigger login flow when authentication required by @betegon in [#170](https://github.com/getsentry/cli/pull/170)
- (commands) Add sentry log command by @betegon in [#160](https://github.com/getsentry/cli/pull/160)
- (db) Add schema repair and `sentry cli fix` command by @BYK in [#197](https://github.com/getsentry/cli/pull/197)
- (issue) Replace --org/--project flags with <org>/ID syntax by @BYK in [#161](https://github.com/getsentry/cli/pull/161)
- (lib) Add anyTrue helper for parallel-with-early-exit pattern by @BYK in [#174](https://github.com/getsentry/cli/pull/174)
- (telemetry) Add withTracing helper to reduce Sentry span boilerplate by @BYK in [#172](https://github.com/getsentry/cli/pull/172)

### Bug Fixes 🐛

- (types) Align schema types with Sentry API by @betegon in [#169](https://github.com/getsentry/cli/pull/169)
- Corrected the codecov action script by @MathurAditya724 in [#201](https://github.com/getsentry/cli/pull/201)
- Improved the plan command by @MathurAditya724 in [#185](https://github.com/getsentry/cli/pull/185)
- Use ASCII arrow for consistent terminal rendering by @BYK in [#192](https://github.com/getsentry/cli/pull/192)
- Corrected the rendering and props for the span tree by @MathurAditya724 in [#184](https://github.com/getsentry/cli/pull/184)
- ParseIssueArg now checks slashes before dashes by @BYK in [#177](https://github.com/getsentry/cli/pull/177)
- Address bugbot review comments on dsn-cache model-based tests by @BYK in [#176](https://github.com/getsentry/cli/pull/176)
- Added nullable in substatus's zod validation by @MathurAditya724 in [#157](https://github.com/getsentry/cli/pull/157)

### Documentation 📚

- Update AGENTS.md with testing guidelines and architecture by @BYK in [#190](https://github.com/getsentry/cli/pull/190)

### Internal Changes 🔧

- (upgrade) Use centralized user-agent for GitHub API requests by @BYK in [#173](https://github.com/getsentry/cli/pull/173)

### Other

- test: add comprehensive tests for resolve-target module by @BYK in [#199](https://github.com/getsentry/cli/pull/199)
- test: add tests for executeUpgrade with unknown method by @BYK in [#198](https://github.com/getsentry/cli/pull/198)
- test: expand version check test coverage by @BYK in [#196](https://github.com/getsentry/cli/pull/196)
- test: add comprehensive tests for DSN errors and resolver by @BYK in [#195](https://github.com/getsentry/cli/pull/195)
- test: add comprehensive tests for human formatter detail functions by @BYK in [#194](https://github.com/getsentry/cli/pull/194)
- test: add comprehensive tests for human formatter utilities by @BYK in [#191](https://github.com/getsentry/cli/pull/191)
- test: add coverage for fetchLatestVersion and versionExists by @BYK in [#189](https://github.com/getsentry/cli/pull/189)
- test: add coverage for UpgradeError and SeerError classes by @BYK in [#188](https://github.com/getsentry/cli/pull/188)
- test: add property tests for sentry-urls.ts (Phase 3) by @BYK in [#186](https://github.com/getsentry/cli/pull/186)
- test: simplify issue-id tests covered by property tests by @BYK in [#183](https://github.com/getsentry/cli/pull/183)
- test: simplify alias and arg-parsing tests covered by property tests by @BYK in [#182](https://github.com/getsentry/cli/pull/182)
- test: add property tests for API command and human formatters by @BYK in [#181](https://github.com/getsentry/cli/pull/181)
- test: remove redundant DB tests covered by model-based tests by @BYK in [#180](https://github.com/getsentry/cli/pull/180)
- test: add property tests for async utilities (Phase 4) by @BYK in [#179](https://github.com/getsentry/cli/pull/179)
- test: add model-based tests for DSN and project cache by @BYK in [#171](https://github.com/getsentry/cli/pull/171)
- test: add model-based and property-based testing with fast-check by @BYK in [#166](https://github.com/getsentry/cli/pull/166)

## 0.6.0

### New Features ✨

- (commands) Use positional args for org/project selection by @BYK in [#155](https://github.com/getsentry/cli/pull/155)
- (feedback) Add command to submit CLI feedback by @betegon in [#150](https://github.com/getsentry/cli/pull/150)
- (telemetry) Add is_self_hosted tag by @BYK in [#153](https://github.com/getsentry/cli/pull/153)
- (upgrade) Add self-update command by @betegon in [#132](https://github.com/getsentry/cli/pull/132)
- Add update available notification by @BYK in [#151](https://github.com/getsentry/cli/pull/151)

### Bug Fixes 🐛

- (telemetry) Capture command errors to Sentry by @betegon in [#145](https://github.com/getsentry/cli/pull/145)
- Update docs URL in help output by @betegon in [#149](https://github.com/getsentry/cli/pull/149)

### Documentation 📚

- (upgrade) Add documentation for upgrade command by @betegon in [#152](https://github.com/getsentry/cli/pull/152)
- Update README and AGENTS.md by @betegon in [#148](https://github.com/getsentry/cli/pull/148)

### Internal Changes 🔧

- Move feedback and upgrade under `sentry cli` command by @BYK in [#154](https://github.com/getsentry/cli/pull/154)

## 0.5.3

### Bug Fixes 🐛

- (telemetry) Enable sourcemap resolution in Sentry by @BYK in [#144](https://github.com/getsentry/cli/pull/144)

## 0.5.2

### Bug Fixes 🐛

- (auth) Display user info on login and status commands by @BYK in [#143](https://github.com/getsentry/cli/pull/143)

### Documentation 📚

- Add agentic usage documentation by @sergical in [#142](https://github.com/getsentry/cli/pull/142)

## 0.5.1

### Bug Fixes 🐛

- (cli) Show clean error messages without stack traces for user-facing errors by @BYK in [#141](https://github.com/getsentry/cli/pull/141)
- (db) Add transaction method to Node SQLite polyfill by @BYK in [#140](https://github.com/getsentry/cli/pull/140)

## 0.5.0

### New Features ✨

#### Api

- Add multi-region support for Sentry SaaS by @BYK in [#134](https://github.com/getsentry/cli/pull/134)
- Add custom User-Agent header to API requests by @BYK in [#125](https://github.com/getsentry/cli/pull/125)

#### Other

- (docs) Add Sentry SDK for error tracking, replay, and metrics by @betegon in [#122](https://github.com/getsentry/cli/pull/122)
- (project) Improve project list and view output by @betegon in [#129](https://github.com/getsentry/cli/pull/129)
- (seer) Add actionable error messages for Seer API errors by @betegon in [#130](https://github.com/getsentry/cli/pull/130)
- (telemetry) Improve Sentry instrumentation by @BYK in [#127](https://github.com/getsentry/cli/pull/127)

### Bug Fixes 🐛

- (issue) Support numeric short suffixes like "15" in issue view by @BYK in [#138](https://github.com/getsentry/cli/pull/138)
- (npx) Suppress Node.js warnings in npm package by @BYK in [#115](https://github.com/getsentry/cli/pull/115)

### Documentation 📚

- (issue) Add command reference for explain and plan by @betegon in [#137](https://github.com/getsentry/cli/pull/137)
- (skill) Add well-known skills discovery endpoint by @sergical in [#135](https://github.com/getsentry/cli/pull/135)

### Internal Changes 🔧

- (db) Add upsert() helper to reduce SQL boilerplate by @BYK in [#139](https://github.com/getsentry/cli/pull/139)
- Allow PRs to merge when CI jobs are skipped by @BYK in [#123](https://github.com/getsentry/cli/pull/123)

### Other

- fix links to commands from /getting-started by @souredoutlook in [#133](https://github.com/getsentry/cli/pull/133)

## 0.4.2

### Bug Fixes 🐛

- (docs) For the mobile screen by @MathurAditya724 in [#116](https://github.com/getsentry/cli/pull/116)

## 0.4.1

### Bug Fixes 🐛

#### Release

- Add Node.js 22 setup for type stripping support by @BYK in [#114](https://github.com/getsentry/cli/pull/114)
- Use Node.js instead of Bun for release scripts by @BYK in [#113](https://github.com/getsentry/cli/pull/113)

#### Other

- Updated the skills plugin details by @MathurAditya724 in [#111](https://github.com/getsentry/cli/pull/111)

### Documentation 📚

- Fix some broken stuff by @MathurAditya724 in [#112](https://github.com/getsentry/cli/pull/112)

## 0.4.0

### New Features ✨

- (docs) Add Open Graph images for social sharing by @betegon in [#109](https://github.com/getsentry/cli/pull/109)
- (install) Auto-add sentry to PATH on install by @betegon in [#108](https://github.com/getsentry/cli/pull/108)
- Auto-generate SKILL.md and extract version bump script by @BYK in [#105](https://github.com/getsentry/cli/pull/105)
- Updated the install button by @MathurAditya724 in [#103](https://github.com/getsentry/cli/pull/103)
- Add global help command using Stricli's defaultCommand by @BYK in [#104](https://github.com/getsentry/cli/pull/104)

### Bug Fixes 🐛

- (ci) Install bun in release workflow by @betegon in [#110](https://github.com/getsentry/cli/pull/110)
- (docs) Mobile styling improvements for landing page by @betegon in [#106](https://github.com/getsentry/cli/pull/106)

## 0.3.3

### Bug Fixes 🐛

- Add shebang to npm bundle for global installs by @BYK in [#101](https://github.com/getsentry/cli/pull/101)

### Documentation 📚

- Add CNAME file for custom domain in build artifact by @BYK in [#102](https://github.com/getsentry/cli/pull/102)

## 0.3.2

### Documentation 📚

- Update base path for cli.sentry.dev domain by @BYK in [#100](https://github.com/getsentry/cli/pull/100)

## 0.3.1

### Bug Fixes 🐛

- (ci) Correct gh-pages.zip structure for Craft publishing by @BYK in [#99](https://github.com/getsentry/cli/pull/99)

## 0.3.0

### New Features ✨

#### Issue

- Add workspace-scoped alias cache by @BYK in [#52](https://github.com/getsentry/cli/pull/52)
- Add short ID aliases for multi-project support by @BYK in [#31](https://github.com/getsentry/cli/pull/31)

#### Other

- (api) Align with gh api and curl conventions by @BYK in [#60](https://github.com/getsentry/cli/pull/60)
- (auth) Add press 'c' to copy URL during login flow by @betegon in [#58](https://github.com/getsentry/cli/pull/58)
- (commands) Rename get commands to view and add -w browser flag by @BYK in [#53](https://github.com/getsentry/cli/pull/53)
- (install) Add install script served from docs site by @betegon in [#95](https://github.com/getsentry/cli/pull/95)
- Add install script for easy CLI installation by @betegon in [#97](https://github.com/getsentry/cli/pull/97)
- Added CLI Skill by @MathurAditya724 in [#69](https://github.com/getsentry/cli/pull/69)
- Added span tree by @MathurAditya724 in [#86](https://github.com/getsentry/cli/pull/86)
- New intro in CLI by @MathurAditya724 in [#84](https://github.com/getsentry/cli/pull/84)
- Added footer formatting function by @MathurAditya724 in [#71](https://github.com/getsentry/cli/pull/71)
- Add explain and plan commands (Seer AI) by @MathurAditya724 in [#39](https://github.com/getsentry/cli/pull/39)
- Add Sentry SDK for error tracking and usage telemetry by @BYK in [#63](https://github.com/getsentry/cli/pull/63)

### Bug Fixes 🐛

#### Issue

- Support short ID aliases in explain and plan commands by @BYK in [#74](https://github.com/getsentry/cli/pull/74)
- Use correct fallback for unrecognized alias-suffix inputs by @BYK in [#72](https://github.com/getsentry/cli/pull/72)
- Handle cross-org project slug collisions in alias generation by @BYK in [#62](https://github.com/getsentry/cli/pull/62)
- Use org-scoped endpoint for latest event + enhanced display by @betegon in [#40](https://github.com/getsentry/cli/pull/40)

#### Other

- (api) Use query params for --field with GET requests by @BYK in [#59](https://github.com/getsentry/cli/pull/59)
- (install) Use correct download URL without 'v' prefix by @betegon in [#94](https://github.com/getsentry/cli/pull/94)
- (telemetry) Patch Sentry SDK to prevent 3-second exit delay by @BYK in [#85](https://github.com/getsentry/cli/pull/85)

### Documentation 📚

- (agents) Update AGENTS.md to reflect current codebase by @betegon in [#93](https://github.com/getsentry/cli/pull/93)
- (issue) Update list command tips to reference view instead of get by @BYK in [#73](https://github.com/getsentry/cli/pull/73)
- (readme) Add installation section by @betegon in [#65](https://github.com/getsentry/cli/pull/65)
- Add install script section to getting started guide by @betegon in [#98](https://github.com/getsentry/cli/pull/98)
- Add documentation website by @betegon in [#77](https://github.com/getsentry/cli/pull/77)
- Update command references from 'get' to 'view' and document -w flag by @BYK in [#54](https://github.com/getsentry/cli/pull/54)

### Internal Changes 🔧

- (config) Migrate storage from JSON to SQLite by @BYK in [#89](https://github.com/getsentry/cli/pull/89)
- (issue) Extract shared parameters for issue commands by @BYK in [#79](https://github.com/getsentry/cli/pull/79)
- (release) Fix changelog-preview permissions by @BYK in [#41](https://github.com/getsentry/cli/pull/41)
- Rename config folder from .sentry-cli-next to .sentry by @BYK in [#50](https://github.com/getsentry/cli/pull/50)

### Other

- test(e2e): use mock HTTP server instead of live API by @BYK in [#78](https://github.com/getsentry/cli/pull/78)

## 0.2.0

- No documented changes.
