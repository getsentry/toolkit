# Set up Sentry

You are a coding agent adding Sentry to the user's project. Work through the
steps below in order. Run the commands yourself. Stop and ask the user where a
step tells you to, and before anything that changes production configuration.

## Use the docs, not your memory

Sentry SDKs change often, and what you remember is often a major version
behind: `@sentry/tracing`, `new Sentry.BrowserTracing()`,
`Sentry.startTransaction()`, `Sentry.Integrations.*`, and the JavaScript
SDK's `sendDefaultPii` option are all gone from current SDKs. Look up
package names, file names, init options, and APIs in the current docs before
you write any Sentry code, and follow them over what you remember:

```bash
sentry docs "How do I set up Sentry in a Next.js app?"   # cited answer
sentry docs list "nextjs tracing"                         # matching doc pages
```

Every docs.sentry.io page is also available as Markdown: add `.md` to its
path, as in `https://docs.sentry.io/platforms/javascript/guides/nextjs.md`.
`sentry docs` needs a sentry.io login; with a self-hosted Sentry, read those
`.md` pages instead. Never write an SDK version number from memory. Install
without a version so the package manager picks the current release.

## 1. Install the Sentry CLI

Check whether the CLI is installed:

```bash
sentry --version
```

If you are reading this from `sentry init`, it is. Otherwise install it:

```bash
curl https://cli.sentry.dev/install -fsS | bash   # macOS and Linux
irm https://cli.sentry.dev/install.ps1 | iex      # Windows PowerShell
npm install -g sentry                             # any OS with Node.js 20+
```

If your shell doesn't find `sentry` afterwards, start a new shell or run it by
the path the installer printed. After an npm or Homebrew install, run
`sentry cli setup` once to add shell completions and the Sentry agent skills.

## 2. Log in

```bash
sentry auth status
```

If it reports that nobody is logged in, ask the user whether they have a
Sentry account.

If they do, run `sentry auth login`. It prints a URL and a one-time code. Show
both to the user and wait while they approve the login in their browser; the
command finishes when they do. For a self-hosted Sentry, ask the user for its
URL and pass `--url <url>`.

If they don't, offer to create one on sentry.io with `sentry auth signup`, and only
go ahead when they say yes:

