import { inlineCode } from "@sentry/toolkit-core/markdown";
import type { Project, UsageByOutcome } from "../api-client/types";
import { type SideQuestDataset, getSetupDocs } from "./search-side-quests";
import {
  type SideQuest,
  type SideQuestCandidate,
  type SideQuestDetector,
  buildSideQuests,
} from "./side-quests";
import type { ToolSession } from "./tool-helpers/tool-call-formatting";

/**
 * The side quests for a search that found nothing in a project that has sent
 * the data before: none of it reached Sentry's storage in the last 24 hours.
 */
export interface MissingDataInput {
  dataset: SideQuestDataset;
  organizationSlug: string;
  project: Project;
  /** The project's data of this type from the last 24 hours. */
  usage: UsageByOutcome;
}

/**
 * Analytics query these ids as span attributes and metric tags, so renaming
 * one breaks dashboards.
 */
export const MISSING_DATA_SIDE_QUEST_IDS = {
  logs: { dropped: "logs_dropped", notArriving: "logs_not_arriving" },
  spans: { dropped: "spans_dropped", notArriving: "spans_not_arriving" },
} as const;

const QUOTA_REASON = /(?:^|_)usage_exceeded$/;

function summarize(usage: UsageByOutcome) {
  const total = (rows: UsageByOutcome) =>
    rows.reduce((sum, { quantity }) => sum + quantity, 0);
  const byVolume = usage
    .filter(({ quantity }) => quantity > 0)
    .sort((a, b) => b.quantity - a.quantity);
  return {
    accepted: total(byVolume.filter(({ outcome }) => outcome === "accepted")),
    // The SDK discards these before sending them.
    discarded: byVolume.filter(({ outcome }) => outcome === "client_discard"),
    dropped: byVolume.filter(
      ({ outcome }) => outcome !== "accepted" && outcome !== "client_discard",
    ),
  };
}

function describeDropReason(reason: string, dataset: SideQuestDataset) {
  if (!QUOTA_REASON.test(reason)) {
    return {
      cause: reason && `, mostly for the reason ${inlineCode(reason)}`,
      fix: "Tell the user.",
    };
  }
  const owner = reason.startsWith("project_quota_")
    ? "project"
    : "organization";
  const quota = dataset === "logs" ? "logs" : "tracing";
  return {
    cause: ` because the ${owner} used up its ${quota} quota`,
    fix: `Tell the user. Sentry keeps dropping new ${dataset} until the quota is raised or resets.`,
  };
}

function detectDropped({
  dataset,
  organizationSlug,
  project,
  usage,
}: MissingDataInput): SideQuestCandidate | null {
  const { accepted, dropped } = summarize(usage);
  const [top] = dropped;
  if (accepted > 0 || !top) {
    return null;
  }
  const { cause, fix } = describeDropReason(top.reason, dataset);
  return {
    rank: 0,
    id: MISSING_DATA_SIDE_QUEST_IDS[dataset].dropped,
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

function detectNotArriving({
  dataset,
  project,
  usage,
}: MissingDataInput): SideQuestCandidate | null {
  const { accepted, dropped, discarded } = summarize(usage);
  if (accepted > 0 || dropped.length > 0) {
    return null;
  }
  const [top] = discarded;
  return {
    rank: 0,
    id: MISSING_DATA_SIDE_QUEST_IDS[dataset].notArriving,
    tip: [
      `This project has sent ${dataset} before, but Sentry received none in the last 24 hours.`,
      top?.reason &&
        `The SDK discarded some before sending them, mostly for the reason ${inlineCode(top.reason)}.`,
      `Tell the user. If they expect recent ${dataset}, check that the app is running and that its Sentry setup still sends ${dataset}.`,
    ]
      .filter(Boolean)
      .join(" "),
    docs: getSetupDocs(project.platform ?? "", dataset),
  };
}

const DETECTORS: readonly SideQuestDetector<MissingDataInput>[] = [
  detectDropped,
  detectNotArriving,
];

export function buildMissingDataSideQuests(
  input: MissingDataInput,
  session: ToolSession,
): SideQuest[] | undefined {
  return buildSideQuests(input, DETECTORS, session);
}
