/**
 * The settings `dsn edit` changes, given as flags or in its `--settings`
 * file, through the answers helpers `sentry wizard` uses for `--answers`
 * (`lib/answers-file.ts`).
 *
 * {@link VALUE_SETTINGS} and {@link LOADER_SETTINGS} list every setting
 * once, by id. From them:
 *
 * - Each setting gets a flag named after its id. A value setting takes the
 *   value (`--status disabled`); a Loader Script setting is a yes/no flag,
 *   where `--loader-replay` turns it on and `--no-loader-replay` turns it
 *   off.
 * - `--settings <file>` (`-` reads stdin) sets any of them: a JSON object
 *   keyed by setting id, whose values are what the flags take, such as
 *   `{"status": "disabled", "rate-limit": "1000/3600", "loader-replay": true}`.
 *
 * A flag wins over the file.
 */

import {
  type AnswerSpec,
  type AnswersFileOptions,
  answersFromFlags,
  readAnswersFile,
  yesNoFlags,
} from "../../lib/answers-file.js";
import type { ProjectDsnUpdate } from "../../lib/api/projects.js";
import {
  choiceParser,
  parseFilePath,
  textParser,
} from "../../lib/completion-target.js";
import { ValidationError } from "../../lib/errors.js";
import { omitUndefined } from "../../lib/omit-undefined.js";

/** Values of `status`, named like the alert `edit` commands' `--status`. */
const DSN_STATUSES = ["active", "disabled"] as const;

/**
 * JavaScript SDK versions the Loader Script serves, for completion. Sentry
 * validates the value, and the API schema lists fewer than it accepts.
 */
const LOADER_SDK_VERSIONS = [
  "latest",
  "11.x",
  "10.x",
  "9.x",
  "8.x",
  "7.x",
] as const;

/** Longest rate limit window Sentry accepts, in seconds (one day). */
const MAX_RATE_LIMIT_WINDOW = 86_400;

/** A rate limit to set, or `null` to remove it. */
type RateLimit = { readonly count: number; readonly window: number } | null;

const RATE_LIMIT_RE = /^(\d+)\s*\/\s*(\d+)$/;

/**
 * Parse `<count>/<seconds>`, or `none` to remove the rate limit.
 *
 * @throws {ValidationError} For anything else, or a count or window Sentry
 *   would not apply
 */
const parseRateLimit = textParser((value: string): RateLimit => {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === "none") {
    return null;
  }
  const match = RATE_LIMIT_RE.exec(trimmed);
  const count = Number(match?.[1]);
  const window = Number(match?.[2]);
  if (!match || count < 1) {
    // Sentry saves a zero count but serializes it as no limit
    throw new ValidationError(
      `Invalid rate limit '${value}'. Pass <count>/<seconds>, such as 1000/3600, or none to remove it.`,
      "rate-limit",
    );
  }
  if (window < 1 || window > MAX_RATE_LIMIT_WINDOW) {
    throw new ValidationError(
      `The rate limit window must be from 1 to ${MAX_RATE_LIMIT_WINDOW} seconds (got ${window}).`,
      "rate-limit",
    );
  }
  return { count, window };
});

/**
 * Parse `status`, rejecting anything else, as the file's values skip
 * Stricli's own checks.
 *
 * @throws {ValidationError} For a value other than active or disabled
 */
const parseStatus = choiceParser(DSN_STATUSES, (value) => {
  const status = DSN_STATUSES.find((s) => s === value.trim().toLowerCase());
  if (status === undefined) {
    throw new ValidationError(
      `Invalid status '${value}'. Pass ${DSN_STATUSES.join(" or ")}.`,
      "status",
    );
  }
  return status;
});

/**
 * Parse a key name.
 *
 * @throws {ValidationError} For a blank name
 */
const parseName = textParser((value: string): string => {
  const name = value.trim();
  if (name === "") {
    throw new ValidationError("The key name can't be blank.", "name");
  }
  return name;
});

/** The settings that take a value, in the order `--help` lists them. */
const VALUE_SETTINGS = {
  name: {
    parse: parseName,
    placeholder: "name",
    brief: "New key name (up to 64 characters)",
  },
  status: {
    parse: parseStatus,
    placeholder: "active|disabled",
    brief: "Key status: active accepts events, disabled rejects them",
  },
  "rate-limit": {
    parse: parseRateLimit,
    placeholder: "count/seconds",
    brief:
      "Events accepted per window, such as 1000/3600 (window up to 86400 seconds), or none to remove the limit",
  },
  "loader-sdk-version": {
    parse: choiceParser(LOADER_SDK_VERSIONS),
    placeholder: "version",
    brief:
      "JavaScript SDK version the Loader Script serves, such as latest or 10.x",
  },
} as const;

/** The Loader Script options, each turned on or off, and what it sets. */
const LOADER_SETTINGS = {
  "loader-performance": {
    option: "hasPerformance",
    brief: "Loader Script: tracing (performance monitoring)",
  },
  "loader-replay": {
    option: "hasReplay",
    brief: "Loader Script: Session Replay",
  },
  "loader-debug": {
    option: "hasDebug",
    brief: "Loader Script: debug bundle with SDK logging",
  },
  "loader-feedback": {
    option: "hasFeedback",
    brief: "Loader Script: User Feedback",
  },
  "loader-logs-and-metrics": {
    option: "hasLogsAndMetrics",
    brief: "Loader Script: logs and metrics (SDK 10.0.0 or later)",
  },
} as const;

