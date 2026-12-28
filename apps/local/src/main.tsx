import { isVercelBuild } from "./instrument.ts";
import { reactErrorHandler } from "@sentry/react";
import { Analytics } from "@vercel/analytics/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { ThemeProvider } from "./components/theme-provider.tsx";
import { LocalRouter } from "./router.tsx";

const container = document.getElementById("root");
if (!container) throw new Error("index.html has no #root element");

const reportReactError = reactErrorHandler();
const reportRenderError = (
  error: unknown,
  { componentStack }: { componentStack?: string | undefined },
) => reportReactError(error, { componentStack: componentStack ?? null });

// Report render errors from deployed builds. Dev keeps React's console output.
createRoot(
  container,
  import.meta.env.PROD
    ? {
        onUncaughtError: reportRenderError,
        onCaughtError: reportRenderError,
        onRecoverableError: reportRenderError,
      }
    : undefined,
).render(
  <StrictMode>
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      <LocalRouter />
    </ThemeProvider>
    {/* Off Vercel, /_vercel/insights/script.js falls back to index.html. */}
    {isVercelBuild && <Analytics />}
  </StrictMode>,
);
