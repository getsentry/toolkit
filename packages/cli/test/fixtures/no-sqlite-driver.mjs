// Preloaded with `--import` to run the CLI as on Node.js < 22.15 without
// `@sentry/cli-sqlite-wasm`: the WASM driver is forced and its package can't
// be found, so there is no SQLite driver at all.
import Module from "node:module";
import { __setDriverForTests } from "../../src/lib/db/sqlite.ts";

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "@sentry/cli-sqlite-wasm") {
    throw Object.assign(new Error(`Cannot find module '${request}'`), {
      code: "MODULE_NOT_FOUND",
    });
  }
  return resolveFilename.call(this, request, ...rest);
};

__setDriverForTests("wasm");
