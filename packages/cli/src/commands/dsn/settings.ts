/**
 * The settings `dsn edit` changes, given as flags or in its `--settings`
 * file.
 *
 * {@link DSN_SETTINGS} lists every setting once, by id. From it:
 *
 * - Each setting gets a flag named after its id. A value setting takes the
 *   value (`--status disabled`); a yes/no setting is a boolean flag, where
 *   `--loader-replay` turns it on and `--no-loader-replay` turns it off.
 * - `--settings <file>` (`-` reads stdin) sets any of them: a JSON object
 *   keyed by setting id, whose values are what the flags take, such as
 *   `{"status": "disabled", "rate-limit": "1000/3600", "loader-replay": true}`.
 *
 * A flag wins over the file, as with the wizard's `--answers`.
 */

import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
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

/**
 * Every `dsn edit` setting, in the order `--help` lists them. A value
 * setting has a `parse`; a yes/no setting turns a Loader Script option on
 * or off.
 */
const DSN_SETTINGS = {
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

type SettingId = keyof typeof DSN_SETTINGS;

/** The settings that take a value, and the type each parses to. */
type ValueSettings = {
  readonly [
    Id in SettingId as (typeof DSN_SETTINGS)[Id] extends {
      readonly parse: unknown;
    }
      ? Id
      : never
  ]: (typeof DSN_SETTINGS)[Id] extends {
    readonly parse: (value: string) => infer T;
  }
    ? T
    : never;
};

/** The yes/no settings. */
type LoaderSetting = Exclude<SettingId, keyof ValueSettings>;

/** Settings to change; an omitted one stays as it is. */
export type DsnSettings = Partial<ValueSettings> &
  Partial<Record<LoaderSetting, boolean>>;

/** Ids of every setting, for messages. */
const SETTING_IDS = Object.keys(DSN_SETTINGS) as SettingId[];

function isValueSetting(id: SettingId): id is keyof ValueSettings {
  return "parse" in DSN_SETTINGS[id];
}

/** One flag per setting, named after its id. */
export const DSN_SETTING_FLAGS = Object.fromEntries(
  SETTING_IDS.map((id) => {
    const spec = DSN_SETTINGS[id];
    return [
      id,
      "parse" in spec
        ? {
            kind: "parsed",
            parse: spec.parse,
            placeholder: spec.placeholder,
            optional: true,
            brief: spec.brief,
          }
        : { kind: "boolean", optional: true, brief: spec.brief },
    ];
  }),
) as {
  readonly [Id in keyof ValueSettings]: {
    readonly kind: "parsed";
    readonly parse: (value: string) => ValueSettings[Id];
    readonly placeholder: string;
    readonly optional: true;
    readonly brief: string;
  };
} & Readonly<
  Record<
    LoaderSetting,
    {
      readonly kind: "boolean";
      readonly optional: true;
      readonly brief: string;
    }
  >
>;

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
export function settingsFromFlags(
  flags: Readonly<Record<string, unknown>>,
): DsnSettings {
  return Object.fromEntries(
    SETTING_IDS.flatMap((id) =>
      flags[id] === undefined ? [] : [[id, flags[id]]],
    ),
  ) as DsnSettings;
}

/**
 * Parse a `--settings` file: a JSON object keyed by setting id.
 *
 * @throws {ValidationError} For text that isn't a JSON object, an unknown
 *   setting, or a value the setting's flag would not take
 */
export function parseDsnSettings(content: string): DsnSettings {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new ValidationError(
      `The --settings file is not valid JSON: ${(error as Error).message}`,
      "settings",
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError(
      'The --settings file must hold a JSON object keyed by setting, such as {"status": "disabled"}.',
      "settings",
    );
  }
  const settings: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (!(id in DSN_SETTINGS)) {
      throw new ValidationError(
        `Unknown setting '${id}' in the --settings file. Settings: ${SETTING_IDS.join(", ")}.`,
        "settings",
      );
    }
    const settingId = id as SettingId;
    if (isValueSetting(settingId)) {
      if (typeof value !== "string") {
        throw new ValidationError(
          `The --settings file's '${id}' must be a string, as --${id} takes it.`,
          "settings",
        );
      }
      settings[id] = DSN_SETTINGS[settingId].parse(value);
    } else {
      if (typeof value !== "boolean") {
        throw new ValidationError(
          `The --settings file's '${id}' must be true or false.`,
          "settings",
        );
      }
      settings[id] = value;
    }
  }
  return settings;
}

/**
 * The settings in the `--settings` file at `path`, or on stdin for `-`.
 *
 * @throws {ValidationError} When the file can't be read or parsed
 */
export async function readDsnSettingsFile(
  path: string,
  stdin: NodeJS.ReadStream,
): Promise<DsnSettings> {
  let content: string;
  try {
    content = path === "-" ? await text(stdin) : await readFile(path, "utf-8");
  } catch (error) {
    throw new ValidationError(
      `Could not read the --settings file ${path}: ${(error as Error).message}`,
      "settings",
    );
  }
  return parseDsnSettings(content);
}

/**
 * The API update for `settings`.
 *
 * @throws {ValidationError} When no setting is given
 */
export function toDsnUpdate(settings: DsnSettings): ProjectDsnUpdate {
  // Sentry merges these into the key's current Loader Script options
  const loader = Object.fromEntries(
    SETTING_IDS.flatMap((id) => {
      const spec = DSN_SETTINGS[id];
      const value = settings[id as LoaderSetting];
      return "option" in spec && value !== undefined
        ? [[spec.option, value]]
        : [];
    }),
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
