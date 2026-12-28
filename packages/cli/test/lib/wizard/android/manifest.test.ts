import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addManifestSnippet,
  getMainActivity,
} from "../../../../src/lib/wizard/android/manifest.js";
import {
  type ManifestOptions,
  manifest,
} from "../../../../src/lib/wizard/android/templates.js";

vi.mock("../../../../src/lib/error-reporting.js", () => ({
  reportCliError: vi.fn(),
}));

const DSN = "https://key@dsn";

/** Every feature on, as pressing Enter at each question gives. */
const ALL_FEATURES: ManifestOptions = {
  dsn: DSN,
  userInfoKey: "io.sentry.data-collection.user-info",
  enableLogs: true,
  enableTracing: true,
  enableProfiling: true,
  enableReplay: true,
};

describe("manifest", () => {
  it("records replays only on errors for a plan with only the included replays", () => {
    const snippet = manifest(
      {
        ...ALL_FEATURES,
        replaySampleRates: { sessionSampleRate: 0, onErrorSampleRate: 1 },
      },
      "    ",
    );

    expect(snippet).toContain(
      '<meta-data android:name="io.sentry.session-replay.session-sample-rate" android:value="0.0" />',
    );
    expect(snippet).toContain(
      '<meta-data android:name="io.sentry.session-replay.on-error-sample-rate" android:value="1.0" />',
    );
    expect(snippet).toContain("Only sessions with an error are recorded");
  });

  const head = [
    "    <!-- Required: set your sentry.io project identifier (DSN) -->",
    `    <meta-data android:name="io.sentry.dsn" android:value="${DSN}" />`,
    "    <!-- Collect user info, such as the user's IP address, as well as cookies (except a deny list), HTTP bodies and database query data. See https://docs.sentry.io/platforms/android/configuration/options/#dataCollection to change what's collected -->",
    '    <meta-data android:name="io.sentry.data-collection.user-info" android:value="true" />',
    "",
  ];
  const userInteractionTracing = [
    "    <!-- enable automatic transactions for user interactions (clicks, swipes, scrolls) -->",
    '    <meta-data android:name="io.sentry.traces.user-interaction.enable" android:value="true" />',
  ];
  const attachments = [
    "    <!-- enable screenshot for crashes (could contain sensitive/PII data) -->",
    '    <meta-data android:name="io.sentry.attach-screenshot" android:value="true" />',
    "    <!-- enable view hierarchy for crashes -->",
    '    <meta-data android:name="io.sentry.attach-view-hierarchy" android:value="true" />',
  ];
  const tracing = [
    "",
    "    <!-- enable the performance API by setting a sample-rate, adjust in production env -->",
    '    <meta-data android:name="io.sentry.traces.sample-rate" android:value="1.0" />',
  ];
  const profiling = [
    "    <!-- Enables Profiling while sampled traces are active. -->",
    "    <!-- Sampling is evaluated once per session. Reduce this value in production. -->",
    '    <meta-data android:name="io.sentry.traces.profiling.session-sample-rate" android:value="1.0" />',
    '    <meta-data android:name="io.sentry.traces.profiling.lifecycle" android:value="trace" />',
  ];
  const replay = [
    "    <!-- Session Replay: session-sample-rate is the share of all sessions recorded, on-error-sample-rate the share of sessions with an error. -->",
    "    <!-- Text and images are masked by default. Adjust the sample rates in production. -->",
    '    <meta-data android:name="io.sentry.session-replay.session-sample-rate" android:value="0.1" />',
    '    <meta-data android:name="io.sentry.session-replay.on-error-sample-rate" android:value="1.0" />',
  ];
  const logs = [
    "    <!-- enable Sentry Logs -->",
    '    <meta-data android:name="io.sentry.logs.enabled" android:value="true" />',
  ];

  /** The snippet: an empty line, then `lines` and the Logs lines, each ending in a newline. */
  function snippet(lines: string[], enableLogs: boolean): string {
    return `\n${[...lines, ...(enableLogs ? logs : [])].map((line) => `${line}\n`).join("")}`;
  }

  /** The snippet for children indented by four spaces, as the `head` and other lines are. */
  function write(options: ManifestOptions): string {
    return manifest(options, "    ");
  }

  it("indents every line but the empty ones", () => {
    const written = manifest(ALL_FEATURES, "\t\t");

    for (const line of written.split("\n")) {
      expect(line === "" || line.startsWith("\t\t<")).toBe(true);
    }
  });

  describe.each([true, false])("with enableLogs %s", (enableLogs) => {
    it("writes tracing, profiling and Session Replay", () => {
      expect(write({ ...ALL_FEATURES, enableLogs })).toBe(
        snippet(
          [
            ...head,
            ...userInteractionTracing,
            ...attachments,
            ...tracing,
            ...profiling,
            ...replay,
          ],
          enableLogs,
        ),
      );
    });

    it("writes Session Replay without tracing", () => {
      const written = write({
        ...ALL_FEATURES,
        enableLogs,
        enableTracing: false,
        enableProfiling: false,
      });

      expect(written).toBe(
        snippet([...head, ...attachments, ...replay], enableLogs),
      );
      expect(written).not.toContain("\n\n\n");
    });

    it("writes tracing and profiling without Session Replay", () => {
      expect(write({ ...ALL_FEATURES, enableLogs, enableReplay: false })).toBe(
        snippet(
          [
            ...head,
            ...userInteractionTracing,
            ...attachments,
            ...tracing,
            ...profiling,
          ],
          enableLogs,
        ),
      );
    });

    it("writes tracing without profiling", () => {
      expect(
        write({
          ...ALL_FEATURES,
          enableLogs,
          enableProfiling: false,
          enableReplay: false,
        }),
      ).toBe(
        snippet(
          [...head, ...userInteractionTracing, ...attachments, ...tracing],
          enableLogs,
        ),
      );
    });

    it.each([true, false])(
      "writes neither without tracing (enableProfiling %s)",
      (enableProfiling) => {
        const written = write({
          ...ALL_FEATURES,
          enableLogs,
          enableTracing: false,
          enableProfiling,
          enableReplay: false,
        });

        expect(written).toBe(snippet([...head, ...attachments], enableLogs));
        expect(written).not.toContain("io.sentry.traces.");
        expect(written).not.toContain("io.sentry.session-replay.");
        expect(written).not.toContain("\n\n\n");
      },
    );
  });

  it.each([
    "io.sentry.data-collection.user-info",
    "io.sentry.send-default-pii",
  ] as const)("turns on user info with %s only", (userInfoKey) => {
    const written = write({ ...ALL_FEATURES, userInfoKey });

    expect(
      written.match(
        /io\.sentry\.(?:data-collection\.user-info|send-default-pii)/g,
      ),
    ).toEqual([userInfoKey]);
    expect(written).toContain(
      `<meta-data android:name="${userInfoKey}" android:value="true" />`,
    );
  });
});