1. Ask for their email, their name, a name for their organization, and whether
   Sentry should store their data in the United States (`--region us`) or the
   European Union (`--region de`). Don't pick a region for them. Ask whether
   they agree to Sentry's Terms of Service (https://sentry.io/terms/) and
   Privacy Policy (https://sentry.io/privacy/), and pass `--agree-terms` only
   if they do.
2. Run `sentry auth signup <email> --name "<name>" --org "<organization>" --region <us|de> --agree-terms --json`.
   Sentry emails them a code.
3. Ask them for the code, then run `sentry auth signup verify <code> --json`. That
   creates the account and logs the CLI in.

Never ask for a password: the account has none. Tell them Sentry emailed them a
link to set one, and when it expires (`passwordSetupExpiresAt`).

## 3. Map the project

Read the manifests and framework configuration; don't guess from file names.
Work out four things.

**Which apps to set up.** In a monorepo, deployable apps usually live in
`apps/*`, and `packages/*` are usually libraries. Ask the user which apps
should get Sentry, and change only their files. Tests, examples, docs, and CI
jobs are not apps.

**Which SDKs they need.** Often more than one, for different reasons:

- A frontend and a backend: a React frontend with a Django backend.
- A framework on a specific runtime: TanStack Start on Cloudflare.
- Separately deployed workers, edge functions, or background services. Each
  needs its own setup, even with the same SDK: every Supabase Edge Function
  initializes the Deno SDK itself.
- Mobile and desktop apps, and native code inside them.

Other times one SDK covers several parts, as `@sentry/nextjs` does for a
Next.js app's browser, server, and edge code. The docs decide which, not
your memory. Search for each part's exact framework and runtime, and read the
setup pages before you choose:

```bash
sentry docs list "tanstack start cloudflare"
sentry docs "How do I set up Sentry in TanStack Start on Cloudflare?"
```

Use the SDKs those pages name, and no others: a page can say one SDK is
enough, or that the setup depends on the runtime version. If the search
finds no page for a framework or runtime, look it up in
https://docs.sentry.io/platforms.md, the index of every SDK and its guides.

**Which integrations apply.** Libraries the app uses can have a Sentry
integration: AI SDKs (Vercel AI SDK, OpenAI, Anthropic, LangChain), Zod,
Prisma, queues, and more. They aren't separate SDKs, but some must be added
to the init call or need an extra package. Check each SDK's integrations
against the app's dependencies:

```bash
sentry docs list "nextjs integrations"
```

**Whether Sentry is already there.** Look for Sentry packages in the
dependency manifests (`package.json`, `requirements.txt`, `pyproject.toml`,
`Gemfile`, `go.mod`, `composer.json`, `pom.xml`, `build.gradle`,
`Cargo.toml`, `pubspec.yaml`, ...), a `Sentry.init`, `sentry_sdk.init`, or
`Sentry.withSentry` call, and a DSN in the code or environment files.

- **Sentry is already set up.** Tell the user what you found: the SDKs and
  their versions, the Sentry project the DSN points to, and which features
  are on. Ask what they want: upgrade the SDKs, turn on more features
  (step 5), or fix something that isn't working. Skip step 4 and change only
  what they ask for. Compare the installed version with the latest release
  (`npm view @sentry/nextjs version`, `pip index versions sentry-sdk`, or the
  ecosystem's equivalent). Before a major-version upgrade, read the migration
  guide with `sentry docs "migrate <sdk> from v<old> to v<new>"`.
- **Sentry is not set up.** Continue with step 4.

## 4. Pick the Sentry project

Ask the user whether to use existing Sentry projects or create new ones. A
frontend and a backend usually get separate projects.

Create new projects. Get each platform identifier first; the JSON output
includes each project's DSN:

```bash
sentry platform list --search nextjs
sentry project create my-app:javascript-nextjs --json
sentry project create web:javascript-react api:python-django --json
```

If the CLI can't tell which organization to use, it says so. Ask the user,
then pass the organization as a prefix (`my-org/my-app:javascript-nextjs`);
`sentry org list` shows the choices. The CLI picks a team for the project; if
the user wants a different one, pass `--team <slug>` (`sentry team list my-org/`
lists them).

Or use existing projects and read their DSNs:

```bash
sentry project list my-org/
sentry dsn list my-org/my-project --json --fields name,dsn,isActive
```

Use a key whose `isActive` is `true`. Sentry silently drops events sent with a disabled key.

## 5. Choose features

Error monitoring is always on. Turn on tracing and logs too wherever the SDKs
support them; don't ask first. Suggest the other features that fit the app,
check in the docs that its SDKs support them, and ask the user which of those
to enable:

| Feature             | What it gives you                                                 | Suggest it when                                    |
| ------------------- | ----------------------------------------------------------------- | -------------------------------------------------- |
| Errors and issues   | Exceptions and crashes, grouped into issues with stack traces     | Always on                                          |
| Tracing             | Request and transaction performance, distributed across services  | On wherever the SDK supports it                    |
| Logs                | Structured logs, linked to the trace and the error they belong to | On wherever the SDK supports it                    |
| Metrics             | Custom counters, gauges, and distributions                        | Backends with business metrics                     |
| Session Replay      | Video-like replays of user sessions around errors                 | The app has browser code                           |
| Profiling           | Function-level CPU profiles of slow code                          | Backends, mobile apps                              |
| Crons               | Alerts when scheduled jobs fail, run late, or don't run           | The code runs a recurring production job           |
| User Feedback       | An in-app widget for users to report problems                     | Browser and mobile apps                            |
| AI agent monitoring | Traces of LLM calls, tool calls, tokens, and cost                 | Application code calls an LLM or runs an agent     |
| MCP monitoring      | Tool, prompt, and resource calls on an MCP server                 | Application code implements or hosts an MCP server |

Suggest Crons, AI agent monitoring, and MCP monitoring only when you found
the code for them. A scheduled CI job, a timeout, or a retry loop is not a
cron job; an MCP client is not an MCP server. Profiling, AI agent monitoring,
and MCP monitoring need tracing on.

Readable stack traces also need source maps (JavaScript) or debug symbols
(native and mobile) uploaded at build time. Offer that when it applies; it
needs a Sentry auth token in the build environment, which the user has to
add.

## 6. Install and configure the SDKs

For an app whose framework `sentry wizard` covers, run the wizard instead of
editing its files yourself. It is tested against each framework, and it also
sets up source map or debug symbol uploads. It covers Next.js, Nuxt, Remix,
React Router, SvelteKit, Angular, Cloudflare, React Native, Flutter, iOS, and
Android. Read its questions with `sentry schema wizard answers`, and answer
them in a JSON file: the features from step 5 (`tracing`, `logs`, `replay`,
...), and the rest the way the user would. Then run it in the app's
directory, with the project from step 4, and close its input so it never
waits on a prompt:

```bash
cd apps/web
sentry wizard my-org/my-project nextjs --answers answers.json < /dev/null
```

If it stops on a question you didn't answer, it prints the question's id. Add
the answer and run it again. When it's done, read back every file it changed,
and apply the rules below that it doesn't, such as the production sample
rate and data collection.

For every other app, and for each integration from step 3, read the docs page
and follow it:

```bash
sentry docs "How do I set up Sentry in <framework> on <runtime>?"
sentry docs "How do I enable <feature> in <framework>?"
sentry docs "How do I add the <library> integration in <framework>?"
```

- Install every package the new code imports, with the project's package
  manager and without a version, such as `@sentry/profiling-node` for
  profiling. A docs page's install command can list fewer packages than its
  code imports. In a workspace, install into the app,
  not the root, and keep the project's conventions (such as pnpm catalogs).
- Configure errors, tracing, logs, and the features the user chose. Docs
  snippets include options for other features; leave those out.
- Add an integration only when the docs say it isn't enabled by default.
- Put the DSN in the SDK init code, the way the docs do; a DSN is not a
  secret. If the project already reads the DSN from an environment variable,
  keep that. Real secrets, such as the auth token for source map uploads, go
  in environment variables.
- Don't collect personal data unless the user agrees. Look up this SDK's
  data collection option in the docs; leaving it out doesn't always mean
  less data. In the JavaScript SDK v11 and later, `sendDefaultPii` is gone,
  and leaving `dataCollection` unset collects user info, cookies, headers,
  request bodies, and AI prompts. Write an explicit `dataCollection` that
  turns off what the user didn't agree to.
- Set the trace sample rate by environment: `1.0` in development, so you can
  see a trace when you verify, and a low rate above `0` in production, such
  as `0.1`, unless the project already has one. Never write `0`: it turns
  tracing off while it looks configured. Use a check that works where the
  code runs, such as the framework's environment, and tell the user which
  rates you chose.
- For Session Replay, use the sample rates Sentry picks for the org's plan:
  run `sentry api organizations/my-org/sdk-defaults/` and write its
  `replaysSessionSampleRate` and `replaysOnErrorSampleRate`, which the mobile
  SDKs call `sessionSampleRate` and `onErrorSampleRate`. A plan with only the
  included replays and no pay-as-you-go budget for them gets a session rate of
  `0`: at `0.1`, random sessions use up those replays and the replays of
  errors get dropped. If the request fails, or on self-hosted, use `0.1` and
  `1.0`. `sentry wizard` reads and writes these rates itself.
- Match the project's code style, and don't change code unrelated to Sentry.
- Run the wizard as `sentry wizard`, not `npx @sentry/wizard`.

A few setups need more than an init call. The docs cover them; check that
you didn't skip them:

- Browser profiling needs the `Document-Policy: js-profiling` response
  header from the dev server and in production.
- AI agent monitoring: in the handlers that make AI calls, set the
  conversation ID and the user with the SDK's API, using IDs the handler
  already has.
- Mobile apps need build-time setup if the user wants readable stack traces
  (step 5). Look up each piece that applies in the docs:
  - Native iOS: a build phase that uploads debug symbols (dSYMs), and the
    `dwarf-with-dsym` debug information format. Import the module that matches
    the Swift package product you added; the docs say which one.
  - Native Android: the Sentry Android Gradle Plugin.
  - React Native: the Metro plugin, `sentry.gradle`, the Xcode bundle phase
    wrapper, and the build phase that uploads debug symbols. The Sentry
    Android Gradle Plugin is optional.
  - Expo: install with `npx expo install` and use the config plugin. Don't
    edit the `ios` and `android` folders when Expo generates them.
  - Flutter: `sentry_dart_plugin`, which uploads the debug symbols for every
    platform. Add the Sentry Android Gradle Plugin only when R8 or ProGuard
    is enabled.
  - If a tool generates the Xcode project (XcodeGen's `project.yml`, Tuist),
    change its configuration instead of the `.xcodeproj`.
  - Uploads need an auth token. Set them up so that the app still builds when
    no token is set, and tell the user how to add one.

## 7. Connect the services

Skip this step when you set up one service, or one SDK that covers the
browser and the server, such as `@sentry/nextjs`.

Tracing in each service doesn't link them. Each request has to carry the
trace to the service it calls; otherwise you get separate traces that each
look fine. For each pair of services from step 3 where one calls the other,
such as a frontend and its API:

- **Propagation targets in the browser.** If your backend runs on a
  different origin than the page, even just another port, add it to
  `tracePropagationTargets`. By default the browser SDK adds trace headers
  only to same-origin requests, so without it browser and server traces do
  not link. Take the API's origin from where the frontend already gets it:
  an environment variable such as `VITE_API_URL`, the base URL of its
  `fetch` or API client, or the dev server's proxy configuration. A request
  that goes through the dev server's proxy is same-origin and needs nothing.
  Read the value from the same variable, so the list also holds in
  production.
- **CORS on the backend.** For a cross-origin API, the backend's CORS
  settings must allow the `sentry-trace` and `baggage` headers, and
  `traceparent` when the browser SDK sends it. Change the CORS middleware the
  backend already uses, such as `cors` in Express, `django-cors-headers`, or
  FastAPI's `CORSMiddleware`.
- **Server-rendered pages.** When a backend renders the HTML that loads a
  separate browser SDK, as Django, Rails, Laravel, and Express templates do,
  add the trace meta tags to each page's `<head>`, so the pageload continues
  the server's trace. The server SDK's docs name the helper:
  `sentry docs "How do I connect browser and server traces in <framework>?"`.
- **A DSN in the browser for local runs.** Without one, the browser SDK does
  not add trace headers to its requests, so browser and server traces do not
  link. When the dev server gets the prefixed `SENTRY_SPOTLIGHT` variable
  from `sentry local run` (step 8), set a placeholder DSN and send through
  `tunnel`, so the browser's spans reach Sentry Local and nothing goes to the
  placeholder:

  ```ts
  // Vite; Next.js reads process.env.NEXT_PUBLIC_SENTRY_SPOTLIGHT
  const spotlight = import.meta.env.VITE_SENTRY_SPOTLIGHT;

  Sentry.init({
    dsn: spotlight ? "https://local@localhost/0" : "...",
    tunnel: spotlight,
    // Your API server, when it is not on the page's origin
    tracePropagationTargets: ["http://localhost:8000"],
  });
  ```

## 8. Verify the setup

Make sure events reach Sentry before you call the job done.

First read back every file you changed: each SDK initializes, each chosen
feature is configured, and the packages are in the manifest and lockfile.

Then add a temporary line right after the SDK initializes that reports a test
error, such as `Sentry.captureException(new Error("Sentry setup test"))`, or
the SDK's equivalent in other languages. For server code, start the app
through the CLI. It points `SENTRY_SPOTLIGHT` and `SENTRY_DSN` at the local
machine, and `--verify` waits up to 30 seconds for the SDK to send an event
there, then stops the app:

```bash
sentry local run --verify -- npm run dev
```

This run replaces a DSN from a `.env` file, so its events don't reach Sentry.
In that case, also start the app once without `sentry local run`.

If it times out, the SDK may send only to the DSN in the code; that doesn't
mean the setup failed. For a browser app, load the page instead, or ask the user
to. For a mobile app, build a debug build, run it on a simulator or emulator
that is already set up, and trigger the test error. Don't install simulator
runtimes or create emulators; ask the user instead. If you can't build or run
the app, say so in your report and give the user the steps; don't report the
setup as verified.
Either way, confirm that the issue reached Sentry. It can take a minute to
show up:

```bash
sentry issue list my-org/my-project --query "Sentry setup test" --period 1h
```

Check the other features you turned on the same way. Run the app, send it a
request, and look for the data with `sentry trace list my-org/my-project` or
`sentry log list my-org/my-project`. Remove the test line when you're done,
unless the user wants to keep it.

When you set up two or more services that call each other, also verify
that one trace crosses them. Start them in one `sentry local run`, one
quoted command each, with `--verify`:

```bash
sentry local run --verify --timeout 120 -- 'npm run dev' 'python manage.py runserver'
```

Then send a request that crosses them: load a page that calls the API, or
ask the user to, or call the service that calls the other one. The run
exits 0 once a trace arrives in which one service's span is the parent of
another's, and stops the services. Separate traces that each look fine
fail the check. If it times out, the error says what arrived instead and
what to fix from step 7. For a service that has to start on its own, such
as in a container, run each service with `--verify` and the same
`--session <name>` instead. A local run can't show what production adds,
such as a gateway or CDN that drops the trace headers; say so in your
report.

If nothing arrives, check that the DSN is loaded where the SDK initializes,
that the SDK initializes before the rest of the app, and that the network
allows requests to the Sentry host. `sentry docs` has troubleshooting pages
for each SDK.

## 9. Report back

Tell the user, from what you actually checked:

- The SDKs and integrations you added or upgraded, with versions, and for
  which part of the app
- The Sentry organization and project, and where the DSN lives
- The features you turned on, and any you suggested that they declined
- What the verification showed, with the issue's short ID or link, and
  whether a trace crossed the services
- Anything left for them to do, such as adding an auth token for source map
  uploads or lowering sample rates for production
