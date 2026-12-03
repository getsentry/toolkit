import { useEffect, useRef, useState } from "react";
import TerminalAnimation from "../animation/TerminalAnimation";
import CodeSnippet from "../ui/code-snippet";
import { Button } from "../ui/button";
import { ClaudeIcon } from "../ui/icons/claude";

export default function HeroBlock() {
  const endpoint = new URL("/mcp", window.location.href).href;
  const claudeCodeCommand = `claude mcp add --transport http sentry ${endpoint}`;
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  // Claude Code has no install deep link, so the button copies its add command.
  const copyClaudeCodeCommand = async () => {
    try {
      await navigator.clipboard.writeText(claudeCodeCommand);
      setCopied(true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => {
        setCopied(false);
        timeoutRef.current = null;
      }, 2000);
    } catch (error) {
      console.error("Failed to copy to clipboard:", error);
    }
  };

  return (
    <div className="flex-1 flex flex-col container mx-auto min-h-[min(80rem,calc(100svh-69px))]">
      <div className="grid items-end gap-6 px-4 py-8 sm:px-8 xl:grid-cols-2">
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Sentry MCP
          </h1>
          <p className="max-w-[69ch] text-pretty text-muted-foreground sm:text-lg">
            Sentry MCP plugs Sentry's API directly into your LLM, letting you
            ask questions about your data in natural language. Take a coding
            agent you already use - like Claude Code or Codex - and pull in
            information from Sentry to help with debugging, fixing production
            errors, and understanding your application's behavior.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 xl:justify-end">
          <div className="w-full sm:w-auto">
            <CodeSnippet noMargin snippet={endpoint} />
          </div>
          <Button
            size="lg"
            aria-label="Copy the Claude Code install command"
            title={claudeCodeCommand}
            onClick={() => {
              void copyClaudeCodeCommand();
            }}
            className="max-md:hidden"
          >
            <ClaudeIcon />
            {/* Both labels share one grid cell so the button keeps its width. */}
            <span className="grid">
              <span
                className={`col-start-1 row-start-1 ${copied ? "invisible" : ""}`}
              >
                Add to Claude Code
              </span>
              <span
                className={`col-start-1 row-start-1 text-center ${copied ? "" : "invisible"}`}
              >
                Copied!
              </span>
            </span>
          </Button>
        </div>
      </div>
      {/* demo */}
      <div
        className="overflow-wrap p-4 sm:p-8 overflow-visible relative grid h-full flex-1 w-full gap-8 rounded-2xl xl:grid-cols-4 text-muted-foreground grid-cols-1 grid-rows-6 xl:grid-rows-1"
        id="demo"
      >
        <TerminalAnimation />
      </div>
    </div>
  );
}
