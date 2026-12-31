import { inlineCode } from "@sentry/toolkit-core/markdown";
import type { Project, UsageByOutcome } from "../api-client/types";
import {
  type SideQuest,
  type SideQuestCandidate,
  type SideQuestDetector,
  type SideQuestSession,
  MAX_DETAILS,
  buildSideQuests,
  recordHeldOutSideQuests,
} from "./side-quests";

/**
 * The side quests for a search that found nothing: setup that would give
 * future searches something to find.
 */
export interface SearchSideQuestInput {
  dataset: SideQuestDataset;
  /** The searched projects. */
  projects: Project[];
  /** Whether the search covered more projects than `projects` lists. */
  hasMore: boolean;
}

/**
 * The ids of the search side quests. Analytics query them as span attributes
 * and metric tags, so renaming one breaks dashboards.
 */
export const SEARCH_SIDE_QUEST_IDS = {
  logsNeverSent: "logs_never_sent",
  logsMissingInProjects: "logs_missing_in_projects",
  spansNeverSent: "spans_never_sent",
  spansMissingInProjects: "spans_missing_in_projects",
  logsNotStored: "logs_not_stored",
  spansNotStored: "spans_not_stored",
} as const;

interface SetupSteps {
  logs: string;
  spans?: string;
}

const CONSOLE_LOGS =
  "Add `Sentry.consoleLoggingIntegration()` to `integrations` in `Sentry.init` to send the app's console logs (SDK versions before 10.71 also need `enableLogs: true`).";

const BROWSER_JS: SetupSteps = {
  logs: CONSOLE_LOGS,
  spans:
    "Add `Sentry.browserTracingIntegration()` and set `tracesSampleRate` in `Sentry.init`.",
};

/**
 * Setup steps by project platform. `python-django` falls back to `python`.
 * Platforms with no entry get the offer and docs link without a step.
 */
const STEPS_BY_PLATFORM: ReadonlyMap<string, SetupSteps | null> = new Map([
  ["javascript", BROWSER_JS],
  ["javascript-angular", BROWSER_JS],
  ["javascript-react", BROWSER_JS],
  ["javascript-solid", BROWSER_JS],
  ["javascript-svelte", BROWSER_JS],
  ["javascript-vue", BROWSER_JS],
  [
    "javascript-nextjs",
    {
      logs: CONSOLE_LOGS,
      spans: "Set `tracesSampleRate` in each `Sentry.init`.",
    },
  ],
  [
    "node",
    {
      logs: CONSOLE_LOGS,
      spans: "Set `tracesSampleRate` in `Sentry.init`.",
    },
  ],
  // These set options outside `Sentry.init`.
  ["node-awslambda", null],
  ["node-hono", null],
  ["node-cloudflare-pages", null],
  ["node-cloudflare-workers", null],
  [
    "python",
    {
      logs: "Add `LoggingIntegration()` to `integrations` in `sentry_sdk.init` to send what the app logs (SDK 2.x: set `enable_logs=True` instead).",
      spans: "Set `traces_sample_rate` in `sentry_sdk.init`.",
    },
  ],
  [
    "php-laravel",
    {
      logs: "Add `sentry_logs` to `LOG_STACK` to send what the app logs with `Log` (`sentry/sentry` versions before 4.31 also need `SENTRY_ENABLE_LOGS=true`).",
      spans: "Set `SENTRY_TRACES_SAMPLE_RATE`.",
    },
  ],
]);

/** Docs paths that have both a logs and a tracing page, by project platform. */
const DOCS_BY_PLATFORM: ReadonlyMap<string, string> = new Map([
  ["android", "android"],
  ["apple", "apple"],
  ["bun", "javascript/guides/bun"],
  ["dart", "dart"],
  ["deno", "javascript/guides/deno"],
  ["dotnet", "dotnet"],
  ["elixir", "elixir"],
  ["flutter", "dart/guides/flutter"],
  ["go", "go"],
  ["java", "java"],
  ["java-spring-boot", "java/guides/spring-boot"],
  ["javascript", "javascript"],
  ["javascript-angular", "javascript/guides/angular"],
  ["javascript-astro", "javascript/guides/astro"],
  ["javascript-nextjs", "javascript/guides/nextjs"],
  ["javascript-nuxt", "javascript/guides/nuxt"],
  ["javascript-react", "javascript/guides/react"],
  ["javascript-react-router", "javascript/guides/react-router"],
  ["javascript-remix", "javascript/guides/remix"],
  ["javascript-solid", "javascript/guides/solid"],
  ["javascript-solidstart", "javascript/guides/solidstart"],
  ["javascript-svelte", "javascript/guides/svelte"],
  ["javascript-sveltekit", "javascript/guides/sveltekit"],
  ["javascript-tanstackstart-react", "javascript/guides/tanstackstart-react"],
  ["javascript-vue", "javascript/guides/vue"],
  ["native", "native"],
  ["node", "javascript/guides/node"],
  ["node-cloudflare-pages", "javascript/guides/cloudflare"],
  ["node-cloudflare-workers", "javascript/guides/cloudflare"],
  ["php", "php"],
  ["php-laravel", "php/guides/laravel"],
  ["php-symfony", "php/guides/symfony"],
  ["python", "python"],
  ["react-native", "react-native"],
  ["ruby", "ruby"],
  ["ruby-rails", "ruby/guides/rails"],
  ["unity", "unity"],
  ["unreal", "unreal"],
]);

