// Preloaded with `--import` to run the CLI as on Node.js < 22.15 without
// `@sentry/cli-sqlite-wasm`: no SQLite driver at all.
import { __setDriverForTests } from "../../src/lib/db/sqlite.ts";

__setDriverForTests("missing");
