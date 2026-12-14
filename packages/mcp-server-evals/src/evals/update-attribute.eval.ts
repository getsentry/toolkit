import {
  type BaseScorerOptions,
  describeEval,
  ToolCallScorer,
} from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner } from "./utils";

// These run a real model against the mock MCP server, which lists experimental
// tools like update_attribute. ToolPredictionScorer's tool list leaves
// experimental tools out.

describeEval("update-attribute", {
  data: async () => [
    // Core use case: describe a custom span attribute in one project
    {
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.tier as "The customer's subscription plan."`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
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
            dataset: "spans",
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
            dataset: "logs",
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
            dataset: "spans",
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
    // More than one dataset. The two searches can come in either order, so
    // their datasets aren't checked.
    {
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe custom.service as "The service that handled the work." It's sent on both our spans and our logs.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: { organizationSlug: FIXTURES.organizationSlug },
        },
        {
          name: "search_attributes",
          arguments: { organizationSlug: FIXTURES.organizationSlug },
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
            dataset: "spans",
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
            dataset: "spans",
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
            dataset: "spans",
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
  ],
  task: McpToolCallTaskRunner(),
  // search_attributes has to come before update_attribute
  scorers: [ToolCallScorer({ ordered: true, params: "fuzzy" })],
  threshold: 0.8,
  timeout: 120000,
});

// Fuzzy matching can't check that a field was left out or emptied, so these
// also check the update_attribute arguments directly. They can't share the
// block above: a scorer that skips a case still counts as 0 in its average.
describeEval("update-attribute-arguments", {
  data: async () => [
    {
      // Passing `examples: []` or empty notes would erase the stored ones
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, change only the description of the span attribute custom.tier to "The customer's billing plan." Keep its notes and examples as they are.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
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
      checkUpdate: (args: Record<string, unknown>) =>
        !("examples" in args) && !("additionalContext" in args),
    },
    {
      // The description is over the brief's 280 characters, so the rest goes
      // in the notes
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.feature_flag as: "The name of the feature flag that was evaluated for this request. Our in-house flag service sets it before the handler runs, using the flag's kebab-case key from the flag dashboard, and leaves it empty when no flag was evaluated. Requests behind several flags only record the first flag checked, so don't use it to count how often a flag was seen."`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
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
          },
        },
      ],
      checkUpdate: (args: Record<string, unknown>) =>
        typeof args["brief"] === "string" &&
        args["brief"].length <= 280 &&
        typeof args["additionalContext"] === "string" &&
        args["additionalContext"].length > 0,
    },
    {
      // Emptying only some fields is a save, not a delete
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, clear the notes and examples on the span attribute custom.tier but keep its description.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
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
          },
        },
      ],
      checkUpdate: (args: Record<string, unknown>) =>
        args["delete"] !== true &&
        (args["additionalContext"] === "" ||
          args["additionalContext"] === null) &&
        Array.isArray(args["examples"]) &&
        args["examples"].length === 0,
    },
  ],
  task: McpToolCallTaskRunner(),
  scorers: [
    ToolCallScorer({ ordered: true, params: "fuzzy" }),
    async function UpdateArgumentsScorer({
      toolCalls = [],
      checkUpdate,
    }: BaseScorerOptions & {
      checkUpdate: (args: Record<string, unknown>) => boolean;
    }) {
      // The last call counts: a call the schema rejects saves nothing.
      const call = toolCalls.findLast(
        ({ name }) => name === "update_attribute",
      );
      const passed =
        call !== undefined &&
        checkUpdate(call.arguments as Record<string, unknown>);
      return {
        score: passed ? 1 : 0,
        metadata: {
          rationale: passed
            ? "update_attribute arguments passed the check"
            : "update_attribute was not called or failed the argument check",
        },
      };
    },
  ],
  timeout: 120000,
});

describeEval("update-attribute-not-called", {
  data: async () => [
    {
      // Error tags aren't attributes update_attribute can describe
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the error tag customer_id as "The ID of the paying customer."`,
    },
    {
      // A question, not a change
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, what does the span attribute custom.tier mean?`,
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
  timeout: 120000,
});
