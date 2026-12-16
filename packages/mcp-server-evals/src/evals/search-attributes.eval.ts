import searchAttributes, {
  type SearchAttributesOutput,
} from "@sentry/mcp-core/tools/search-attributes";
import type { ServerContext } from "@sentry/mcp-core/types";
import { mswServer, organizationFixture } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { describeEval } from "vitest-evals/legacy";
import { z } from "zod";
import { FIXTURES } from "./utils";
import { StructuredOutputScorer } from "./utils/structuredOutputScorer";
import "../setup-env";

// These run the whole search_attributes tool: the attributes fetch, the
// cut-off check, the hint searches, the shortlist agent, the best match's
// details call, and the structured output.
const context: ServerContext = {
  accessToken: "mocked-access-token",
  sentryHost: "sentry.io",
  constraints: { organizationSlug: null, projectSlug: null },
};

async function searchDatasetAttributes(
  query: string | undefined,
  dataset: string,
  projectSlug: string | null = FIXTURES.projectSlug,
): Promise<SearchAttributesOutput> {
  const result = await searchAttributes.handler(
    z.object(searchAttributes.inputSchema).parse({
      organizationSlug: FIXTURES.organizationSlug,
      projectSlug,
      dataset,
      query,
    }),
    context,
  );
  return result.structuredContent;
}

/** The details calls need the org's attribute-management feature. */
const attributeManagementOrganization = http.get(
  `https://sentry.io/api/0/organizations/${FIXTURES.organizationSlug}/`,
  () =>
    HttpResponse.json({
      ...organizationFixture,
      features: ["attribute-management"],
    }),
);

const DETAILS_UNAVAILABLE_NOTE =
  "Some additional attribute details are unavailable.";
const PROJECT_SLUG_NOTE =
  "Pass `projectSlug` to also look up additional details for the best match.";

/** The fields the expectations below check. */
function summarize(output: SearchAttributesOutput) {
  const attributeKeys = output.attributes.map(({ key }) => key);
  return {
    result: JSON.stringify({
      resultType: output.resultType,
      best: output.best?.key ?? null,
      bestReplacementKey: output.best?.replacementKey ?? null,
      bestChangelog: output.best?.changelog ?? null,
      bestLastSeen: output.best?.lastSeen ?? null,
      detailsNote:
        output.notes.find(
          (note) =>
            note === DETAILS_UNAVAILABLE_NOTE || note === PROJECT_SLUG_NOTE,
        ) ?? null,
      // The listed attributes, or the candidates other than best.
      allAttributeKeys: attributeKeys,
      matchedKeys: output.best
        ? [output.best.key, ...attributeKeys]
        : attributeKeys,
    }),
  };
}

const matchesAll = (wanted: string[]) => (keys: string[]) =>
  wanted.every((key) => keys.includes(key));