function getSteps(platform: string): SetupSteps | null {
  const steps = STEPS_BY_PLATFORM.get(platform);
  if (steps !== undefined) {
    return steps;
  }
  const [family = ""] = platform.split("-");
  // Other JavaScript frameworks each set up tracing their own way.
  return family === "javascript"
    ? { logs: CONSOLE_LOGS }
    : (STEPS_BY_PLATFORM.get(family) ?? null);
}

export function getPlatformDocs(
  platform: string,
  page: string,
): string | undefined {
  const [family = ""] = platform.split("-");
  const path = DOCS_BY_PLATFORM.get(platform) ?? DOCS_BY_PLATFORM.get(family);
  return path && `https://docs.sentry.io/platforms/${path}/${page}/`;
}

const PRODUCTS = {
  logs: {
    flag: "hasLogs",
    page: "logs",
    docs: "https://docs.sentry.io/product/logs/getting-started/",
    neverSentId: SEARCH_SIDE_QUEST_IDS.logsNeverSent,
    someProjectsId: SEARCH_SIDE_QUEST_IDS.logsMissingInProjects,
    notStoredId: SEARCH_SIDE_QUEST_IDS.logsNotStored,
    quota: "logs",
    data: "logs",
    search: "log search",
    offer: "send the app's logs to Sentry",
    why: "Sentry links logs to errors, and logs have their own included quota.",
  },
  spans: {
    flag: "firstTransactionEvent",
    page: "tracing",
    docs: "https://docs.sentry.io/concepts/key-terms/tracing/",
    neverSentId: SEARCH_SIDE_QUEST_IDS.spansNeverSent,
    someProjectsId: SEARCH_SIDE_QUEST_IDS.spansMissingInProjects,
    notStoredId: SEARCH_SIDE_QUEST_IDS.spansNotStored,
    quota: "tracing",
    data: "spans",
    search: "trace search",
    offer: "turn on tracing",
    why: "Sentry links traces to errors, and tracing has its own included quota.",
  },
} as const;

export type SideQuestDataset = keyof typeof PRODUCTS;

/** The platform's setup step, if known, and why the data is worth sending. */
export function getSetupSentences(
  platform: string,
  dataset: SideQuestDataset,
): string[] {
  const step = getSteps(platform)?.[dataset];
  return [...(step ? [step] : []), PRODUCTS[dataset].why];
}

export function getSetupDocs(
  platform: string,
  dataset: SideQuestDataset,
): string {
  const { page, docs } = PRODUCTS[dataset];
  return getPlatformDocs(platform, page) ?? docs;
}

/** Whether the project has ever sent the data. Undefined when unknown. */
export function hasSentData(
  project: Project,
  dataset: SideQuestDataset,
): boolean | undefined {
  return project[PRODUCTS[dataset].flag] ?? undefined;
}

export function hasSearchSideQuests(
  dataset: string,
): dataset is SideQuestDataset {
  return Object.hasOwn(PRODUCTS, dataset);
}

function getNeverSent({ dataset, projects }: SearchSideQuestInput): Project[] {
  // Only an explicit false means never; older Sentry versions omit the flag.
  return projects.filter((project) => hasSentData(project, dataset) === false);
}

/** Whether no searched project has ever sent the data, so no query can match. */
function isDataNeverSent(input: SearchSideQuestInput): boolean {
  return (
    !input.hasMore &&
    input.projects.length > 0 &&
    getNeverSent(input).length === input.projects.length
  );
}

/** Offers setup when no searched project has ever sent the data. */
function detectNeverSent(
  input: SearchSideQuestInput,
): SideQuestCandidate | null {
  if (!isDataNeverSent(input)) {
    return null;
  }
  const { dataset, projects } = input;
  const product = PRODUCTS[dataset];
  const [only] = projects.length === 1 ? projects : [];
  const platform = only?.platform ?? "";
  return {
    rank: 0,
    id: product.neverSentId,
    projectIds: projects.map(({ id }) => String(id)),
    tip: [
      `${only ? "This project has never" : "No project in this organization has ever"} sent ${product.data} to Sentry, so no ${product.search} can match.`,
      `Tell the user, and offer to ${product.offer}.`,
      ...getSetupSentences(platform, dataset),
    ].join(" "),
    docs: getSetupDocs(platform, dataset),
  };
}