type ValueSetting = keyof typeof VALUE_SETTINGS;
type LoaderSetting = keyof typeof LOADER_SETTINGS;

const VALUE_IDS = Object.keys(VALUE_SETTINGS) as ValueSetting[];
const LOADER_IDS = Object.keys(LOADER_SETTINGS) as LoaderSetting[];

/** Settings to change; an omitted one stays as it is. */
export type DsnSettings = {
  readonly [Id in ValueSetting]?: ReturnType<
    (typeof VALUE_SETTINGS)[Id]["parse"]
  >;
} & Partial<Record<LoaderSetting, boolean>>;

/** A value setting's flag, which takes the text its `parse` reads. */
type ValueFlag<Id extends ValueSetting> = {
  readonly kind: "parsed";
  readonly parse: (typeof VALUE_SETTINGS)[Id]["parse"];
  readonly placeholder: string;
  readonly optional: true;
  readonly brief: string;
};

/** One flag per setting, named after its id. */
export const DSN_SETTING_FLAGS = {
  ...(Object.fromEntries(
    VALUE_IDS.map((id) => [
      id,
      { kind: "parsed", optional: true, ...VALUE_SETTINGS[id] },
    ]),
  ) as { readonly [Id in ValueSetting]: ValueFlag<Id> }),
  ...yesNoFlags(LOADER_IDS, (id) => LOADER_SETTINGS[id].brief),
};

/** What the `--settings` file may hold: text for a value, or true/false. */
const SETTING_SPECS: Record<string, AnswerSpec> = Object.fromEntries([
  ...VALUE_IDS.map((id) => [id, { answer: "text" }] as const),
  ...LOADER_IDS.map((id) => [id, { answer: "boolean" }] as const),
]);

/** How `dsn edit` names its `--settings` file and setting ids. */
const SETTINGS_FILE: AnswersFileOptions = {
  flag: "settings",
  keyNoun: 'setting, such as {"status": "disabled"}',
  unknownKey: (id) =>
    `Unknown setting '${id}' in the --settings file. Settings: ${[...VALUE_IDS, ...LOADER_IDS].join(", ")}.`,
  answerTo: (id) => `The --settings file's "${id}"`,
};

/** The `--settings` flag. */
export const SETTINGS_FILE_FLAG = {
  kind: "parsed",
  parse: parseFilePath,
  optional: true,
  placeholder: "file",
  brief:
    'JSON file of settings keyed by flag name, such as {"status": "disabled"} ("-" reads standard input)',
} as const;

/** The settings among `flags`, leaving out the flags that are unset. */
export function settingsFromFlags(flags: DsnSettings): DsnSettings {
  return answersFromFlags<ValueSetting | LoaderSetting>(
    [...VALUE_IDS, ...LOADER_IDS],
    flags,
  ) as DsnSettings;
}

/**
 * The settings in the `--settings` file at `path`, or on stdin for `-`,
 * each value read as its flag reads it.
 *
 * @throws {ValidationError} When the file can't be read, isn't a JSON
 *   object of known settings, or has a value the setting's flag rejects
 */
export async function readDsnSettingsFile(
  path: string,
  stdin: NodeJS.ReadStream,
): Promise<DsnSettings> {
  const answers = await readAnswersFile(
    path,
    stdin,
    SETTING_SPECS,
    SETTINGS_FILE,
  );
  return Object.fromEntries(
    Object.entries(answers).map(([id, value]) =>
      Object.hasOwn(VALUE_SETTINGS, id)
        ? [id, VALUE_SETTINGS[id as ValueSetting].parse(value as string)]
        : [id, value],
    ),
  ) as DsnSettings;
}

/**
 * The API update for `settings`.
 *
 * @throws {ValidationError} When no setting is given
 */
export function toDsnUpdate(settings: DsnSettings): ProjectDsnUpdate {
  // Sentry merges these into the key's current Loader Script options
  const loader = Object.fromEntries(
    LOADER_IDS.flatMap((id) =>
      settings[id] === undefined
        ? []
        : [[LOADER_SETTINGS[id].option, settings[id]]],
    ),
  );
  const rateLimit = settings["rate-limit"];
  const status = settings.status;
  const update: ProjectDsnUpdate = omitUndefined({
    name: settings.name,
    isActive: status === undefined ? undefined : status === "active",
    // Sentry removes the limit when either field is null
    rateLimit: rateLimit === null ? { count: null, window: null } : rateLimit,
    browserSdkVersion: settings["loader-sdk-version"] as
      | ProjectDsnUpdate["browserSdkVersion"]
      | undefined,
    dynamicSdkLoaderOptions:
      Object.keys(loader).length > 0 ? loader : undefined,
  });
  if (Object.keys(update).length === 0) {
    throw new ValidationError(
      "Pass at least one setting to change, as a flag such as --name, --status, --rate-limit, or --[no-]loader-replay, or in a --settings file.",
    );
  }
  return update;
}
