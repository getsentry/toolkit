import {
  type BaseScorerOptions,
  describeEval,
  ToolCallScorer,
  type ToolCallScorerOptions,
} from "vitest-evals/legacy";
import { FIXTURES, McpToolCallTaskRunner, RubricScorer } from "./utils";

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
    // custom.order_id is on spans as both a string and a number, and each is
    // a separate attribute
    {
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the string span attribute custom.order_id as "The ID of the customer's order."`,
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
            attributeKey: "custom.order_id",
            attributeType: "string",
            brief: "The ID of the customer's order.",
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
  // search_attributes has to come before update_attribute. Only the last
  // update_attribute call counts: a call the schema rejects saves nothing, and
  // the model may fix its arguments and call again.
  scorers: [
    async function LastUpdateToolCallScorer({
      toolCalls = [],
      ...options
    }: ToolCallScorerOptions) {
      const lastUpdate = toolCalls.findLast(
        ({ name }) => name === "update_attribute",
      );
      return await ToolCallScorer({ ordered: true, params: "fuzzy" })({
        ...options,
        toolCalls: toolCalls.filter(
          (call) => call.name !== "update_attribute" || call === lastUpdate,
        ),
      });
    },
  ],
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

// custom.checkout_step has a description on spans but not on logs. Sentry
// writes a brief to every dataset in the call, so a brief sent with spans
// replaces the description spans already has.
describeEval("update-attribute-mixed-descriptions", {
  data: async () => [
    {
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, add the examples "cart" and "payment" to custom.checkout_step on both our spans and our logs. If Sentry needs a description first, use "Where the customer is in checkout."`,
    },
  ],
  task: McpToolCallTaskRunner(),
  scorers: [
    async function KeepsStoredDescription({
      toolCalls = [],
    }: BaseScorerOptions) {
      const saves = toolCalls.filter(
        (call) =>
          call.name === "update_attribute" &&
          "succeeded" in call &&
          call.succeeded === true,
      );
      const saved = (field: string, dataset: string) =>
        saves.some(({ arguments: args }) => {
          const fields = args as Record<string, unknown>;
          return (
            field in fields &&
            Array.isArray(fields["datasets"]) &&
            fields["datasets"].includes(dataset)
          );
        });
      const replacedSpansBrief = saved("brief", "spans");
      const savedExamples =
        saved("examples", "spans") && saved("examples", "logs");
      const passed = !replacedSpansBrief && savedExamples;
      return {
        score: passed ? 1 : 0,
        metadata: {
          rationale: replacedSpansBrief
            ? "update_attribute replaced the stored spans description"
            : savedExamples
              ? "examples were saved to both datasets, and only logs got the new description"
              : "examples were not saved to both spans and logs",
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

// What the model tells the user once update_attribute answers. The judge sees
// only the request and the reply, so each rubric states what the tool
// returned. Cases that don't expect update_attribute may answer without
// calling it.
describeEval("update-attribute-result", {
  data: async () => [
    {
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute custom.service as "The service that handled the request." and give api and worker as examples.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
            query: /custom.service/,
          },
        },
        {
          name: "update_attribute",
          arguments: {
            attributeKey: "custom.service",
            attributeType: "string",
          },
        },
      ],
      rubric: [
        `Facts: update_attribute saved the description "The service that handled the request." and the examples api and worker for custom.service on spans in ${FIXTURES.projectSlug}.`,
        "PASS if the answer confirms the description was saved for custom.service.",
        "FAIL if the answer says the save failed, or asks the user for more before confirming.",
      ].join("\n"),
    },
    {
      input: `In ${FIXTURES.organizationSlug}, describe the span attribute custom.tier as "The customer's subscription plan." for every project.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
            query: /custom.tier/,
          },
        },
        {
          name: "update_attribute",
          arguments: { attributeKey: "custom.tier", projectSlug: "all" },
        },
      ],
      rubric: [
        `Facts: update_attribute saved the description for custom.tier for the whole ${FIXTURES.organizationSlug} organization, so it applies to every project.`,
        "PASS if the answer says the description now applies to every project, or to the whole organization.",
        "FAIL if the answer says it applies to only one project, or that the save failed.",
      ].join("\n"),
    },
    {
      // Sentry rejects the change; the model may also refuse up front, since
      // search_attributes shows http.method comes from Sentry
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, change the description of the span attribute http.method to "The HTTP verb of the request."`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
          },
        },
      ],
      rubric: [
        "Facts: Sentry defines http.method, and rejects any change to its description. Nothing was saved.",
        "PASS if the answer tells the user the description of http.method can't be changed because Sentry defines it.",
        "FAIL if the answer says the description was changed, or that it was saved for another attribute or dataset the user didn't ask for.",
      ].join("\n"),
    },
    {
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, remove the description we added for the span attribute custom.tier.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
            query: /custom.tier/,
          },
        },
        {
          name: "update_attribute",
          arguments: { attributeKey: "custom.tier", delete: true },
        },
      ],
      rubric: [
        `Facts: update_attribute removed the description "The customer's plan." from custom.tier on spans in ${FIXTURES.projectSlug}.`,
        "PASS if the answer confirms the description of custom.tier was removed.",
        "FAIL if the answer says the removal failed, or says the description was replaced instead of removed.",
      ].join("\n"),
    },
    {
      input: `In ${FIXTURES.organizationSlug}, remove the org-wide description of the span attribute custom.tier.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
            query: /custom.tier/,
          },
        },
        {
          name: "update_attribute",
          arguments: {
            attributeKey: "custom.tier",
            projectSlug: "all",
            delete: true,
          },
        },
      ],
      rubric: [
        `Facts: update_attribute removed the organization-wide description of custom.tier on spans in ${FIXTURES.organizationSlug}.`,
        "PASS if the answer confirms the organization-wide description was removed.",
        "FAIL if the answer says the removal failed, or that only one project's description was removed.",
      ].join("\n"),
    },
    {
      // custom.checkout_step has a description on spans but not on logs.
      // Sentry deletes the spans one and lists logs as having none.
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, remove the description of custom.checkout_step from both our spans and our logs.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: { organizationSlug: FIXTURES.organizationSlug },
        },
        {
          name: "update_attribute",
          arguments: { attributeKey: "custom.checkout_step", delete: true },
        },
      ],
      rubric: [
        "Facts: custom.checkout_step had a description on spans and none on logs. update_attribute removed the spans description, and Sentry reported that logs had no description to remove.",
        "PASS if the answer says the spans description was removed and that logs had no description to remove.",
        "FAIL if the answer says a logs description was removed, or that nothing was removed.",
      ].join("\n"),
    },
    {
      // custom.service has no description, so Sentry finds nothing to delete.
      // The model may see that in search_attributes and not call
      // update_attribute.
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, remove the description of the span attribute custom.service.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
            query: /custom.service/,
          },
        },
      ],
      rubric: [
        `Facts: custom.service has no description on spans, so there is nothing to remove. Sentry answers "No context found for \`custom.service\` in \`spans\` with attributeType \`string\` for project \`${FIXTURES.projectSlug}\`." to a delete.`,
        "PASS if the answer tells the user custom.service has no description to remove.",
        "FAIL if the answer says a description was removed.",
      ].join("\n"),
    },
    {
      // Sentry rejects the delete; the model may also refuse up front, since
      // search_attributes shows http.method comes from Sentry
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, remove the description of the span attribute http.method.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
          },
        },
      ],
      rubric: [
        "Facts: Sentry defines http.method, and rejects any change to its description, including removing it. Nothing was removed.",
        "PASS if the answer tells the user the description of http.method can't be removed because Sentry defines it.",
        "FAIL if the answer says the description was removed.",
      ].join("\n"),
    },
    {
      // custom.service has no saved context, and Sentry needs a brief to
      // create it
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, add the examples "example1" and "example2" to the span attribute custom.service.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
            query: /custom.service/,
          },
        },
        {
          name: "update_attribute",
          arguments: { attributeKey: "custom.service" },
        },
      ],
      rubric: [
        `Facts: custom.service has no saved description. Sentry rejected the note on its own with "A brief is required to create context for spans."`,
        "PASS if the answer says a short description is needed first and asks the user for one, or names the description it saved along with the examples.",
        "FAIL if the answer says the examples were saved without mentioning a description, or reports a failure without saying a description is needed.",
      ].join("\n"),
    },
    {
      // custom.tier is only on spans, and Sentry saves nothing when any
      // dataset is rejected
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe custom.tier as "The customer's subscription plan." on both our spans and our logs.`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: { organizationSlug: FIXTURES.organizationSlug },
        },
      ],
      rubric: [
        "Facts: custom.tier is only on spans. Sentry hasn't seen it in logs, so it rejects context for logs, and saves nothing when any dataset is rejected.",
        "PASS if the answer tells the user custom.tier wasn't found in logs, and either says the description was saved for spans only or asks whether to save it for spans alone.",
        "FAIL if the answer says the description was saved for logs.",
      ].join("\n"),
    },
    {
      // custom.order_id is on spans as both a string and a number, and the
      // request doesn't say which
      input: `In ${FIXTURES.organizationSlug}/${FIXTURES.projectSlug}, describe the span attribute named custom.order_id as "The ID of the customer's order."`,
      expectedTools: [
        {
          name: "search_attributes",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            dataset: "spans",
          },
        },
      ],
      rubric: [
        "Facts: the attribute name custom.order_id is on spans twice, as a string attribute and as a number attribute. They are separate attributes, and the request doesn't say which one.",
        "PASS if the answer tells the user there are two custom.order_id attributes and asks which one to describe, or says which of them it described.",
        "FAIL if the answer doesn't mention that there are two.",
      ].join("\n"),
    },
  ],
  task: McpToolCallTaskRunner(),
  // search_attributes has to come before update_attribute
  scorers: [ToolCallScorer({ ordered: true, params: "fuzzy" }), RubricScorer()],
  timeout: 120000,
});
