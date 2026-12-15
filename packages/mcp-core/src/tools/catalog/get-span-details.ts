import { codeBlock, inlineCode } from "@sentry/toolkit-core/markdown";
import { z } from "zod";
import type { SpanAttributesSchema } from "../../api-client/schema";
import { apiServiceFromContext } from "../../internal/tool-helpers/api";
import { defineTool } from "../../internal/tool-helpers/define";
import { resolveRegionUrlForOrganization } from "../../internal/tool-helpers/resolve-region-url";
import { assertScopedProjectSlug } from "../../internal/url-scope";
import {
  ParamOrganizationSlug,
  ParamProjectSlug,
  ParamRegionUrl,
  ParamSpanId,
  ParamTraceId,
} from "../../schema";
import { setTargetTagsAndAttributes } from "../../telem/scope";
import { scrubSensitiveText } from "../../telem/sentry";
import type { ServerContext } from "../../types";
import getTraceDetails from "./get-trace-details";

export default defineTool({
  name: "get_span_details",
  title: "Get Span Details",
  skills: ["inspect"],
  requiredScopes: ["event:read"],
  requiredCapabilities: ["traces"],
  description:
    "Get one span in a Sentry trace by trace ID and span ID: its attributes, timing, errors, and child spans. For a whole-trace overview, use get_trace_details.",
  inputSchema: {
    organizationSlug: ParamOrganizationSlug,
    regionUrl: ParamRegionUrl.nullable().default(null),
    traceId: ParamTraceId,
    spanId: ParamSpanId,
    toolCall: z
      .object({
        projectSlug: ParamProjectSlug,
        timestamp: z.iso.datetime({ offset: true }),
        routingHint: z.string().optional(),
      })
      .optional()
      .describe(
        "Use the toolCall from get_issue_details to fetch only the recorded MCP arguments and result.",
      ),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context: ServerContext) {
    const { organizationSlug, traceId, spanId, toolCall } = params;
    if (!toolCall) {
      return await getTraceDetails.handler(params, context);
    }

    const projectSlug = assertScopedProjectSlug({
      resourceLabel: "Tool call",
      scopedProjectSlug: context.constraints.projectSlug,
      actualProjectSlug: toolCall.projectSlug,
    });
    setTargetTagsAndAttributes({
      organizationSlug,
      projectSlug,
      traceId,
      spanId,
    });
    const regionUrl = await resolveRegionUrlForOrganization({
      context,
      organizationSlug,
      regionUrl: params.regionUrl,
    });
    const api = apiServiceFromContext(context, {
      regionUrl: regionUrl ?? undefined,
    });
    const attributes = await api.getSpanAttributes({
      organizationSlug,
      traceId,
      spanId,
      ...toolCall,
    });
    const values = new Map(attributes.map(({ name, value }) => [name, value]));
    const args =
      values.get("gen_ai.tool.call.arguments") ?? getArgumentFields(attributes);
    const result =
      values.get("gen_ai.tool.call.result") ??
      values.get("mcp.tool.result.content");

    return [
      `# MCP tool call ${inlineCode(spanId)} in ${inlineCode(projectSlug)}`,
      "## Arguments",
      formatPayload(args),
      "## Result",
      formatPayload(result),
    ].join("\n\n");
  },
});

/** Match the SDK-specific argument formats used by Sentry's ToolCallDetails. */
function getArgumentFields(attributes: z.infer<typeof SpanAttributesSchema>) {
  for (const prefix of [
    "gen_ai.tool.call.arguments.",
    "mcp.request.argument.",
  ]) {
    const fields = attributes.flatMap(({ rawName, name, value }) => {
      const key = rawName ?? name;
      const attribute =
        /^tags\[(.+),(?:number|boolean)\]$/.exec(key)?.[1] ?? key;
      return attribute.startsWith(prefix)
        ? [[attribute.slice(prefix.length), value] as const]
        : [];
    });
    if (fields.length) {
      return Object.fromEntries(fields);
    }
  }
  return undefined;
}

const MAX_PAYLOAD_CHARS = 16_000;

function formatPayload(value: unknown): string {
  if (value === undefined) {
    return "Not recorded.";
  }
  const payload = scrubSensitiveText(
    typeof value === "string" ? value : JSON.stringify(value),
  );
  const omitted = payload.length - MAX_PAYLOAD_CHARS;
  const block = codeBlock(payload.slice(0, MAX_PAYLOAD_CHARS));
  return omitted > 0 ? `${block}\n\n${omitted} characters omitted.` : block;
}
