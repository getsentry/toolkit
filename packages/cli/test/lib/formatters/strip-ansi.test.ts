import { describe, expect, test } from "vitest";
import { stripAnsi } from "../../../src/lib/formatters/strip-ansi.js";

describe("stripAnsi", () => {
  test("strips CSI SGR and cursor sequences", () => {
    expect(stripAnsi("\x1b[31merror\x1b[0m \x1b[2K\x1b[1Gok")).toBe("error ok");
  });

  test("strips OSC hyperlinks terminated by BEL, ST, or C1 ST", () => {
    expect(stripAnsi("\x1b]8;;https://sentry.io\x07Sentry\x1b]8;;\x07")).toBe(
      "Sentry",
    );
    expect(
      stripAnsi("\x1b]8;;https://sentry.io\x1b\\Sentry\x1b]8;;\x1b\\"),
    ).toBe("Sentry");
    expect(stripAnsi("\x9d0;title\x9cbody")).toBe("body");
  });

  test("strips APC (Kitty graphics), PM, SOS, and DCS sequences without leaking payload", () => {
    expect(stripAnsi("before\x1b_Ga=T,f=32,s=1,v=1;AAAA\x1b\\after")).toBe(
      "beforeafter",
    );
    expect(stripAnsi("a\x1b^private message\x1b\\b")).toBe("ab");
    expect(stripAnsi("a\x1bXstart of string\x1b\\b")).toBe("ab");
    expect(stripAnsi("a\x1bPq#0;2;0;0;0\x1b\\b")).toBe("ab");
  });

  test("strips tmux DCS passthrough containing doubled ESC sequences", () => {
    const kittyInTmux =
      "\x1bPtmux;\x1b\x1b_Ga=T,f=32,s=1,v=1;AAAA\x1b\x1b\\\x1b\\";
    expect(stripAnsi(`chart:${kittyInTmux}:done`)).toBe("chart::done");

    const csiInTmux = "\x1bPtmux;\x1b\x1b[31mhidden\x1b\x1b[0m\x1b\\";
    expect(stripAnsi(`a${csiInTmux}b`)).toBe("ab");
  });

  test("strips 8-bit C1 CSI and control strings", () => {
    expect(stripAnsi("\x9b31mred\x9b0m")).toBe("red");
    expect(stripAnsi("x\x9fGa=T;AAAA\x9cy")).toBe("xy");
  });

  test("strips nF charset designation and two-character ESC sequences", () => {
    expect(stripAnsi("\x1b(Bhello\x1b)0\x1b#8\x1bc")).toBe("hello");
  });

  test("preserves plain Unicode text untouched", () => {
    expect(stripAnsi("hello 世界 🚀")).toBe("hello 世界 🚀");
  });
});
