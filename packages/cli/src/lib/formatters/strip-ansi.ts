/**
 * Strip ANSI/VT escape sequences from a string.
 *
 * Browser-safe: CLI human output and the Local viewer share it.
 *
 * Covers the escape-sequence families that can reach a terminal (both 7-bit
 * ESC-prefixed and 8-bit C1 forms):
 *   - Control strings: DCS (`\x1bP`), SOS (`\x1bX`), PM (`\x1b^`), and APC
 *     (`\x1b_`, e.g. Kitty graphics), including doubled-ESC tmux passthrough.
 *   - OSC (`\x1b]` / `\x9d`): window-title changes, hyperlinks, etc.
 *   - CSI (`\x1b[` / `\x9b`): SGR colour codes, cursor movement, screen-clear, etc.
 *   - Standalone nF (`\x1b(B`) and two-character ESC (`\x1bc`) sequences.
 */
// Control strings (DCS/SOS/PM/APC), including doubled-ESC tmux passthrough.
const CONTROL_STRING_RE =
  // oxlint-disable-next-line no-control-regex -- control string detection requires matching \x1b and C1 introducers
  /(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])(?:[^\x1b\x9c]|\x1b\x1b)*(?:\x1b\\|\x9c)/g;

// OSC: \x1b] or \x9d ... terminated by BEL (\x07), ST (\x1b\), or C1 ST (\x9c).
// oxlint-disable-next-line no-control-regex -- OSC sequences use \x1b, \x07, and C1 control bytes
const OSC_RE = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g;

// CSI: \x1b[ or \x9b + param bytes (0x30-0x3F) + intermediate bytes (0x20-0x2F) + final byte (0x40-0x7E).
// oxlint-disable-next-line no-control-regex -- ANSI escape detection requires matching \x1b and \x9b
const CSI_RE = /(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g;

// Standalone nF sequences (e.g. \x1b(B) and two-character ESC sequences (e.g. \x1bc).
// oxlint-disable-next-line no-control-regex -- ESC sequence detection requires matching \x1b
const ESC_RE = /\x1b(?:[\x20-\x2f]+[\x30-\x7e]|[@-~])/g;

export function stripAnsi(text: string): string {
  return (
    text
      // Control strings run before CSI so tmux DCS passthrough is removed intact.
      .replace(CONTROL_STRING_RE, "")
      .replace(OSC_RE, "")
      .replace(CSI_RE, "")
      // Applied last so multi-byte introducers above are already stripped.
      .replace(ESC_RE, "")
  );
}

const C1_CSI_RE = /\u009b[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g;
const UNSAFE_TERMINAL_RE =
  // oxlint-disable-next-line no-control-regex -- terminal sanitization requires matching control characters
  /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Make untrusted text safe to print: no escape sequences, no control
 * characters but line breaks, and no BiDi overrides that could reorder what
 * the terminal shows. Line breaks are kept and normalized to `\n`.
 */
export function sanitizeTerminalText(value: string): string {
  return stripAnsi(value)
    .replace(C1_CSI_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_TERMINAL_RE, "");
}
