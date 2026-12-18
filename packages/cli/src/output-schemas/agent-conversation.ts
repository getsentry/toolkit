/**
 * Output schemas of the `sentry agent-conversation` commands.
 */

import {
  array,
  boolean,
  description,
  nullable,
  number,
  object,
  optional,
  pipe,
  string,
} from "valibot";

// Also validates the conversations API response at runtime, so it stays in
// `types/conversation.ts`.
export { ConversationListItemSchema } from "../types/conversation.js";

/** A tool call inside a conversation turn. */
const ConversationToolCallSchema = object({
  name: string(),
  spanId: string(),
  timestamp: number(),
  durationMs: number(),
  status: optional(nullable(string())),
});

/** One turn of a conversation. */
const ConversationTurnSchema = object({
  turn: number(),
  spanId: string(),
  traceId: string(),
  started: number(),
  ended: number(),
  durationMs: number(),
  userContent: optional(nullable(string())),
  assistantContent: optional(nullable(string())),
  toolCalls: array(ConversationToolCallSchema),
  model: optional(nullable(string())),
  agentName: optional(nullable(string())),
  totalTokens: number(),
  status: optional(nullable(string())),
});

/** `agent-conversation view`: the conversation's transcript and totals. */
export const AgentConversationViewOutputSchema = object({
  conversationId: pipe(string(), description("Conversation ID")),
  org: pipe(string(), description("Organization slug")),
  title: pipe(
    nullable(string()),
    description("Conversation title, or null before one is set"),
  ),
  turns: pipe(
    array(ConversationTurnSchema),
    description(
      "Each turn: its span and trace, start and end (Unix seconds), user and assistant content, tool calls, model, agent and tokens",
    ),
  ),
  errors: pipe(optional(number()), description("Errors in the conversation")),
  llmCalls: pipe(optional(number()), description("LLM calls")),
  toolCalls: pipe(optional(number()), description("Tool calls")),
  toolErrors: pipe(optional(number()), description("Tool calls that failed")),
  totalCost: pipe(optional(number()), description("Total cost in USD")),
  totalTokens: pipe(number(), description("Total tokens")),
  traceIds: pipe(array(string()), description("Traces the conversation spans")),
  spanCount: pipe(number(), description("Spans fetched")),
  projects: pipe(array(string()), description("Slugs of the projects in it")),
  startTimestamp: pipe(number(), description("Start, in Unix seconds")),
  endTimestamp: pipe(number(), description("End, in Unix seconds")),
  truncated: pipe(
    optional(boolean()),
    description("Whether the span fetch hit its limit"),
  ),
});
