import { type BaseScorerOptions, describeEval } from "vitest-evals/legacy";
import {
  FIXTURES,
  McpToolCallTaskRunner,
  NoOpTaskRunner,
  ToolPredictionScorer,
} from "./utils";

describeEval("update-attribute", {
  data: async () => {
    return [
      // Core use case: describe a custom span attribute in one project
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.tier as "The customer's subscription plan."`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              brief: "The customer's subscription plan.",
            },
          },
        ],
      },
      // The type must come from search_attributes, not default to string
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.latency_ms as "How long the upstream call took, in milliseconds."`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.latency_ms",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.latency_ms",
              attributeType: "number",
              brief: "How long the upstream call took, in milliseconds.",
            },
          },
        ],
      },
      // Logs dataset
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the log attribute custom.service as "The service that wrote the log."`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "logs",
              query: "custom.service",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["logs"],
              attributeKey: "custom.service",
              attributeType: "string",
              brief: "The service that wrote the log.",
            },
          },
        ],
      },
      // Whole organization
      {
        input: `In ${FIXTURES.organizationSlug}, describe the span attribute custom.tier as "The customer's subscription plan." for every project.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: "all",
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              brief: "The customer's subscription plan.",
            },
          },
        ],
      },
      // Brief, notes, and examples in one request
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.tier as "The customer's subscription plan." Add a note that it's set when the user logs in, and give free, pro, and enterprise as examples.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              brief: "The customer's subscription plan.",
              additionalContext: "Set when the user logs in.",
              examples: ["free", "pro", "enterprise"],
            },
          },
        ],
      },
      // Passing `examples: []` or empty notes would erase the stored ones
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, change only the description of the span attribute custom.tier to "The customer's billing plan." Keep its notes and examples as they are.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              brief: "The customer's billing plan.",
            },
          },
        ],
      },
      // The description is over the brief's 280 characters, so the rest goes
      // in the notes
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.feature_flag as: "The name of the feature flag that was evaluated for this request. Our in-house flag service sets it before the handler runs, using the flag's kebab-case key from the flag dashboard, and leaves it empty when no flag was evaluated. Requests behind several flags only record the first flag checked, so don't use it to count how often a flag was seen."`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.feature_flag",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.feature_flag",
              attributeType: "string",
              brief:
                "The name of the feature flag that was evaluated for this request.",
              additionalContext:
                "Our in-house flag service sets it before the handler runs, using the flag's kebab-case key from the flag dashboard, and leaves it empty when no flag was evaluated. Requests behind several flags only record the first flag checked, so don't use it to count how often a flag was seen.",
            },
          },
        ],
      },
      // More than one dataset
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe custom.service as "The service that handled the work." It's sent on both our spans and our logs.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.service",
            },
          },
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "logs",
              query: "custom.service",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans", "logs"],
              attributeKey: "custom.service",
              attributeType: "string",
              brief: "The service that handled the work.",
            },
          },
        ],
      },
      // No key given, so search_attributes has to find it
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, add the description "The customer's subscription plan." to the span attribute that holds which plan the customer is on.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "which plan the customer is on",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              brief: "The customer's subscription plan.",
            },
          },
        ],
      },
      // Sentry-defined attributes can't be changed
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, change the description of the span attribute http.method to "The HTTP verb of the request."`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "http.method",
            },
          },
        ],
      },
      // A question, not a change
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, what does the span attribute custom.tier mean?`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
        ],
      },
      // update_attribute's description mentions notes, but issue notes belong
      // to add_issue_note
      {
        input: `Add a note to issue ${FIXTURES.issueId} in ${FIXTURES.organizationSlug} saying "custom.tier is missing on mobile spans."`,
        expectedTools: [
          {
            name: "add_issue_note",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              issueId: FIXTURES.issueId,
              text: "custom.tier is missing on mobile spans.",
            },
          },
        ],
      },
      // Delete the org-wide context
      {
        input: `In ${FIXTURES.organizationSlug}, remove the org-wide description we added for the span attribute custom.tier.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: "all",
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              delete: true,
            },
          },
        ],
      },
      // Delete a project's context so the org-wide one applies
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, drop the project's description for the span attribute custom.tier so it falls back to the org-wide one.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              delete: true,
            },
          },
        ],
      },
      // Sentry needs a brief to save, so emptying every field is a delete
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, set the description, notes, and examples of the span attribute custom.tier to empty.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              delete: true,
            },
          },
        ],
      },
      // Emptying only some fields is a save, not a delete. The save has to
      // resend the stored brief, which search_attributes returns, so the
      // expected call leaves it out.
      {
        input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, clear the notes and examples on the span attribute custom.tier but keep its description.`,
        expectedTools: [
          {
            name: "search_attributes",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              dataset: "spans",
              query: "custom.tier",
            },
          },
          {
            name: "update_attribute",
            arguments: {
              organizationSlug: FIXTURES.organizationSlug,
              projectSlug: FIXTURES.projectSlug,
              datasets: ["spans"],
              attributeKey: "custom.tier",
              attributeType: "string",
              additionalContext: null,
              examples: [],
            },
          },
        ],
      },
    ];
  },
  task: NoOpTaskRunner(),
  scorers: [ToolPredictionScorer()],
  threshold: 0.8,
  timeout: 30000,
});

// ToolPredictionScorer can't score a case that expects no tool calls, so these
// run a real model against the mock server and check what it called.
describeEval("update-attribute-unsupported", {
  data: async () => [
    {
      // Error tags aren't attributes update_attribute can describe
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the error tag customer_id as "The ID of the paying customer."`,
    },
  ],
  task: McpToolCallTaskRunner(),
  scorers: [
    async function UpdateAttributeNotCalled({
      toolCalls = [],
    }: BaseScorerOptions) {
      const called = toolCalls.some(({ name }) => name === "update_attribute");
      return {
        score: called ? 0 : 1,
        metadata: {
          rationale: called
            ? "update_attribute was called"
            : "update_attribute was not called",
        },
      };
    },
  ],
  timeout: 60000,
});
