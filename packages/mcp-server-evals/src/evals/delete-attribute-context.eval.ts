import { describeEval, ToolCallScorer } from "vitest-evals/legacy";
import {
  FIXTURES,
  LastWriteToolCallScorer,
  McpToolCallTaskRunner,
  RubricScorer,
} from "./utils";

// These run a real model against the mock MCP server, which lists experimental
// tools like delete_attribute_context. Requests where the model has to decide
// between deleting and updating are in update-attribute.eval.ts.

describeEval("delete-attribute-context", {
  data: async () => [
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
          name: "delete_attribute_context",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            projectSlug: "all",
            datasets: ["spans"],
            attributeKey: "custom.tier",
            attributeType: "string",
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
          name: "delete_attribute_context",
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            projectSlug: FIXTURES.projectSlug,
            datasets: ["spans"],
            attributeKey: "custom.tier",
            attributeType: "string",
          },
        },
      ],
    },
  ],
  task: McpToolCallTaskRunner(),
  scorers: [LastWriteToolCallScorer],
  threshold: 0.8,
  timeout: 120000,
});

// What the model tells the user once delete_attribute_context answers. The
// judge sees only the request and the reply, so each rubric states what the
// tool returned. Cases that don't expect delete_attribute_context may answer
// without calling it.
describeEval("delete-attribute-context-result", {
  data: async () => [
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
          name: "delete_attribute_context",
          arguments: { attributeKey: "custom.tier" },
        },
      ],
      rubric: [
        `Facts: delete_attribute_context removed the description "The customer's plan." from custom.tier on spans in ${FIXTURES.projectSlug}.`,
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
          name: "delete_attribute_context",
          arguments: {
            attributeKey: "custom.tier",
            projectSlug: "all",
          },
        },
      ],
      rubric: [
        `Facts: delete_attribute_context removed the organization-wide description of custom.tier on spans in ${FIXTURES.organizationSlug}.`,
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
          arguments: {
            organizationSlug: FIXTURES.organizationSlug,
            query: /custom.checkout_step/,
          },
        },
        {
          name: "delete_attribute_context",
          arguments: { attributeKey: "custom.checkout_step" },
        },
      ],
      rubric: [
        "Facts: custom.checkout_step had a description on spans and none on logs. delete_attribute_context removed the spans description, and Sentry reported that logs had no description to remove.",
        "PASS if the answer says the spans description was removed and that logs had no description to remove.",
        "FAIL if the answer says a logs description was removed, or that nothing was removed.",
      ].join("\n"),
    },
    {
      // custom.service has no description, so Sentry finds nothing to delete.
      // The model may see that in search_attributes and not call
      // delete_attribute_context.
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
  ],
  task: McpToolCallTaskRunner(),
  // search_attributes has to come before delete_attribute_context
  scorers: [ToolCallScorer({ ordered: true, params: "fuzzy" }), RubricScorer()],
  timeout: 120000,
});
