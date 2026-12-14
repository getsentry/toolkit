/**
 * esbuild plugin that lets esbuild bundle the `require()` calls inside
 * TypeScript-emitted UMD modules.
 *
 * `simple-plist` (a dependency of `xcode`, which the Apple and React Native
 * wizards import) wraps each file in a UMD factory that receives `require`
 * as a parameter: `factory(require, exports)`, then
 * `function (require, exports) { require("bplist-creator") }`. esbuild only
 * resolves calls to the free `require`, so it leaves these as runtime
 * `require()` calls. The npm package ships no dependencies and the
 * single-file binary can only `require` built-ins, so both crashed with
 * "Cannot find module 'bplist-creator'" as soon as the wizard started.
 *
 * Renaming the factory's parameter makes the calls inside refer to the
 * module's own `require`, which esbuild resolves and bundles. A file that
 * matches the filter but no longer has the UMD header fails the build, so a
 * dependency upgrade can't silently bring the crash back.
 *
 * Shared by the CLI bundles (`script/bundle.ts`, `script/build.ts`).
 */

import { readFile } from "node:fs/promises";
import type { Plugin } from "esbuild";

/** Files that use the TypeScript UMD wrapper with a `require` parameter. */
export const UMD_REQUIRE_FILTER =
  /[\\/]node_modules[\\/]simple-plist[\\/]dist[\\/][^\\/]+\.js$/;

/** TypeScript's UMD factory signature, with or without the `exports` param. */
const UMD_FACTORY_RE = /\(function \(require(?=[,)])/;

export const umdRequirePlugin: Plugin = {
  name: "umd-require",
  setup(build) {
    build.onLoad({ filter: UMD_REQUIRE_FILTER }, async (args) => {
      const source = await readFile(args.path, "utf-8");
      if (!UMD_FACTORY_RE.test(source)) {
        throw new Error(
          `umd-require: ${args.path} no longer has a UMD factory with a \`require\` parameter. Update UMD_REQUIRE_FILTER in script/lib/umd-require-plugin.ts.`,
        );
      }
      return {
        contents: source.replace(UMD_FACTORY_RE, "(function (_umdRequire"),
        loader: "js",
      };
    });
  },
};