describe("AndroidManifest.xml", () => {
  let tmpDir: string;
  let manifestFile: string;

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    tmpDir = mkdtempSync(path.join(tmpdir(), "android-manifest-test-"));
    manifestFile = path.join(tmpDir, "AndroidManifest.xml");
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true });
    vi.restoreAllMocks();
  });

  describe("getMainActivity", () => {
    it("finds the activity with the MAIN action and the manifest package", () => {
      writeFileSync(
        manifestFile,
        `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.example.sample">
  <application android:label="Sample">
    <!-- <activity android:name=".Commented" /> -->
    <activity android:name=".SettingsActivity" />
    <activity android:name=".DeepLinkActivity">
      <intent-filter>
        <action android:name="android.intent.action.VIEW" />
      </intent-filter>
    </activity>
    <activity
        android:name="ui.MainActivity"
        android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.VIEW" />
      </intent-filter>
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`,
      );

      expect(getMainActivity(manifestFile)).toEqual({
        packageName: "com.example.sample",
        activityName: "ui.MainActivity",
      });
    });

    it("returns no package name when the manifest has none", () => {
      writeFileSync(
        manifestFile,
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application>
    <activity android:name=".MainActivity">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
      </intent-filter>
    </activity>
  </application>
</manifest>`,
      );

      expect(getMainActivity(manifestFile)).toEqual({
        packageName: undefined,
        activityName: ".MainActivity",
      });
    });

    it("returns nothing for a single activity without intent filters", () => {
      writeFileSync(
        manifestFile,
        `<manifest><application><activity android:name=".Only" /></application></manifest>`,
      );

      expect(getMainActivity(manifestFile)).toEqual({});
    });

    it("ignores activity aliases", () => {
      writeFileSync(
        manifestFile,
        `<manifest>
  <application>
    <activity-alias android:name=".Alias">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
      </intent-filter>
    </activity-alias>
  </application>
</manifest>`,
      );

      expect(getMainActivity(manifestFile)).toEqual({});
    });

    it("returns nothing for a manifest it can't parse", () => {
      writeFileSync(manifestFile, `<manifest><application></manifest>`);

      expect(getMainActivity(manifestFile)).toEqual({});
    });

    it("returns nothing when the manifest is missing", () => {
      expect(getMainActivity(manifestFile)).toEqual({});
    });
  });

  describe("addManifestSnippet", () => {
    const original = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
	<application   android:label="Sample" >
		<activity android:name=".MainActivity" />
	</application>
</manifest>
`;

    it("adds the Sentry options before the </application> line, indented like the other children", () => {
      writeFileSync(manifestFile, original);

      expect(addManifestSnippet(manifestFile, ALL_FEATURES)).toBe(true);

      const insertAt = original.indexOf("\t</application>");
      expect(readFileSync(manifestFile, "utf8")).toBe(
        original.slice(0, insertAt) +
          manifest(ALL_FEATURES, "\t\t") +
          original.slice(insertAt),
      );
    });

    it("lines the options up with the children of an Android Studio manifest", () => {
      writeFileSync(
        manifestFile,
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:label="Sample">
        <activity android:name=".MainActivity" />
    </application>

</manifest>
`,
      );

      addManifestSnippet(manifestFile, {
        ...ALL_FEATURES,
        enableLogs: false,
        enableTracing: false,
        enableReplay: false,
      });

      expect(readFileSync(manifestFile, "utf8")).toBe(
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:label="Sample">
        <activity android:name=".MainActivity" />

        <!-- Required: set your sentry.io project identifier (DSN) -->
        <meta-data android:name="io.sentry.dsn" android:value="${DSN}" />
        <!-- Collect user info, such as the user's IP address, as well as cookies (except a deny list), HTTP bodies and database query data. See https://docs.sentry.io/platforms/android/configuration/options/#dataCollection to change what's collected -->
        <meta-data android:name="io.sentry.data-collection.user-info" android:value="true" />

        <!-- enable screenshot for crashes (could contain sensitive/PII data) -->
        <meta-data android:name="io.sentry.attach-screenshot" android:value="true" />
        <!-- enable view hierarchy for crashes -->
        <meta-data android:name="io.sentry.attach-view-hierarchy" android:value="true" />
    </application>

</manifest>
`,
      );
    });

    it("moves a </application> that follows other content to a line of its own", () => {
      writeFileSync(
        manifestFile,
        `<manifest>\n  <application><activity android:name=".A" /></application>\n</manifest>\n`,
      );

      addManifestSnippet(manifestFile, ALL_FEATURES);

      expect(readFileSync(manifestFile, "utf8")).toBe(
        `<manifest>\n  <application><activity android:name=".A" />${manifest(ALL_FEATURES, "      ")}  </application>\n</manifest>\n`,
      );
    });

    it("writes only the features asked for", () => {
      writeFileSync(manifestFile, original);

      const options: ManifestOptions = {
        dsn: DSN,
        userInfoKey: "io.sentry.send-default-pii",
        enableLogs: false,
        enableTracing: true,
        enableProfiling: false,
        enableReplay: false,
      };
      addManifestSnippet(manifestFile, options);

      expect(readFileSync(manifestFile, "utf8")).toContain(
        manifest(options, "\t\t"),
      );
    });

    it("leaves a manifest that already configures Sentry alone", () => {
      const configured = original.replace(
        "</application>",
        '<meta-data android:name="io.sentry.dsn" android:value="x" /></application>',
      );
      writeFileSync(manifestFile, configured);

      expect(addManifestSnippet(manifestFile, ALL_FEATURES)).toBe(true);
      expect(readFileSync(manifestFile, "utf8")).toBe(configured);
    });

    it("fails without an <application> element", () => {
      writeFileSync(manifestFile, "<manifest />");

      expect(addManifestSnippet(manifestFile, ALL_FEATURES)).toBe(false);
      expect(readFileSync(manifestFile, "utf8")).toBe("<manifest />");
    });
  });
});
