import { envelopeAttachments, eventAttachments } from "@/lib/attachments.ts";
import { EventContext, FeedbackInspector } from "./event-context.tsx";
import { AiInspector } from "./ai-inspector.tsx";
import { AttachmentDetail, AttachmentList } from "./attachment-detail.tsx";
import {
  errorMarkdown,
  eventKind,
  eventSummaryFields,
  inspectAi,
  hasEventContext,
} from "@/lib/inspection.ts";
import { Button } from "./ui/button.tsx";
import { useCopyToClipboard } from "@uidotdev/usehooks";
import { useId, useState, useMemo } from "react";
import {
  attributeFields,
  detailRecord,
  type DetailField,
} from "./inspector-data.ts";
import type { LocalFeedItem } from "@/lib/spotlight.ts";
import { getEventMetadata, itemTime } from "@/lib/spotlight.ts";
import { formatTimestamp } from "@/lib/presentation.ts";
import { getEventExceptions } from "@/lib/exceptions.ts";
import type { TraceGroup } from "@/lib/trace-model.ts";
import { Badge } from "./ui/badge.tsx";
import { LogLevelBadge } from "./log-level-badge.tsx";
import { ExceptionOverview } from "./exception-overview.tsx";
import { TraceWaterfall } from "./trace-waterfall.tsx";
import {
  AttributeSection,
  DetailFields,
  InspectorTabs,
  RelatedTelemetry,
} from "./span-detail.tsx";

type EventDetailProps = {
  item: LocalFeedItem;
  relatedItems?: readonly LocalFeedItem[];
  trace?: TraceGroup | undefined;
  onSelectSpan?: (traceId: string, spanId: string) => void;
  onSelectRelatedItem?: (item: LocalFeedItem) => void;
};

function CompactSummary({
  label,
  fields,
}: {
  label: string;
  fields: DetailField[];
}) {
  const [copiedField, setCopiedField] = useState<string>();
  const [, copy] = useCopyToClipboard();
  const id = useId();
  if (!fields.length) return null;
  return (
    <>
      <dl aria-label={label} className="flex min-w-0 flex-wrap gap-x-6 gap-y-3">
        {fields.map((field, index) => (
          <div
            key={field.label}
            className={`min-w-0 ${field.label === "URL" ? "basis-full" : ""}`}
          >
            <dt className="text-xs text-muted-foreground">{field.label}</dt>
            <dd className="mt-0.5 min-w-0 font-mono text-xs tabular-nums">
              <button
                type="button"
                aria-label={`Copy ${field.label}`}
                aria-describedby={`${id}-value-${index}`}
                title={`Copy ${field.label}`}
                className="max-w-full cursor-copy break-all text-left outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  void copy(field.value);
                  setCopiedField(field.label);
                }}
              >
                <span id={`${id}-value-${index}`}>{field.value}</span>
              </button>
            </dd>
          </div>
        ))}
      </dl>
      {copiedField ? (
        <output aria-label={`${copiedField} copied`} className="sr-only">
          {copiedField} copied
        </output>
      ) : null}
    </>
  );
}