/** Points out the projects an all-projects search can't cover. */
function detectMissingInProjects(
  input: SearchSideQuestInput,
): SideQuestCandidate | null {
  const neverSent = getNeverSent(input);
  // With more projects than the tip can name, some nearly always lack the data.
  if (
    input.hasMore ||
    neverSent.length === 0 ||
    neverSent.length > MAX_DETAILS ||
    isDataNeverSent(input)
  ) {
    return null;
  }
  const product = PRODUCTS[input.dataset];
  return {
    rank: 0,
    id: product.someProjectsId,
    projectIds: neverSent.map(({ id }) => String(id)),
    tip: `These projects have never sent ${product.data} to Sentry, so this search can't cover them. If you're investigating one of them, tell the user, and offer to ${product.offer}. ${product.why}`,
    docs: product.docs,
    details: neverSent.map(({ slug, platform }) => {
      const docs = getPlatformDocs(platform ?? "", product.page);
      return `${inlineCode(slug)}${docs ? `: ${docs}` : ""}`;
    }),
  };
}

/** A project that has sent the data before, and what happened to it lately. */
export interface NotStoredInput {
  dataset: SideQuestDataset;
  organizationSlug: string;
  project: Project;
  /** The project's data of this type from the last 24 hours. */
  usage: UsageByOutcome;
}

function describeDrop(reason: string, dataset: SideQuestDataset) {
  if (!/(?:^|_)usage_exceeded$/.test(reason)) {
    return {
      cause: reason && `, mostly for the reason ${inlineCode(reason)}`,
      fix: "Tell the user.",
    };
  }
  const owner = reason.startsWith("project_quota_")
    ? "project"
    : "organization";
  return {
    cause: ` because the ${owner} used up its ${PRODUCTS[dataset].quota} quota`,
    fix: `Tell the user. Sentry keeps dropping new ${dataset} until the quota is raised or resets.`,
  };
}

/** Says why none of the data was stored in the last 24 hours. */
function detectNotStored({
  dataset,
  organizationSlug,
  project,
  usage,
}: NotStoredInput): SideQuestCandidate | null {
  if (usage.some((row) => row.outcome === "accepted" && row.quantity > 0)) {
    return null;
  }
  // The SDK discards some data before sending it, which Sentry doesn't drop.
  const [drop] = usage
    .filter(
      ({ outcome, quantity }) =>
        quantity > 0 && outcome !== "accepted" && outcome !== "client_discard",
    )
    .sort((a, b) => b.quantity - a.quantity);
  const id = PRODUCTS[dataset].notStoredId;
  const projectIds = [String(project.id)];
  if (!drop) {
    return {
      rank: 0,
      id,
      projectIds,
      projectIdsOnSpanOnly: true,
      tip: `This project has sent ${dataset} before, but Sentry received none in the last 24 hours. Tell the user. If they expect recent ${dataset}, check that the app is running and that its Sentry setup still sends ${dataset}.`,
      docs: getSetupDocs(project.platform ?? "", dataset),
    };
  }
  const { cause, fix } = describeDrop(drop.reason, dataset);
  return {
    rank: 0,
    id,
    projectIds,
    projectIdsOnSpanOnly: true,
    tip: `Sentry dropped all the ${dataset} this project sent in the last 24 hours${cause}, so no search can find ${dataset} from that time. ${fix}`,
    next: [
      {
        tool: "find_dropped_events",
        args: {
          organizationSlug,
          projectSlug: project.slug,
          dataset,
          statsPeriod: "24h",
        },
      },
    ],
    docs: "https://docs.sentry.io/pricing/quotas/",
  };
}

/** The side quests for an empty search of a project that has sent the data. */
export async function buildNotStoredSideQuests(
  input: NotStoredInput,
  session: SideQuestSession,
): Promise<SideQuest[] | undefined> {
  return await buildSideQuests(input, [detectNotStored], session);
}

const DETECTORS: readonly SideQuestDetector<SearchSideQuestInput>[] = [
  detectNeverSent,
  detectMissingInProjects,
];

// Random, so the split doesn't line up with other experiments. All side quest
// experiments share it, so an organization gets all of them or none.
const SPLIT_SEED = "0ca945747e721eac";

/**
 * Whether the organization is in the half that doesn't get these side quests,
 * so we can measure whether they lead to setup. Analytics repeat this hash to
 * split organizations, so changing it breaks the comparison:
 * `mod(to_code_points(sha256(concat('0ca945747e721eac:', lower(slug))))[offset(0)], 2) = 1`
 */
export async function isHeldOut(organizationSlug: string): Promise<boolean> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${SPLIT_SEED}:${organizationSlug.toLowerCase()}`),
  );
  const [firstByte = 0] = new Uint8Array(digest);
  return firstByte % 2 === 1;
}

export interface SearchSideQuests {
  sideQuests?: SideQuest[] | undefined;
  /** Whether no other query can match, so suggesting one is pointless. */
  cannotMatch: boolean;
}

/** The side quests for a search that found nothing. */
export async function buildSearchSideQuests(
  input: SearchSideQuestInput,
  organizationSlug: string,
  session: SideQuestSession,
): Promise<SearchSideQuests> {
  if (await isHeldOut(organizationSlug)) {
    recordHeldOutSideQuests(input, DETECTORS);
    return { cannotMatch: false };
  }
  return {
    sideQuests: await buildSideQuests(input, DETECTORS, session),
    cannotMatch: isDataNeverSent(input),
  };
}
