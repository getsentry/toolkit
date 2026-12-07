// Source of the JavaScript fixture of test/e2e/symbolication.test.ts, which
// minifies it with esbuild. The test looks for the error message below.

function throwSourceMapTestError() {
  throw new Error("symbolication-e2e");
}

export function run() {
  throwSourceMapTestError();
}