/** Prefer the useful view for each telemetry type; keep its full original JSON one tab away. */
export function EventDetail({
  item,
  relatedItems,
  trace,
  onSelectSpan,
  onSelectRelatedItem,
}: EventDetailProps) {
  const [copiedForAi, setCopiedForAi] = useState(false);
  const [, copyForAi] = useCopyToClipboard();
  const ai = inspectAi(item.payload);
  const attachments = useMemo(
    () =>
      item.type === "envelope"
        ? envelopeAttachments(item)
        : item.type === "event"
          ? eventAttachments(item, relatedItems ?? [])
          : [],
    [item, relatedItems],
  );
  const hasContext =
    (item.type === "event" || item.type === "transaction") &&
    hasEventContext(item.payload);
  const metadata = item.metadata ?? getEventMetadata(item.payload, item.type);
  const payload = detailRecord(item.payload);
  const exceptions =
    item.type === "event" ? getEventExceptions(item.payload) : [];
  const kind = item.type === "event" ? eventKind(item.payload) : undefined;
  const hasOverview =
    [
      "event",
      "log",
      "transaction",
      "span",
      "feedback",
      "user_report",
      "attachment",
    ].includes(item.type) ||
    Boolean(ai) ||
    attachments.length > 0;
  const message =
    metadata.message ??
    (item.type === "log"
      ? typeof payload["body"] === "string"
        ? payload["body"]
        : metadata.title
      : undefined);
  const fields: DetailField[] = [
    ...(message ? [{ label: "Message", value: message }] : []),
    ...(item.type === "log" && metadata.level
      ? [{ label: "Level", value: metadata.level }]
      : []),
    ...(item.type === "event" ? eventSummaryFields(item.payload) : []),
    ...(metadata.statusCode === undefined
      ? []
      : [{ label: "Status", value: String(metadata.statusCode) }]),
    ...(metadata.durationMs === undefined
      ? []
      : [
          {
            label: "Duration",
            value: `${metadata.durationMs.toFixed(metadata.durationMs < 10 ? 2 : 0)}ms`,
          },
        ]),
    ...(metadata.origin
      ? [{ label: "Origin", value: metadata.origin, code: true }]
      : []),
  ];
  const isRequestOrSpan = item.type === "transaction" || item.type === "span";
  const request = detailRecord(payload["request"]);
  const traceData = detailRecord(
    detailRecord(detailRecord(payload["contexts"])["trace"])["data"],
  );
  const data = detailRecord(payload["data"]);
  const urlAttribute = detailRecord(payload["attributes"])["url.full"];
  const capturedURL = [
    request["url"],
    traceData["http.url"],
    data["http.url"],
    detailRecord(urlAttribute)["value"],
    urlAttribute,
  ].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const summaryFields: DetailField[] = [
    ...(metadata.method ? [{ label: "Method", value: metadata.method }] : []),
    ...fields.filter((field) => field.label !== "Message"),
    ...(capturedURL ? [{ label: "URL", value: capturedURL }] : []),
  ];
  const detailFields = isRequestOrSpan
    ? fields.filter((field) => field.label === "Message")
    : fields;
  const attributes = attributeFields(payload["attributes"]);
  return (
    <section
      data-testid="event-detail"
      aria-label={
        item.type === "envelope" ? "Raw envelope detail" : "Event detail"
      }
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* A narrow inspector, such as the phone drawer, puts the time and
          actions on their own row under the title. */}
      <header className="@container shrink-0 border-b border-border px-3 py-2">
        <div className="flex flex-col gap-1.5 @md:flex-row @md:items-center @md:justify-between @md:gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {item.type === "log" && metadata.level ? (
              <LogLevelBadge level={metadata.level} />
            ) : (
              <Badge>
                {item.type === "envelope"
                  ? "Envelope"
                  : item.type === "event"
                    ? kind
                    : (metadata.operation ?? item.type)}
              </Badge>
            )}
            <h2 className="min-w-0 whitespace-pre-wrap break-words text-sm font-medium">
              {item.type === "envelope" ? "Raw envelope" : metadata.title}
            </h2>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-2">
            {item.type === "event" ? (
              <Button
                variant="ghost"
                className="order-last h-7 px-2 text-xs @md:order-none"
                onClick={() => {
                  void copyForAi(errorMarkdown(item));
                  setCopiedForAi(true);
                }}
              >
                {copiedForAi ? "Copied for AI" : "Copy for AI"}
              </Button>
            ) : null}
            <time className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
              {formatTimestamp(itemTime(item))}
            </time>
          </div>
        </div>
      </header>
      <InspectorTabs
        key={`${item.id}:${item.type}`}
        initialTab={hasOverview ? "overview" : "json"}
        json={item.text}
        overview={
          <>
            {item.type === "attachment" ? (
              <AttachmentDetail item={item} />
            ) : null}
            {item.type === "envelope" ? (
              <AttachmentList
                label="Envelope attachments"
                attachments={attachments}
              />
            ) : null}
            {item.type === "feedback" || item.type === "user_report" ? (
              <FeedbackInspector
                item={item}
                items={relatedItems}
                onSelect={onSelectRelatedItem}
              />
            ) : null}
            {ai ? (
              <AiInspector
                payload={item.payload}
                steps={
                  trace?.spans.find((span) => span.id === metadata.spanId)
                    ?.children
                }
              />
            ) : null}
            {exceptions.length ? (
              <ExceptionOverview
                exceptions={exceptions}
                label={kind === "Message" ? "Message" : "Exception"}
              />
            ) : null}
            {isRequestOrSpan ? (
              <CompactSummary
                key={`summary:${item.id}`}
                label={
                  item.type === "span" ? "Span summary" : "Request summary"
                }
                fields={summaryFields}
              />
            ) : null}
            <DetailFields
              key={`details:${item.id}`}
              label="Event details"
              fields={detailFields}
            />
            <AttributeSection
              kind={item.type === "log" ? "Log" : "Event"}
              fields={attributes}
              // Log SDKs fill server.address with the host name on their own.
              sdkKeys={item.type === "log" ? ["server.address"] : []}
            />
            {item.type === "event" && attachments.length ? (
              <section className="space-y-2">
                <h3 className="text-sm font-medium">Attachments</h3>
                <AttachmentList
                  label="Event attachments"
                  attachments={attachments}
                />
              </section>
            ) : null}
            {!fields.length &&
            !(isRequestOrSpan && summaryFields.length) &&
            !exceptions.length &&
            !attributes.length &&
            !attachments.length &&
            !ai &&
            !hasContext &&
            !trace &&
            !["attachment", "envelope", "feedback", "user_report"].includes(
              item.type,
            ) ? (
              <p className="text-sm text-muted-foreground">
                No additional event details.
              </p>
            ) : null}
            {hasContext ? <EventContext payload={item.payload} /> : null}
            {trace ? (
              <>
                <TraceWaterfall
                  compact
                  trace={trace}
                  onSelectSpan={
                    onSelectSpan
                      ? (spanId) => onSelectSpan(trace.id, spanId)
                      : undefined
                  }
                />
                <RelatedTelemetry
                  trace={trace}
                  currentItemId={item.id}
                  onSelect={onSelectRelatedItem}
                />
              </>
            ) : null}
          </>
        }
      />
    </section>
  );
}
