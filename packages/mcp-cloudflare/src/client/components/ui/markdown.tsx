import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/client/lib/utils";

interface MarkdownProps {
  children: string;
  className?: string | undefined;
}

export function Markdown({ children, className }: MarkdownProps) {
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
    >
      {children}
    </ReactMarkdown>
  );
}
