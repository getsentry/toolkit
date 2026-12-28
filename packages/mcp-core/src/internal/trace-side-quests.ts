import { inlineCode } from "@sentry/toolkit-core/markdown";
import type { Project } from "../api-client/types";
import {
  getPlatformDocs,
  getSetupDocs,
  getSetupSentences,
  hasSentData,
  isHeldOut,
} from "./search-side-quests";
import {
  type SideQuest,
  type SideQuestCandidate,
  type SideQuestDetector,
  type SideQuestSession,
  buildSideQuests,
  recordHeldOutSideQuests,
} from "./side-quests";

/** Analytics query this id as a span attribute and metric tag, so renaming it breaks dashboards. */
export const TRACE_SIDE_QUEST_IDS = {
  traceSpansNeverSent: "trace_spans_never_sent",
} as const;

export interface TraceSideQuestInput {
  /** The projects of the errors in a trace that has no spans. */
  projects: Project[];
}

function detectSpansNeverSent({
  projects,
}: TraceSideQuestInput): SideQuestCandidate | null {
  // Only an explicit false means never; older Sentry versions omit the flag.
  if (
    projects.length === 0 ||
    projects.some((project) => hasSentData(project, "spans") !== false)
  ) {
    return null;
  }
  const [only] = projects.length === 1 ? projects : [];
  const platform = only?.platform ?? "";
  return {
    rank: 0,
    id: TRACE_SIDE_QUEST_IDS.traceSpansNeverSent,
    projectIds: projects.map(({ id }) => String(id)),
    tip: [
      `${only ? `Project ${inlineCode(only.slug)} has` : "These projects have"} never sent spans to Sentry, so this trace has no spans.`,
      "To see the requests and calls around an error, turn on tracing.",
      ...getSetupSentences(platform, "spans"),
    ].join(" "),
    docs: getSetupDocs(platform, "spans"),
    details: only
      ? undefined
      : projects.map(({ slug, platform: projectPlatform }) => {
          const docs = getPlatformDocs(projectPlatform ?? "", "tracing");
          return `${inlineCode(slug)}${docs ? `: ${docs}` : ""}`;
        }),
  };
}

const DETECTORS: readonly SideQuestDetector<TraceSideQuestInput>[] = [
  detectSpansNeverSent,
];

/** The side quests for a trace that has errors but no spans. */
export async function buildTraceSideQuests(
  input: TraceSideQuestInput,
  organizationSlug: string,
  session: SideQuestSession,
): Promise<SideQuest[] | undefined> {
  if (await isHeldOut(organizationSlug)) {
    recordHeldOutSideQuests(input, DETECTORS);
    return undefined;
  }
  return await buildSideQuests(input, DETECTORS, session);
}
