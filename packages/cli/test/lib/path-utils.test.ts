/**
 * Tests for the shared path containment and reference helpers.
 */

import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  isPathInside,
  isRemoteUrl,
  resolveLocalReference,
} from "../../src/lib/path-utils.js";

describe("isPathInside", () => {
  test("accepts the root itself and paths below it", () => {
    expect(isPathInside("/dist", "/dist")).toBe(true);
    expect(isPathInside("/dist", "/dist/app/main.js")).toBe(true);
    expect(isPathInside("/dist/", "/dist/app")).toBe(true);
  });

  test("rejects parents, siblings and prefix look-alikes", () => {
    expect(isPathInside("/dist", "/")).toBe(false);
    expect(isPathInside("/dist", "/dist-backup/app.js")).toBe(false);
    expect(isPathInside("/dist", "/dist/../etc/passwd")).toBe(false);
  });

  test("treats a name starting with two dots as a child", () => {
    expect(isPathInside("/dist", "/dist/..config")).toBe(true);
  });

  test("resolves relative paths against the working directory", () => {
    expect(isPathInside(".", join(process.cwd(), "src"))).toBe(true);
  });
});

describe("isRemoteUrl", () => {
  test("matches http and https only", () => {
    expect(isRemoteUrl("https://cdn.example.com/app.wasm")).toBe(true);
    expect(isRemoteUrl("http://cdn.example.com/app.wasm")).toBe(true);
    expect(isRemoteUrl("app.debug.wasm")).toBe(false);
    expect(isRemoteUrl("/abs/app.debug.wasm")).toBe(false);
  });
});

describe("resolveLocalReference", () => {
  test("resolves relative references against the referring file", () => {
    expect(resolveLocalReference("/dist/app.wasm", "../symbols/app.wasm")).toBe(
      resolve("/symbols/app.wasm"),
    );
  });

  test("keeps absolute references and drops remote ones", () => {
    expect(resolveLocalReference("/dist/app.wasm", "/abs/app.wasm")).toBe(
      resolve("/abs/app.wasm"),
    );
    expect(
      resolveLocalReference("/dist/app.wasm", "https://cdn/app.wasm"),
    ).toBeNull();
  });
});
