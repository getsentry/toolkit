/**
 * Markdown component that makes slash commands clickable
 */
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/client/lib/utils";
import { Markdown } from "./markdown";

interface InteractiveMarkdownProps {
  children: string;
  className?: string | undefined;
  hasSlashCommands?: boolean;
  onSlashCommand?: ((command: string) => void) | undefined;
}

export function InteractiveMarkdown({
  children,
  className,
  hasSlashCommands,
  onSlashCommand,
}: InteractiveMarkdownProps) {
  // If this content has slash commands and we have a handler, create custom renderer
  if (hasSlashCommands && onSlashCommand) {
    return (
      <ReactMarkdown
        className={cn(
          "prose prose-invert prose-neutral max-w-none",
          "prose-p:my-2 prose-p:leading-relaxed",
          "prose-pre:bg-muted prose-pre:border prose-pre:border-border",
          "prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:text-sm",
          "prose-code:before:content-none prose-code:after:content-none",
          "prose-strong:text-foreground",
          "prose-em:text-foreground",
          "prose-a:font-medium prose-a:text-foreground prose-a:underline-offset-4",
          "prose-blockquote:border-l-primary prose-blockquote:bg-muted/50 prose-blockquote:py-2 prose-blockquote:px-4",
          "prose-h1:text-foreground prose-h2:text-foreground prose-h3:text-foreground",
          "prose-h4:text-foreground prose-h5:text-foreground prose-h6:text-foreground",
          "prose-ul:my-2 prose-ol:my-2",
          "prose-li:my-1",
          "prose-hr:border-border",
          "prose-table:border-border",
          "prose-th:border-border prose-td:border-border",
          className,
        )}
        remarkPlugins={[remarkGfm]}
        disallowedElements={["script", "style", "iframe", "object", "embed"]}
        unwrapDisallowed={true}
        components={{
          // Custom renderer for code that might contain slash commands
          code: ({ children, ref, ...props }) => {
            const text = typeof children === "string" ? children : "";
            if (text.startsWith("/") && text.match(/^\/[a-zA-Z]+$/)) {
              // This is a slash command, make it clickable
              const command = text.slice(1);
              return (
                <button
                  onClick={() => onSlashCommand(command)}
                  className="inline-flex items-center gap-1 px-1 py-0.5 text-xs bg-secondary border rounded text-foreground hover:bg-muted transition-colors font-mono cursor-pointer"
                  type="button"
                  {...props}
                >
                  {text}
                </button>
              );
            }
            // Regular code rendering
            return (
              <code ref={ref} {...props}>
                {children}
              </code>
            );
          },
        }}
      >
        {children}
      </ReactMarkdown>
    );
  }

  // Otherwise, render as normal markdown
  return <Markdown className={className}>{children}</Markdown>;
}
