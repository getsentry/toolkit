import {
  ApiPermissionError,
  ApiValidationError,
  type Dashboard,
} from "../../../api-client";
import { UserInputError } from "../../../errors";
import { isPlainObject } from "../../../internal/type-guards";

/** Throws for a dashboard that Sentry does not let anyone edit. */
export function assertEditableDashboard(dashboard: Dashboard): void {
  if (dashboard.prebuiltId !== null && dashboard.prebuiltId !== undefined) {
    throw new UserInputError(
      `Dashboard "${dashboard.title}" is a prebuilt Sentry dashboard and cannot be changed. Use create_dashboard to build an editable copy.`,
    );
  }
}

/**
 * Run a dashboard write and make its errors point at widgets by title.
 *
 * Sentry reports widget errors by their position in the request, which the
 * caller never sees, and returns a bare 403 when the dashboard limits who can
 * edit it. Keeps the original error types, so they stay expected 4xx errors.
 */
export async function withDashboardWriteErrors<T>(
  write: () => Promise<T>,
  widgetTitles: string[] = [],
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof ApiValidationError) {
      const body = error.responseBody;
      const widgetErrors =
        isPlainObject(body) && Array.isArray(body["widgets"])
          ? body["widgets"]
          : [];
      const lines = widgetErrors.flatMap((detail, index) =>
        isPlainObject(detail) && Object.keys(detail).length > 0
          ? [
              `Widget "${widgetTitles[index] ?? index}": ${JSON.stringify(detail)}`,
            ]
          : [],
      );
      if (lines.length > 0) {
        error.message += `\n${lines.join("\n")}`;
      }
    } else if (
      error instanceof ApiPermissionError &&
      !error.isInsufficientScopeError()
    ) {
      error.message +=
        "\nThis dashboard limits who can edit it. Its creator or an organization Owner can grant edit access in the dashboard's Edit Access settings. Retrying with the same token will not help.";
    }
    throw error;
  }
}
