import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getEventExceptions } from "@/lib/exceptions.ts";
import { getEventMetadata } from "@/lib/spotlight.ts";
import { ExceptionOverview } from "./exception-overview.tsx";

afterEach(cleanup);

test("renders exception messages and source as escaped text", () => {
  const value = '<img src=x onerror="alert(1)">';
  const source = '<script>alert("stack")</script>';
  const { container } = render(
    <ExceptionOverview
      exceptions={getEventExceptions({
        exception: {
          values: [
            {
              type: "Error",
              value,
              stacktrace: {
                frames: [
                  {
                    filename: "/app/view.ts",
                    function: "render",
                    context_line: source,
                  },
                ],
              },
            },
          ],
        },
      })}
    />,
  );
  expect(
    screen.getByRole("heading", { name: `Error: ${value}` }),
  ).not.toBeNull();
  expect(screen.getByText(source)).not.toBeNull();
  expect(container.querySelector("script, img")).toBeNull();
});

test("titles a coloured event message like the list, without ANSI escapes", () => {
  const event = {
    message: "\u001b[31mCheckout retry limit reached\u001b[0m",
    exception: { values: [{ value: "Checkout retry limit reached" }] },
  };
  const listTitle = getEventMetadata(event, "event").title;
  expect(listTitle).toBe("Checkout retry limit reached");
  render(<ExceptionOverview exceptions={getEventExceptions(event)} />);
  expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(listTitle);
  expect(event.message).toContain("\u001b[31m");
});

test("explains when the SDK supplied an exception without frames", () => {
  render(
    <ExceptionOverview
      exceptions={getEventExceptions({
        exception: { values: [{ value: "Request rejected" }] },
      })}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "Request rejected" }),
  ).not.toBeNull();
  expect(screen.getByText("No stack trace captured.")).not.toBeNull();
});

test("does not label unrelated or aggregate SDK exceptions as a cause", () => {
  render(
    <ExceptionOverview
      exceptions={getEventExceptions({
        exception: {
          values: [
            {
              type: "Error",
              value: "One request failed",
              mechanism: { source: "errors[0]" },
            },
            { type: "AggregateError", value: "Several requests failed" },
          ],
        },
      })}
    />,
  );
  expect(screen.getByText("Additional exception")).not.toBeNull();
  expect(screen.queryByText("Caused by")).toBeNull();
});

test("opens the top in-app frame with its culprit line and keeps library frames closed", () => {
  render(
    <ExceptionOverview
      exceptions={getEventExceptions({
        exception: {
          values: [
            {
              type: "TypeError",
              value: "Payment method is missing",
              stacktrace: {
                frames: [
                  {
                    filename: "/app/node_modules/express/lib/router/layer.js",
                    function: "Layer.handle",
                    lineno: 95,
                    colno: 5,
                    in_app: false,
                    pre_context: ["  try {"],
                    context_line: "    fn(req, res, next);",
                    post_context: ["  } catch (err) {"],
                  },
                  {
                    filename: "/app/checkout.ts",
                    function: "submitOrder",
                    lineno: 42,
                    colno: 7,
                    in_app: true,
                    pre_context: ["if (!paymentMethod) {"],
                    context_line:
                      'throw new TypeError("Payment method is missing");',
                    post_context: ["}"],
                  },
                ],
              },
            },
          ],
        },
      })}
    />,
  );
  const culprit = screen.getByText("submitOrder").closest("li");
  expect(culprit?.textContent).toContain("/app/checkout.ts:42:7");
  expect(culprit?.textContent).toContain("In app");
  const current = culprit?.querySelector('[aria-current="location"]');
  expect(current?.textContent).toBe(
    '42throw new TypeError("Payment method is missing");',
  );
  expect(culprit?.textContent).toContain("41if (!paymentMethod) {");

  const library = screen.getByText("Layer.handle").closest("li");
  expect(library?.textContent).toContain("layer.js:95:5");
  expect(library?.textContent).not.toContain("fn(req, res, next);");
  fireEvent.click(screen.getByRole("button", { name: /Layer\.handle/ }));
  expect(library?.textContent).toContain("fn(req, res, next);");
});
