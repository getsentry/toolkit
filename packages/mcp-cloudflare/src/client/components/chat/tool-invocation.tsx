import { useState } from "react";
import { Bolt, ChevronDown, ChevronRight } from "lucide-react";
import type { ToolMessage, ToolInvocationProps } from "./types";
import { isTextMessage } from "./types";

function getTokenCount(content: ToolMessage[]): number {
  return content.reduce((acc, message) => {
    if (isTextMessage(message)) {
      return acc + message.text.length;
    }
    return acc;
  }, 0);
}

export function ToolInvocation({ tool }: ToolInvocationProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <div className="overflow-hidden rounded-md border">
      <button
        type="button"
        onClick={() => setIsExpanded(!isExpanded)}
        className="w-full p-3 text-left cursor-pointer hover:bg-muted transition-colors"
      >
        <div className="flex items-center gap-2 text-muted-foreground">
          {isExpanded ? (
            <ChevronDown className="h-3 w-3" />
          ) : (
            <ChevronRight className="h-3 w-3" />
          )}
          <Bolt className="h-3 w-3" />
          <span className="font-mono text-foreground">{tool.toolName}</span>
          {tool.state === "result" && (
            <span className="text-xs text-muted-foreground ml-auto">
              {`~${getTokenCount(tool.result?.content ?? []).toLocaleString()}
              tokens`}
            </span>
          )}
        </div>
      </button>

      {isExpanded && tool.state === "result" && tool.result && (
        <div className="px-3 pb-3 border-t border-border text-muted-foreground">
          <div className="mt-2">
            <ToolContent content={tool.result.content} />
          </div>
        </div>
      )}
    </div>
  );
}

export function ToolContent({ content }: { content: ToolMessage[] }) {
  return (
    <div className="space-y-3">
      {content.map((message: ToolMessage, index: number) => (
        <div key={`message-${message.type}-${index}`} className="space-y-2">
          <pre className="text-muted-foreground text-sm whitespace-pre-wrap overflow-x-auto">
            {isTextMessage(message)
              ? message.text
              : JSON.stringify(message, null, 2)}
          </pre>
        </div>
      ))}
    </div>
  );
}
