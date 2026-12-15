# `sentry wizard` end-to-end tests

Each test copies an app from `test-applications/` to a temporary git
repository, runs the CLI's `sentry wizard` in it while answering its prompts,
and then checks the files the wizard wrote and that the app still builds and
runs. They were moved here from getsentry/sentry-wizard's `e2e-tests/`.

The wizard never talks to sentry.io. `global-setup.ts` starts a local mock
Sentry API (the routes in `../mocks/routes.ts`, plus org auth token creation
and the debug file uploads of `../mocks/upload-store.ts`, which
`getUploadedDebugFiles()` lists).
Every run gets its URL in `SENTRY_URL` and its token in `SENTRY_AUTH_TOKEN`,
and `getWizardCommand()` runs `sentry wizard test-org/test-project <integration>`.
For a run without a project, pass `env: { SENTRY_SPOTLIGHT: "1" }` to
`withEnv()` and run `["wizard", <integration>]`. No secrets are needed.

## Running

```bash
# From packages/cli. Builds the npm bundle, then runs every test file.
pnpm run test:wizard-e2e

# One file
pnpm run test:wizard-e2e test/wizard-e2e/nextjs-15.test.ts
```

The tests run the npm bundle (`dist/bin.cjs`), or the CLI in
`SENTRY_CLI_BINARY` when set. They need network access for the apps' package
installs, and the package managers the tests pick (npm, pnpm and Yarn v1).
The Android test also needs JDK 17 or later and an Android SDK in
`ANDROID_HOME`.
The Flutter test also needs `flutter` on the `PATH`, at the version
`wizard-e2e.yml` installs.
The React Native iOS test (`react-native-ios.test.ts`) runs only on macOS and
skips elsewhere. It needs CocoaPods (`pod`) and Xcode 16.1 or later, the
oldest React Native 0.89 supports. It runs the wizard with `pod install`, then
builds the app in Release for the iOS Simulator with
`SENTRY_DISABLE_AUTO_UPLOAD=true`, so nothing is uploaded.
The iOS test (`ios.test.ts`) also runs only on macOS, with Xcode 16 or later
for the test app's project format. It runs the wizard on `ios-test-app/`, a
one-target SwiftUI app, resolves the Sentry Swift package, and builds the app
in Release for the iOS Simulator. `installSentryShim()` puts a `sentry` that
runs the CLI under test first on the build's `PATH`, so the "Upload Debug
Symbols to Sentry" phase uploads the app's dSYM to the mock Sentry API instead
of downloading `sentry` from npm. It then runs the wizard again and checks
that nothing changed.
The Apple Snapshots test (`apple-snapshots.test.ts`) also runs only on macOS,
with Xcode 16 or later and an iPhone simulator. The export command the wizard
prints names an available iPhone, and the test checks that the runner has it.
`apple-snapshots-test-app/` is `ios-test-app/` plus a `#Preview` of
`ContentView` and a hosted unit-test target, `ProjectTests`, in the shared
`Project` scheme. The test runs `sentry wizard apple-snapshots` without a
terminal, which needs no Sentry project. It resolves the SnapshotPreviews
package and runs the export command the wizard printed, exactly as printed, in
the app's directory, and checks that it exits with exit code 0 and that a PNG
of the `ContentView` preview lands in `snapshot-images/`. The printed `sentry
snapshots upload` command is only checked, not run. It then runs the wizard
again, and on a copy with a second hosted test target checks that a run stops
and asks for `--hosted-test-target` until it gets one.

- `SENTRY_WIZARD_E2E_DEBUG=true` streams the wizard's output.
- `SENTRY_WIZARD_E2E_KEEP_TEMP=true` keeps the temporary app directories.

`test:unit` and `test:e2e` don't run these. In CI, `wizard-e2e.yml` runs one
job per test file on pull requests that change the wizard or these tests, and
on manual dispatch. Add a new test file to its matrix.

`react-native-ios.test.ts`, `ios.test.ts` and `apple-snapshots.test.ts` each
have their own macOS job instead, pinned to one Xcode version. macOS runners
are slow and expensive, so on pull requests and pushes each runs only when its
own files change: the wizard's shared code, `utils.ts` or `wizard-e2e.yml` for
all of them, plus the React Native wizard, `react-native-ios.test.ts` and
`react-native-test-app/` for `react-native-ios`; the Apple wizard,
`ios.test.ts`, `ios-test-app/`, `global-setup.ts` and
`../mocks/upload-store.ts` for `ios`; or the Apple wizard,
`apple-snapshots.test.ts`, `apple-snapshots-test-app/` and the unit tests'
`hosted-test-target-fixture.ts` for `apple-snapshots`. A manual dispatch
always runs all of them. `scripts/wizard-e2e-ios-changed.mjs` lists each job's paths;
a new macOS job gets its own list there.

## Writing tests

Isolate each wizard run in its own `describe` block with
`createIsolatedTestEnv()`, run the wizard in `beforeAll`, and clean up in
`afterAll`. `withEnv().defineInteraction()` scripts the answers, in the shape
of the `clifty` builder the sentry-wizard tests used:

```ts
const { projectDir, cleanup } = createIsolatedTestEnv("nextjs-15-test-app");

beforeAll(async () => {
  wizardExitCode = await withEnv({ cwd: projectDir })
    .defineInteraction()
    .whenAsked("Please select your package manager.")
    .respondWith(KEYS.ENTER)
    .expectOutput("Successfully installed the Sentry Next.js SDK!")
    .run(getWizardCommand("nextjs"));
});

afterAll(() => {
  cleanup();
});
```

Each step waits for its text after the previous step's match, so list prompts
in the order the wizard asks them. Test apps have no lockfiles, so the wizard
picks the package manager the test selects.
