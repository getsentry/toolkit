/**
 * Render image bytes inline in the terminal, when the terminal can show them.
 *
 * Shared by `sentry api`, for binary responses, and `sentry event attachment
 * view`. Terminals that speak the kitty graphics protocol are preferred, with
 * sixel as the fallback. Both are capped to the terminal's pixel width so a
 * wide image can't overflow the columns and garble the session.
 */

import { imageBytesToKitty } from "./kitty-image.js";
import {
  canRenderKitty,
  canRenderSixel,
  terminalPixelWidth,
  tmuxKittyPlacement,
} from "./sixel.js";
import { imageBytesToSixel } from "./sixel-image.js";

/**
 * A kitty or sixel escape sequence that draws `body`, or `undefined` when the
 * terminal has no graphics protocol, graphics are turned off, or the bytes are
 * not a PNG or JPEG that decodes.
 *
 * @param body - The raw image bytes.
 * @param contentType - The declared MIME type, used only when the bytes'
 *   signature is inconclusive.
 */
export function terminalImage(
  body: Uint8Array,
  contentType: string | null | undefined,
): string | undefined {
  // Falls back to the encoder's default when the terminal didn't report a
  // cell width.
  const maxWidth = terminalPixelWidth();
  if (canRenderKitty()) {
    const kitty = imageBytesToKitty(
      body,
      contentType,
      maxWidth,
      tmuxKittyPlacement(),
    );
    if (kitty) {
      return kitty;
    }
  }
  if (canRenderSixel()) {
    return imageBytesToSixel(body, contentType, maxWidth);
  }
  return;
}