// With no query, the tool lists every attribute and suggests a query. The
// input is the dataset.
describeEval("search-attributes-list", {
  data: async () => [
    {
      input: "spans",
      expected: {
        resultType: "list",
        best: null,
        allAttributeKeys: (keys: string[]) => keys.length === 41,
      },
    },
    {
      input: "logs",
      expected: {
        resultType: "list",
        best: null,
        allAttributeKeys: (keys: string[]) => keys.length === 23,
      },
    },
    {
      input: "metrics",
      expected: {
        resultType: "list",
        best: null,
        allAttributeKeys: (keys: string[]) => keys.length === 15,
      },
    },
  ],
  task: async (input) => {
    const output = await searchDatasetAttributes(undefined, input);
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

describeEval("search-attributes-spans", {
  data: async () => [
    {
      // The list is short enough that no hints are needed.
      input: "Which city was the user in?",
      expected: { best: "geo.city" },
    },
    {
      // None of the span attribute mocks holds this.
      input: "Which payment provider handled the charge?",
      expected: { best: null, allAttributeKeys: [] },
    },
    {
      // A group of HTTP attributes.
      input: "Which attributes are related to HTTP requests?",
      expected: {
        resultType: "matches",
        matchedKeys: matchesAll([
          "http.request.method",
          "http.status_code",
          "http.url",
        ]),
      },
    },
    {
      // Similar descriptions: kiosk.firmware_revision is downloaded but not
      // installed yet.
      input: "Which firmware is installed on the kiosk right now?",
      expected: { best: "kiosk.firmware" },
    },
    {
      // No descriptions: user.id, user.email, and user.username only have
      // their names.
      input: "Which attribute has the user's numeric account ID?",
      expected: { best: "user.id" },
    },
    {
      // http.method is deprecated in favor of http.request.method, and both
      // are listed. Asking about the old one returns the deprecated key, and
      // its details add the changelog entry for the deprecation and when it
      // was last seen.
      input: "Are we still sending the old, deprecated HTTP method attribute?",
      expected: {
        best: "http.method",
        bestReplacementKey: "http.request.method",
        bestChangelog: (changelog: { description?: string }[] | null) =>
          changelog?.[0]?.description ===
          "Deprecated in favor of http.request.method.",
        bestLastSeen: "2025-07-15T09:30:00+00:00",
        detailsNote: null,
      },
    },
  ],
  beforeEach: () => mswServer.use(attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "spans");
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

// The details call needs a project, so without one the best match only has
// what the attributes list gives, and a note says how to get the rest.
describeEval("search-attributes-spans-no-project", {
  data: async () => [
    {
      // The replacement key comes from the list. The changelog and when the
      // key was last seen would come from the details call.
      input: "Are we still sending the old, deprecated HTTP method attribute?",
      expected: {
        best: "http.method",
        bestReplacementKey: "http.request.method",
        bestChangelog: [],
        bestLastSeen: null,
        detailsNote: PROJECT_SLUG_NOTE,
      },
    },
    {
      // No best match means nothing to look up, so there's no note.
      input: "Which payment provider handled the charge?",
      expected: { best: null, allAttributeKeys: [], detailsNote: null },
    },
  ],
  beforeEach: () => mswServer.use(attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "spans", null);
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

describeEval("search-attributes-logs", {
  data: async () => [
    {
      // The list is short enough that no hints are needed.
      input: "Which trace was the log emitted in?",
      expected: { best: "trace" },
    },
    {
      // No log attribute holds this.
      input: "Where is customer satisfaction stored?",
      expected: { best: null, allAttributeKeys: [] },
    },
    {
      // A group of attributes.
      input: "Which attributes describe how severe the log is?",
      expected: {
        resultType: "matches",
        matchedKeys: matchesAll(["severity", "severity_number"]),
      },
    },
    {
      // Similar descriptions: worker.queue_wait_time is the configured
      // maximum, not the actual wait.
      input:
        "How long did jobs wait in the queue before a worker picked them up?",
      expected: { best: "worker.queue_wait" },
    },
    {
      // No descriptions: custom.service, custom.component, logger, and module
      // only have their names.
      input: "Which service wrote the log?",
      expected: { best: "custom.service" },
    },
    {
      // custom.job_id is stored as a string and as a number, under the keys
      // custom.job_id and tags[custom.job_id,number]. They're separate
      // attributes with no descriptions, so both come back and neither is
      // best.
      input: "custom.job_id",
      expected: {
        best: null,
        matchedKeys: matchesAll([
          "custom.job_id",
          "tags[custom.job_id,number]",
        ]),
      },
    },
    {
      // The same, asked in plain English
      input: "Which attribute holds the job's ID?",
      expected: {
        best: null,
        matchedKeys: matchesAll([
          "custom.job_id",
          "tags[custom.job_id,number]",
        ]),
      },
    },
    {
      // Naming the type picks that one
      input: "the numeric custom.job_id",
      expected: { best: "tags[custom.job_id,number]" },
    },
    {
      input: "custom.job_id, the string one",
      expected: { best: "custom.job_id" },
    },
  ],
  beforeEach: () => mswServer.use(attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "logs");
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

describeEval("search-attributes-metrics", {
  data: async () => [
    {
      // The list is short enough that no hints are needed.
      input: "What unit is the metric value in?",
      expected: { best: "metric.unit" },
    },
    {
      // No metric attribute holds this.
      input: "Which browser was the user on?",
      expected: { best: null, allAttributeKeys: [] },
    },
    {
      // A group of attributes.
      input: "Which attributes describe the metric itself?",
      expected: {
        resultType: "matches",
        matchedKeys: matchesAll(["metric.name", "metric.type", "metric.unit"]),
      },
    },
    {
      // Similar descriptions: fleet.deployment_region is where the server
      // moves next.
      input: "Which region is the server running in right now?",
      expected: { best: "fleet.region" },
    },
    {
      // No descriptions: payload_size, retry.count, and retry.delay_ms only
      // have their names.
      input: "How many times was the request retried?",
      expected: { best: "retry.count" },
    },
  ],
  beforeEach: () => mswServer.use(attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "metrics");
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

const ATTRIBUTES_URL = `https://sentry.io/api/0/organizations/${FIXTURES.organizationSlug}/trace-items/attributes/`;
const ENDPOINT_KEY_CAP = 1000;

function userAttribute(key: string) {
  return {
    key,
    name: key,
    attributeType: "string",
    attributeSource: { source_type: "user" },
  };
}

// the key each dataset's large-org case looks for is past the cut.
const LARGE_ORG_ATTRIBUTES = [
  ...Array.from({ length: ENDPOINT_KEY_CAP }, (_, i) =>
    userAttribute(`app.feature_${String(i).padStart(4, "0")}`),
  ),
  userAttribute("deployment.color"),
  userAttribute("job.queue_name"),
  userAttribute("payment.processor"),
];

/**
 * Behaves like the real endpoint: the substring filter runs over every key
 * before the per-type cap, so only a substring search reaches keys past it.
 */
const largeOrgAttributes = http.get(ATTRIBUTES_URL, ({ request }) => {
  const substring = new URL(request.url).searchParams.get("substringMatch");
  const matching = substring
    ? LARGE_ORG_ATTRIBUTES.filter(({ key }) => key.includes(substring))
    : LARGE_ORG_ATTRIBUTES;
  return HttpResponse.json(matching.slice(0, ENDPOINT_KEY_CAP));
});

describeEval("search-attributes-spans-large-org", {
  data: async () => [
    {
      // Only a hint search can find payment.processor. The details mock
      // doesn't have it, so its details call gets a 404.
      input: "Which payment provider handled the charge?",
      expected: {
        best: "payment.processor",
        detailsNote: DETAILS_UNAVAILABLE_NOTE,
      },
    },
  ],
  beforeEach: () =>
    mswServer.use(largeOrgAttributes, attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "spans");
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

describeEval("search-attributes-logs-large-org", {
  data: async () => [
    {
      // Only a hint search can find job.queue_name.
      input: "Which queue did the job run on?",
      expected: { best: "job.queue_name" },
    },
  ],
  beforeEach: () =>
    mswServer.use(largeOrgAttributes, attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "logs");
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});

describeEval("search-attributes-metrics-large-org", {
  data: async () => [
    {
      // Only a hint search can find deployment.color.
      input: "Was the metric from the blue or the green deployment?",
      expected: { best: "deployment.color" },
    },
  ],
  beforeEach: () =>
    mswServer.use(largeOrgAttributes, attributeManagementOrganization),
  afterEach: () => mswServer.resetHandlers(),
  task: async (input) => {
    const output = await searchDatasetAttributes(input, "metrics");
    return summarize(output);
  },
  scorers: [StructuredOutputScorer({ match: "fuzzy" })],
  timeout: 60000,
});
