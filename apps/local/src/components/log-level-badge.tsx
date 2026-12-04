import { Bug, CircleX, TriangleAlert } from "lucide-react";
import { logLevelTone } from "@/lib/log-level.ts";
import { Badge } from "./ui/badge.tsx";

/** The level as text, with an icon for non-info levels, so color is not the only cue. */
export function LogLevelBadge({ level }: { level: string }) {
  const tone = logLevelTone(level);
  const Icon =
    tone === "danger"
      ? CircleX
      : tone === "warning"
        ? TriangleAlert
        : tone === "muted"
          ? Bug
          : undefined;
  return (
    <Badge
      variant={
        tone === "danger"
          ? "destructive"
          : tone === "warning"
            ? "warning"
            : "default"
      }
      className={
        tone === "muted"
          ? "border-border bg-transparent text-muted-foreground"
          : undefined
      }
    >
      {Icon ? <Icon className="size-3" aria-hidden="true" /> : null}
      {level}
    </Badge>
  );
}
