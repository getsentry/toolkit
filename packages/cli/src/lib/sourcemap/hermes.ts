/**
 * Hermes bytecode bundles.
 *
 * React Native release builds compile the JavaScript bundle to Hermes
 * bytecode. Such a bundle must never be rewritten: adding the debug ID snippet
 * or comment makes it invalid bytecode, and the app crashes on launch. Its
 * debug ID comes from the Sentry React Native Metro plugin, which adds it to
 * the JavaScript before `hermesc` compiles it.
 */

/** First bytes of a Hermes bytecode file (`sentry-cli`'s `is_hermes_bytecode`). */
const HERMES_MAGIC = Buffer.from([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);

/** Whether `bytes` is a Hermes bytecode bundle, by its magic number. */
export function isHermesBytecode(bytes: Uint8Array): boolean {
  return (
    bytes.length >= HERMES_MAGIC.length &&
    HERMES_MAGIC.equals(bytes.subarray(0, HERMES_MAGIC.length))
  );
}

/**
 * Warning for a React Native bundle uploaded without a debug ID. Events can
 * then match it only by release and distribution, and with no release, not at
 * all.
 *
 * @param hermes - The Hermes bundle whose sourcemap was also searched, and the
 *   release it uploads to. Omit it when only the sourcemap was searched
 *   (`react-native xcode`).
 */
export function missingDebugIdWarning(hermes?: {
  bundle: string;
  release: string | undefined;
}): string {
  if (!hermes) {
    return (
      "No debug ID found in the sourcemap; uploading without one. " +
      "Ensure the Sentry React Native Metro plugin is configured."
    );
  }
  const where = `Hermes bundle ${hermes.bundle} or its sourcemap`;
  if (!hermes.release) {
    return (
      `No debug ID found in ${where} and no release given; Sentry can't ` +
      "match this upload to any event. Configure the Sentry React Native " +
      "Metro plugin, or pass --release."
    );
  }
  return (
    `No debug ID found in ${where}; uploading without one. ` +
    "Ensure the Sentry React Native Metro plugin is configured."
  );
}
