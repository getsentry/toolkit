type LogLevelTone = "danger" | "warning" | "neutral" | "muted";

/** Sort a log level into the tone that shows it. Unknown levels stay neutral. */
export function logLevelTone(level: string | undefined): LogLevelTone {
  switch (level?.toLowerCase()) {
    case "fatal":
    case "error":
      return "danger";
    case "warn":
    case "warning":
      return "warning";
    case "debug":
    case "trace":
      return "muted";
    default:
      return "neutral";
  }
}
