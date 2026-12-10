import type { z } from "zod";
import type { FrameInterface } from "../api-client";

export type Frame = z.infer<typeof FrameInterface>;

export type CodeLocation = {
  repository?: string | undefined;
  path?: string | undefined;
  line?: number;
  url: string;
};

export { findMostRelevantInAppFrame } from "@sentry/toolkit-core/event-threads";
