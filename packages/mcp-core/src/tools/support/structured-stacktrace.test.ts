import { describe, expect, it } from "vitest";
import {
  mapStructuredStacktrace,
  structuredStacktraceSchema,
} from "./structured-stacktrace";

// Frames as Sentry's event API returns them: every key present, unset ones null.
function sentryFrame(overrides: Record<string, unknown>) {
  return {
    filename: null,
    absPath: null,
    module: null,
    package: null,
    platform: null,
    instructionAddr: null,
    symbolAddr: null,
    function: null,
    rawFunction: null,
    symbol: null,
    context: [],
    lineNo: null,
    colNo: null,
    inApp: false,
    trust: null,
    errors: null,
    lock: null,
    sourceLink: null,
    vars: null,
    ...overrides,
  };
}

const context = (lineNo: number) =>
  [-3, -2, -1, 0, 1, 2, 3, 4].map(
    (offset) =>
      [lineNo + offset, `line ${lineNo + offset}`] as [number, string],
  );

describe("mapStructuredStacktrace", () => {
  it("writes only the fields that have a value", () => {
    const stacktrace = mapStructuredStacktrace({
      frames: [
        sentryFrame({
          filename: "django/core/handlers/base.py",
          absPath: "django/core/handlers/base.py",
          module: "django.core.handlers.base",
          function: "get_response",
          lineNo: 181,
          colNo: null,
          inApp: false,
        }),
        sentryFrame({
          filename: "",
          absPath: "/usr/src/app/checkout.py",
          function: "submit",
          lineNo: 7,
          inApp: true,
        }),
      ],
      framesOmitted: null,
    });

    expect(structuredStacktraceSchema.parse(stacktrace)).toEqual(stacktrace);
    expect(stacktrace?.frames).toEqual([
      {
        filename: "django/core/handlers/base.py",
        module: "django.core.handlers.base",
        function: "get_response",
        lineNo: 181,
      },
      {
        absPath: "/usr/src/app/checkout.py",
        function: "submit",
        lineNo: 7,
        inApp: true,
      },
    ]);
  });

  it("tolerates context lines Sentry has no source for", () => {
    const stacktrace = mapStructuredStacktrace({
      frames: [
        sentryFrame({
          filename: "app.py",
          function: "handler",
          lineNo: 10,
          inApp: true,
          context: [
            [9, null],
            [10, null],
            [11, "return value"],
          ],
        }),
      ],
      framesOmitted: null,
    });

    expect(stacktrace?.frames[0]).not.toHaveProperty("contextLine");
    expect(stacktrace?.frames[0]?.preContext).toEqual([""]);
    expect(stacktrace?.frames[0]?.postContext).toEqual(["return value"]);
  });

  it("gives context and vars only to the most relevant in-app frame", () => {
    const stacktrace = mapStructuredStacktrace({
      frames: [
        sentryFrame({
          filename: "app/models.py",
          function: "save",
          lineNo: 10,
          inApp: true,
          context: context(10),
          vars: { self: "<Order>" },
        }),
        sentryFrame({
          filename: "site-packages/requests/api.py",
          function: "post",
          lineNo: 20,
          inApp: false,
          context: context(20),
          vars: { url: "https://api.example.com/charge", token: "abc" },
        }),
        sentryFrame({
          filename: "app/payments.py",
          function: "charge",
          lineNo: 30,
          inApp: true,
          context: context(30),
          vars: { amount: 42 },
        }),
        sentryFrame({
          filename: "site-packages/urllib3/connection.py",
          function: "connect",
          lineNo: 40,
          inApp: false,
          context: context(40),
          vars: { host: "api.example.com" },
        }),
      ],
      framesOmitted: null,
    });

    expect(stacktrace?.frames).toEqual([
      {
        filename: "app/models.py",
        function: "save",
        lineNo: 10,
        inApp: true,
        contextLine: "line 10",
      },
      {
        filename: "site-packages/requests/api.py",
        function: "post",
        lineNo: 20,
        contextLine: "line 20",
      },
      {
        filename: "app/payments.py",
        function: "charge",
        lineNo: 30,
        inApp: true,
        contextLine: "line 30",
        preContext: ["line 27", "line 28", "line 29"],
        postContext: ["line 31", "line 32", "line 33"],
        vars: { amount: 42 },
      },
      {
        filename: "site-packages/urllib3/connection.py",
        function: "connect",
        lineNo: 40,
        contextLine: "line 40",
      },
    ]);
  });

  it("keeps context and vars off every frame when detail is off", () => {
    const stacktrace = mapStructuredStacktrace(
      {
        frames: [
          sentryFrame({
            filename: "app/payments.py",
            lineNo: 30,
            inApp: true,
            context: context(30),
            vars: { amount: 42 },
          }),
        ],
        framesOmitted: null,
      },
      { detail: false },
    );

    expect(stacktrace?.frames).toEqual([
      {
        filename: "app/payments.py",
        lineNo: 30,
        inApp: true,
        contextLine: "line 30",
      },
    ]);
  });

  it("cuts a large variable to 200 characters of JSON", () => {
    const rows = Array.from({ length: 50 }, (_, index) => ({
      id: index,
      email: `user${index}@example.com`,
    }));
    const stacktrace = mapStructuredStacktrace({
      frames: [
        sentryFrame({
          filename: "app/export.py",
          lineNo: 5,
          inApp: true,
          vars: { rows, count: 50, label: "export" },
        }),
      ],
      framesOmitted: null,
    });

    const vars = stacktrace?.frames[0]?.vars;
    expect(vars?.["count"]).toBe(50);
    expect(vars?.["label"]).toBe("export");
    expect(vars?.["rows"]).toBe(`${JSON.stringify(rows).slice(0, 200)}…`);
  });

  it("keeps vars on a detail frame that has no line number", () => {
    const stacktrace = mapStructuredStacktrace({
      frames: [
        sentryFrame({
          function: "handle_request",
          module: "app.views",
          inApp: true,
          vars: { user_id: 42 },
        }),
      ],
      framesOmitted: null,
    });

    expect(stacktrace?.frames[0]).toEqual({
      function: "handle_request",
      module: "app.views",
      inApp: true,
      vars: { user_id: 42 },
    });
  });

  describe("collapseLibraryFrames", () => {
    const library = (name: string) =>
      sentryFrame({ function: name, module: "net/http" });
    const app = (name: string) =>
      sentryFrame({ function: name, module: "example.com/api", inApp: true });

    it("keeps in-app frames and their neighbors and counts the rest", () => {
      const stacktrace = mapStructuredStacktrace(
        {
          frames: [
            library("goexit"),
            library("serve"),
            library("ServeHTTP"),
            library("chi.routeHTTP"),
            app("handleOrder"),
            app("loadOrder"),
            library("sql.Query"),
            library("sql.conn"),
            library("pq.send"),
          ],
          framesOmitted: null,
        },
        { collapseLibraryFrames: true },
      );

      expect(stacktrace?.frames.map((frame) => frame.function)).toEqual([
        "chi.routeHTTP",
        "handleOrder",
        "loadOrder",
        "sql.Query",
      ]);
      expect(stacktrace?.libraryFramesOmitted).toBe(5);
      expect(structuredStacktraceSchema.parse(stacktrace)).toEqual(stacktrace);
    });

    it("keeps the most recent frames of a stack with no in-app frame", () => {
      const stacktrace = mapStructuredStacktrace(
        {
          frames: Array.from({ length: 25 }, (_, index) =>
            library(`frame${index}`),
          ),
          framesOmitted: null,
        },
        { collapseLibraryFrames: true },
      );

      expect(stacktrace?.frames.map((frame) => frame.function)).toEqual(
        Array.from({ length: 10 }, (_, index) => `frame${index + 15}`),
      );
      expect(stacktrace?.libraryFramesOmitted).toBe(15);
    });

    it("leaves libraryFramesOmitted out when nothing was left out", () => {
      const stacktrace = mapStructuredStacktrace(
        {
          frames: [library("ServeHTTP"), app("handleOrder")],
          framesOmitted: null,
        },
        { collapseLibraryFrames: true },
      );

      expect(stacktrace?.frames).toHaveLength(2);
      expect(stacktrace).not.toHaveProperty("libraryFramesOmitted");
    });
  });
});
