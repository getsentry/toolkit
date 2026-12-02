/**
 * Prepare WebAssembly modules for Sentry symbolication.
 *
 * A module compiled with DWARF carries its debug info inline, which is far too
 * large to ship to users and useless to Sentry unless uploaded separately.
 * Preparing a module splits it in two: a `*.debug.wasm` companion retaining
 * every section, and a deployable module with the `.debug_*` sections removed.
 * Both carry the same `build_id`, which is how Sentry matches a stack frame to
 * its debug file.
 *
 * The companion must keep the Code section: DWARF addresses are relative to it,
 * so a companion without it cannot be symbolicated. This mirrors the split
 * performed by Symbolicator's `wasm-split`, so companions produced by either
 * tool are interchangeable in Sentry.
 */

import { constants } from "node:fs";
import {
  access,
  type FileHandle,
  mkdir,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { mapBounded } from "../fan-out.js";
import { logger } from "../logger.js";
import { isPathInside, resolveLocalReference } from "../path-utils.js";
import { replaceFile } from "../replace-file.js";
import { CONCURRENCY_LIMIT } from "../scan/index.js";
import {
  assertWasmHeader,
  BUILD_ID_SECTION,
  decodeExternalDebugInfo,
  EXTERNAL_DEBUG_INFO_SECTION,
  encodeModule,
  isCodeSection,
  isDebugSection,
  isExternalDebugInfoSection,
  isNameSection,
  parseSections,
  readCustomHeader,
  readSectionFrame,
  WASM_HEADER_LENGTH,
  WasmParseError,
  type WasmSection,
} from "./binary.js";
import {
  buildIdFromSections,
  formatBuildId,
  randomBuildId,
} from "./build-id.js";
import { splitWasm } from "./split.js";
import { ensureBuildIdOnDisk, stampBuildId } from "./stamp.js";

const log = logger.withTag("wasm.prepare");

/** Suffix identifying a debug companion produced by this command. */
const COMPANION_SUFFIX = ".debug.wasm";

/**
 * Stands in for the build id in a dry-run companion name.
 *
 * A module carrying no id yet, and given none explicitly, gets a random one on
 * the real run. The name is therefore unknowable, and the shape of it is the
 * useful answer.
 */
const BUILD_ID_PLACEHOLDER = "<build-id>";

/** Trailing `.wasm` extension, in any case. */
const WASM_EXTENSION = /\.wasm$/i;

/** How much debug information a module actually carries. */
export type DebugQuality =
  /** Inline DWARF: can be split into a companion. */
  | "dwarf"
  /** Points at an external companion that was not found locally. */
  | "external-debug-info"
  /** Function names only: no line-level symbolication. */
  | "symtab"
  /** No debug information at all. */
  | "none";

/** What preparation did, or would do, to a module. */
export type PrepareAction =
  /** Module was split; a companion was written. */
  | "split"
  /** Module would be split, but `--dry-run` suppressed all writes. */
  | "would-split"
  /** A companion with a matching build id already exists. */
  | "already-prepared"
  /** Module is not splittable; a warning explains why. */
  | "skipped";

/** What a module contains, as far as debug information is concerned. */
export type WasmInspection = {
  /** Classification driving the prepare decision. */
  quality: DebugQuality;
  /** Existing build id, or `null` when the module has none. */
  buildId: Uint8Array | null;
  /** Whether a Code section is present. */
  hasCode: boolean;
  /** URL from `external_debug_info`, if the module carries one. */
  externalDebugInfo: string | null;
};

/** Outcome of preparing a single module. */
export type PrepareResult = {
  /** Path of the module that was inspected. */
  path: string;
  /** What preparation did. */
  action: PrepareAction;
  /** Debug classification of the module as found on disk. */
  quality: DebugQuality;
  /** Effective build id in hex, absent only when a dry run skipped stamping. */
  buildId?: string;
  /** Path of the companion, when one was written or already existed. */
  companion?: string;
  /** Why the module was skipped, when it was. */
  warning?: string;
  /** What to try next, when the skip looks like a build configuration issue. */
  recommendation?: string;
};

/** Outcome of a whole `debug-files wasm-upload` run. */
export type PrepareCommandResult = {
  /** Organization slug. Omitted when nothing was uploaded. */
  org?: string;
  /** Project slug. Omitted when nothing was uploaded. */
  project?: string;
  /** Whether companions were actually uploaded. */
  uploaded: boolean;
  /** Per-module outcome. */
  modules: PrepareResult[];
  /** Number of debug files uploaded: companions, plus any source bundles. */
  filesUploaded: number;
};

/** Options controlling preparation of one file. */
export type PrepareOptions = {
  /** Inspect and classify without writing anything. */
  dryRun?: boolean | undefined;
  /** Directory for companions. Defaults to alongside the input. */
  outDir?: string | undefined;
  /** Build id to inject when a module has none. Defaults to a random UUID. */
  buildId?: Uint8Array | undefined;
  /** Also drop the `name` section from split deployable modules. */
  stripNames?: boolean | undefined;
  /**
   * Scanned paths an `external_debug_info` pointer may lead into, besides the
   * module's own directory and `outDir`.
   */
  roots?: readonly string[] | undefined;
  /**
   * Companions more than one scanned module points at. They are never repaired,
   * since one id cannot belong to several modules.
   */
  sharedCompanions?: ReadonlySet<string> | undefined;
  /**
   * Modules whose companion path an earlier scanned module already claims,
   * mapped to that module (see {@link findCompanionCollisions}). They are
   * skipped rather than split.
   */
  companionClaims?: ReadonlyMap<string, string> | undefined;
};

/**
 * Whether a quality means the module was built with DWARF.
 *
 * Mirrors `DebugQuality::has_dwarf`: a module pointing at an external companion
 * counts, because the debug info exists somewhere even when it was not found
 * locally. This is a statement about the build, not about whether Sentry can
 * reach the debug info — callers that need the latter must also check that the
 * companion resolved.
 */
export function hasDwarfQuality(quality: DebugQuality): boolean {
  return quality === "dwarf" || quality === "external-debug-info";
}

/** `<stem>.<build_id hex>.debug.wasm`, the name {@link companionPath} writes. */
const OWN_COMPANION_NAME = /\.[0-9a-f]{8,}\.debug\.wasm$/i;

/**
 * Whether a path names a debug companion produced by this command.
 *
 * Only the `<stem>.<build_id>.debug.wasm` shape counts. A plain
 * `app.debug.wasm` may be a debug build rather than a companion; callers that
 * could destroy a companion by mistaking it for a module resolve those with
 * {@link findCustomCompanions}.
 */
export function isDebugCompanionPath(path: string): boolean {
  return OWN_COMPANION_NAME.test(basename(path));
}

/** Whether a path is named like a companion without carrying a build id. */
function isCompanionLikePath(path: string): boolean {
  return (
    basename(path).toLowerCase().endsWith(COMPANION_SUFFIX) &&
    !isDebugCompanionPath(path)
  );
}

/**
 * Whether a file starts with the WebAssembly magic bytes and version.
 *
 * @throws If the file cannot be opened or read.
 */
export async function hasWasmHeader(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    assertWasmHeader(await readAt(file, 0, WASM_HEADER_LENGTH));
    return true;
  } catch (error) {
    if (error instanceof WasmParseError) {
      return false;
    }
    throw error;
  } finally {
    await file.close();
  }
}

/**
 * Companion path for a module: `app.wasm` becomes `app.<build_id>.debug.wasm`.
 *
 * @param wasmPath - Path of the input module.
 * @param buildId - Effective build id in hex, as both files will carry it.
 * @param outDir - Directory to place the companion in, or omitted for
 *   alongside the input.
 */
export function companionPath(
  wasmPath: string,
  buildId: string,
  outDir?: string,
): string {
  const stem = basename(wasmPath).replace(WASM_EXTENSION, "");
  const fileName = `${stem}.${buildId}${COMPANION_SUFFIX}`;
  return join(outDir ?? dirname(wasmPath), fileName);
}

/**
 * `<stem>.debug.wasm` beside a module, the `wasm-split -d` name, in the case the
 * module's own extension uses.
 */
function splitCompanionPath(wasmPath: string): string {
  const name = basename(wasmPath);
  const extension = WASM_EXTENSION.exec(name)?.[0] ?? ".wasm";
  const stem = name.replace(WASM_EXTENSION, "");
  const debug = extension === extension.toUpperCase() ? ".DEBUG" : ".debug";
  return join(dirname(wasmPath), stem + debug + extension);
}

/**
 * Path relative to the module, for its `external_debug_info` section.
 *
 * The pointer is stored in the module and read on any OS, so it always uses `/`.
 */
function externalDebugInfoPath(wasmPath: string, companion: string): string {
  return relative(dirname(wasmPath), companion).split(sep).join("/");
}

/**
 * Drop any `external_debug_info` pointer a previous tool left on a module.
 *
 * The split appends a pointer to the new companion. Keeping the old one too
 * would leave two, and readers disagree on which to follow.
 */
function withoutExternalDebugInfo(bytes: Uint8Array): Uint8Array {
  const sections = parseSections(bytes);
  const kept = sections.filter(
    (section) => !isExternalDebugInfoSection(section),
  );
  return kept.length === sections.length ? bytes : encodeModule(kept);
}

/** Which debug-relevant sections a module turned out to contain. */
type SectionSurvey = {
  hasDwarf: boolean;
  hasNameSection: boolean;
  hasCode: boolean;
  externalDebugInfo: string | null;
};

/** What one section contributes to the survey. */
function surveySection(section: WasmSection): Partial<SectionSurvey> {
  if (isCodeSection(section)) {
    return { hasCode: true };
  }
  if (!section.contents) {
    return {};
  }
  if (isNameSection(section)) {
    return { hasNameSection: true };
  }
  if (isExternalDebugInfoSection(section)) {
    return { externalDebugInfo: decodeExternalDebugInfo(section.contents) };
  }
  return isDebugSection(section) ? { hasDwarf: true } : {};
}

/**
 * Reduce a survey to a single quality, best first.
 *
 * Inline DWARF outranks an external pointer, which outranks names alone.
 */
function classifyDebugQuality(found: SectionSurvey): DebugQuality {
  if (found.hasDwarf) {
    return "dwarf";
  }
  if (found.externalDebugInfo) {
    return "external-debug-info";
  }
  return found.hasNameSection ? "symtab" : "none";
}

/**
 * Classify a module's debug information.
 *
 * @param bytes - Complete module bytes.
 * @returns What the module contains.
 * @throws {WasmParseError} If the buffer is not a well-formed module.
 */
export function inspectWasm(bytes: Uint8Array): WasmInspection {
  return inspectSections(parseSections(bytes));
}

/** Classify a module's debug information from its parsed sections. */
function inspectSections(sections: WasmSection[]): WasmInspection {
  // Later sections win, so a module's last pointer is the one followed.
  const found = sections.reduce<SectionSurvey>(
    (survey, section) => ({ ...survey, ...surveySection(section) }),
    {
      hasDwarf: false,
      hasNameSection: false,
      hasCode: false,
      externalDebugInfo: null,
    },
  );

  return {
    quality: classifyDebugQuality(found),
    buildId: buildIdFromSections(sections),
    hasCode: found.hasCode,
    externalDebugInfo: found.externalDebugInfo,
  };
}

/**
 * Read a companion's build id off disk.
 *
 * @returns The id, or `null` when the file is missing, unparseable, carries no
 *   DWARF, or has no readable `build_id`. Callers treat all four the same way:
 *   there is no usable companion here to match against.
 * @throws If the file exists but cannot be read.
 */
async function readCompanionBuildId(path: string): Promise<Uint8Array | null> {
  try {
    const companion = await inspectWasmFile(path);
    return companion.quality === "dwarf" ? companion.buildId : null;
  } catch (error) {
    if (
      error instanceof WasmParseError ||
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      log.debug(`No usable companion at ${path}`, error);
      return null;
    }
    throw error;
  }
}

/** Whether two build ids are byte-identical. */
function buildIdsMatch(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a !== null && b !== null && Buffer.from(a).equals(b);
}

/** Explain why a module of the given quality cannot be split. */
function skipWarning(quality: DebugQuality): string | null {
  switch (quality) {
    case "dwarf":
      return null;
    case "external-debug-info":
      return "has external_debug_info but no local companion with matching build_id";
    case "symtab":
      return "no line-level symbolication (name/symtab only)";
    default:
      return "no debug information; rebuild with DWARF (Emscripten -g, wasm-pack dwarf-debug-info)";
  }
}

/**
 * Suggest a next step for a skip the build can actually fix.
 *
 * Only missing or insufficient debug info points at the build: a module the
 * compiler never emitted DWARF for, or one carrying names alone. An already
 * stripped module and a dangling companion pointer are pipeline problems, so
 * they get no suggestion here.
 */
function skipRecommendation(quality: DebugQuality): string | null {
  if (quality === "symtab" || quality === "none") {
    return "verify build flags emit DWARF";
  }
  return null;
}

/**
 * Resolve an `external_debug_info` URL to a local file this run may read,
 * stamp, and upload.
 *
 * Only pointers inside the scanned paths, the module's own directory, or
 * `outDir` are followed. Any other pointer is treated like a remote URL.
 */
function localExternalDebugPath(
  wasmPath: string,
  url: string,
  options: PrepareOptions,
): string | null {
  const path = resolveLocalReference(wasmPath, url);
  if (!path) {
    return null;
  }
  const roots = [dirname(wasmPath), ...(options.roots ?? [])];
  if (options.outDir) {
    roots.push(options.outDir);
  }
  if (roots.some((root) => isPathInside(root, path))) {
    return path;
  }
  log.warn(
    `Not following the external_debug_info of ${wasmPath}: ${url} is outside the scanned paths. If an earlier run used --out-dir, pass the same --out-dir again.`,
  );
  return null;
}

/** Bytes read per section header: id, length, name length, and the name. */
const SECTION_PROBE_LENGTH = 32;

/** Read up to `length` bytes of an open file, starting at `position`. */
async function readAt(
  file: FileHandle,
  position: number,
  length: number,
): Promise<Uint8Array> {
  const buffer = new Uint8Array(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** Custom sections whose payload the on-disk survey reads. */
const SURVEYED_PAYLOADS = new Set([
  BUILD_ID_SECTION,
  EXTERNAL_DEBUG_INFO_SECTION,
]);

/**
 * {@link inspectWasm} for a module on disk, without loading the module.
 *
 * Walks section headers and reads only the small `build_id` and
 * `external_debug_info` payloads, seeking past the rest, so a module carrying
 * hundreds of megabytes of DWARF costs a few small reads.
 *
 * @throws {WasmParseError} If the file is not a well-formed module envelope.
 */
async function inspectWasmFile(path: string): Promise<WasmInspection> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    assertWasmHeader(await readAt(file, 0, WASM_HEADER_LENGTH));
    const sections: WasmSection[] = [];
    let offset = WASM_HEADER_LENGTH;
    while (offset < size) {
      const frame = readSectionFrame(
        // oxlint-disable-next-line no-await-in-loop -- each section frame starts where the previous one ends
        await readAt(file, offset, SECTION_PROBE_LENGTH),
      );
      const payloadOffset = offset + frame.headerLength;
      offset = payloadOffset + frame.payloadLength;
      if (offset > size) {
        throw new WasmParseError("section runs past the end of the file");
      }
      const section: WasmSection = { id: frame.id, payload: new Uint8Array(0) };
      if (frame.name !== undefined && SURVEYED_PAYLOADS.has(frame.name)) {
        // oxlint-disable-next-line no-await-in-loop -- each section frame starts where the previous one ends
        section.payload = await readAt(
          file,
          payloadOffset,
          frame.payloadLength,
        );
        Object.assign(section, readCustomHeader(frame.id, section.payload));
      } else if (frame.name !== undefined) {
        // Classification only asks whether other named sections exist, so
        // their payloads stay on disk.
        section.name = frame.name;
        section.contents = section.payload;
      }
      sections.push(section);
    }
    return inspectSections(sections);
  } finally {
    await file.close();
  }
}

/**
 * Read a module's `external_debug_info` pointer without loading the module.
 *
 * @returns The pointer {@link inspectWasm} would report, or `null` when there
 *   is none or the file is unreadable or malformed. Malformed modules are
 *   reported when they are prepared, so they are not reported here.
 */
async function readExternalDebugInfoFromFile(
  path: string,
): Promise<string | null> {
  try {
    return (await inspectWasmFile(path)).externalDebugInfo;
  } catch (error) {
    log.debug(`No readable external_debug_info in ${path}`, error);
    return null;
  }
}

/**
 * Paths another candidate names as its debug companion.
 *
 * A companion with a custom name looks like any module carrying DWARF, so a
 * scan would split it and strip the debug info its deployable points at. Only
 * the deployable's `external_debug_info` gives it away, so every candidate's
 * pointer is read before anything is split. A companion scanned without its
 * deployable still cannot be recognized.
 *
 * @param paths - Absolute paths of the scanned modules.
 * @returns Absolute paths of the referenced companions. Remote URLs and
 *   modules pointing at themselves contribute nothing.
 */
export async function findReferencedCompanions(
  paths: string[],
): Promise<Set<string>> {
  return new Set((await countCompanionReferences(paths)).keys());
}

/** How many of the scanned modules point at each referenced companion. */
async function countCompanionReferences(
  paths: string[],
): Promise<Map<string, number>> {
  const urls = await mapBounded(
    paths,
    (path) => readExternalDebugInfoFromFile(path),
    CONCURRENCY_LIMIT,
  );
  const counts = new Map<string, number>();
  for (const [index, path] of paths.entries()) {
    const url = urls[index];
    const companion = url && resolveLocalReference(path, url);
    if (companion && resolve(companion) !== resolve(path)) {
      const key = resolve(companion);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/** Scanned paths that must not be prepared as modules. */
type CustomCompanions = {
  /** Known companions of another scanned module. */
  companions: Set<string>;
  /** `*.debug.wasm` files that may be companions but can't be matched. */
  ambiguous: Set<string>;
  /** Companions more than one scanned module points at. */
  shared: Set<string>;
};

/** Read a module's build id as hex, or `null` when it has none or is unreadable. */
async function readBuildIdHex(path: string): Promise<string | null> {
  try {
    const { buildId } = await inspectWasmFile(path);
    return buildId ? formatBuildId(buildId) : null;
  } catch (error) {
    log.debug(`No readable build_id in ${path}`, error);
    return null;
  }
}

/**
 * Find scanned paths that are companions of another module, not modules.
 *
 * A companion is a complete copy of its module, so it looks like any module
 * carrying DWARF, and splitting it would strip the debug info its deployable
 * points at. A path counts as a companion when:
 * - another candidate's `external_debug_info` names it, or
 * - it is `<stem>.debug.wasm` (the `wasm-split -d` convention) next to a
 *   `<stem>.wasm` carrying the same build id. The pointer alone misses this
 *   when it is a remote URL.
 *
 * A `<stem>.debug.wasm` whose sibling carries a different build id is a
 * separate build, so it is prepared like any module. One with no sibling can't
 * be told apart and is reported as ambiguous: skipping it costs an upload,
 * while splitting a companion would lose its DWARF.
 *
 * @param paths - Absolute paths of the scanned modules
 */
export async function findCustomCompanions(
  paths: string[],
): Promise<CustomCompanions> {
  const references = await countCompanionReferences(paths);
  const companions = new Set(references.keys());
  const shared = new Set(
    [...references].filter(([, count]) => count > 1).map(([path]) => path),
  );
  const ambiguous = new Set<string>();
  // Keyed with a lower-case extension so `app.WASM` pairs with `app.debug.wasm`.
  const scanned = new Map(
    paths.map((path) => {
      const absolute = resolve(path);
      return [absolute.replace(WASM_EXTENSION, ".wasm"), absolute] as const;
    }),
  );
  const pairs: { absolute: string; sibling: string }[] = [];
  for (const path of paths) {
    const absolute = resolve(path);
    if (companions.has(absolute) || !isCompanionLikePath(path)) {
      continue;
    }
    const sibling = scanned.get(
      `${absolute.slice(0, -COMPANION_SUFFIX.length)}.wasm`,
    );
    if (sibling === undefined) {
      ambiguous.add(absolute);
    } else {
      pairs.push({ absolute, sibling });
    }
  }
  const matches = await mapBounded(
    pairs,
    async ({ absolute, sibling }) => {
      const [id, siblingId] = await Promise.all([
        readBuildIdHex(absolute),
        readBuildIdHex(sibling),
      ]);
      return id !== null && id === siblingId;
    },
    CONCURRENCY_LIMIT,
  );
  for (const [index, { absolute }] of pairs.entries()) {
    if (matches[index]) {
      companions.add(absolute);
    }
  }
  return { companions, ambiguous, shared };
}

/**
 * Find DWARF modules that would write their companion to a path an earlier
 * module's split also writes.
 *
 * A split names its companion `<stem>.<build_id>.debug.wasm`, so two modules
 * with the same file name and build id that share a companion folder (as with
 * `--out-dir`) would write the same file, and the later one would replace the
 * companion the earlier one points at. Modules without a build id get a fresh
 * one each and never collide. The first module in `paths` keeps the path.
 *
 * @param paths - Scanned modules, in the order they will be prepared
 * @param outDir - Companion folder, as passed to {@link prepareWasmFile}
 * @returns Each later module's absolute path mapped to the earlier module
 */
export async function findCompanionCollisions(
  paths: string[],
  outDir?: string,
): Promise<Map<string, string>> {
  const targets = await mapBounded(
    paths,
    async (path) => ({
      path,
      target: await plannedCompanionPath(path, outDir),
    }),
    CONCURRENCY_LIMIT,
  );
  const owners = new Map<string, string>();
  const claims = new Map<string, string>();
  for (const { path, target } of targets) {
    if (target === null) {
      continue;
    }
    const owner = owners.get(target);
    if (owner === undefined) {
      owners.set(target, path);
    } else {
      claims.set(resolve(path), owner);
    }
  }
  return claims;
}

/**
 * Absolute path a split of `path` would write its companion to, or `null`
 * when the module won't be split under an id it already carries.
 */
async function plannedCompanionPath(
  path: string,
  outDir: string | undefined,
): Promise<string | null> {
  let inspection: WasmInspection;
  try {
    inspection = await inspectWasmFile(path);
  } catch (error) {
    // Reported when the module itself is prepared.
    log.debug(`Could not inspect ${path} for companion collisions`, error);
    return null;
  }
  if (inspection.quality !== "dwarf" || !inspection.buildId) {
    return null;
  }
  return resolve(
    companionPath(path, formatBuildId(inspection.buildId), outDir),
  );
}

/** An existing companion, and the quality to report for the pair. */
type ExistingCompanion = { companion: string; quality: DebugQuality };

/**
 * Detect a module that has already been prepared.
 *
 * A module counts as prepared when a companion carrying the same build id
 * exists. Re-splitting such a module would replace a good companion with one
 * holding no DWARF, so this check runs before the quality classification.
 *
 * The module's own `external_debug_info` pointer is followed first, when it
 * stays inside the scanned paths, so a companion named by another tool (as
 * `wasm-split` may produce) is still recognized. Next comes `<stem>.debug.wasm`, the `wasm-split -d` name, which
 * a remote `--external-dwarf-url` pointer can't lead to (the same pairing
 * {@link findCustomCompanions} uses). The conventional path is the fallback.
 */
async function findExistingCompanion(
  wasmPath: string,
  inspection: WasmInspection,
  expectedCompanion: string,
  options: PrepareOptions,
): Promise<ExistingCompanion | null> {
  if (!inspection.buildId) {
    return null;
  }

  if (inspection.externalDebugInfo) {
    const referenced = localExternalDebugPath(
      wasmPath,
      inspection.externalDebugInfo,
      options,
    );
    if (
      referenced &&
      buildIdsMatch(await readCompanionBuildId(referenced), inspection.buildId)
    ) {
      return { companion: referenced, quality: "external-debug-info" };
    }
  }

  const splitCompanion = splitCompanionPath(wasmPath);
  if (
    buildIdsMatch(
      await readCompanionBuildId(splitCompanion),
      inspection.buildId,
    )
  ) {
    return { companion: splitCompanion, quality: inspection.quality };
  }

  if (
    buildIdsMatch(
      await readCompanionBuildId(expectedCompanion),
      inspection.buildId,
    )
  ) {
    return { companion: expectedCompanion, quality: inspection.quality };
  }
  return null;
}

/**
 * Stamp a module that cannot be split, and report why it was left alone.
 *
 * @returns The skip, carrying the build id the module ends up with unless a
 *   dry run left it unstamped, or `null` when the module is splittable.
 */
async function reportSkip(
  path: string,
  bytes: Uint8Array,
  inspection: WasmInspection,
  options: PrepareOptions,
): Promise<PrepareResult | null> {
  const warning = skipWarning(inspection.quality);
  if (!warning) {
    return null;
  }
  // A module pointing at an external companion is left unstamped: a random id
  // could never be reconciled with that companion once it turns up, so the
  // next run would no longer qualify it for `repairUnpairedCompanion`.
  const buildId =
    inspection.quality === "external-debug-info"
      ? inspection.buildId
      : await ensureBuildIdOnDisk(path, bytes, inspection.buildId, options);
  const recommendation = skipRecommendation(inspection.quality);
  return {
    path,
    action: "skipped",
    quality: inspection.quality,
    ...(buildId ? { buildId: formatBuildId(buildId) } : {}),
    warning,
    ...(recommendation ? { recommendation } : {}),
  };
}

/** The Code section's payload, or `null` when there is none. */
function codePayload(sections: WasmSection[]): Uint8Array | null {
  return sections.find(isCodeSection)?.payload ?? null;
}

/**
 * Why a module and the companion it names can't be given one build id.
 *
 * A companion is a copy of its module with the DWARF kept, so both carry the
 * same Code section. One that differs belongs to another build, and one that
 * several modules point at can't take a single module's id.
 *
 * @returns The warning to report, or `null` when the pair may be repaired.
 */
function pairingRefusal(
  companion: string,
  moduleBytes: Uint8Array,
  companionSections: WasmSection[],
  options: PrepareOptions,
): string | null {
  if (options.sharedCompanions?.has(resolve(companion))) {
    return "companion is named by several modules; not reconciling build_id";
  }
  const moduleCode = codePayload(parseSections(moduleBytes));
  const companionCode = codePayload(companionSections);
  if (
    !(
      moduleCode &&
      companionCode &&
      Buffer.from(moduleCode).equals(companionCode)
    )
  ) {
    return "companion's code does not match the module; not reconciling build_id";
  }
  return null;
}

/**
 * Give a module and the companion it names a shared build id.
 *
 * A module carrying `external_debug_info` but no build id was split by a tool
 * that never stamped it. The pair is intact apart from the id Sentry matches
 * on, so it is repairable — and stamping the module alone would make it
 * unrepairable, since a random id can never be reconciled with the companion.
 *
 * The companion is written first. A crash between the two writes then leaves
 * the module unstamped, which the next run repairs; the reverse order would
 * leave a stamped module pointing at an unstamped companion, which reads as a
 * dangling pointer forever after.
 *
 * @returns The repaired pair, or `null` when there is nothing to repair and
 *   the caller should fall through to the normal skip path.
 */
async function repairUnpairedCompanion(
  wasmPath: string,
  bytes: Uint8Array,
  inspection: WasmInspection,
  options: PrepareOptions,
): Promise<PrepareResult | null> {
  if (!inspection.externalDebugInfo) {
    return null;
  }
  const companion = localExternalDebugPath(
    wasmPath,
    inspection.externalDebugInfo,
    options,
  );
  // A remote URL, or a path outside the scanned paths, names no file this run
  // may stamp.
  if (!companion) {
    return null;
  }

  let companionBytes: Uint8Array;
  let companionSections: WasmSection[];
  try {
    companionBytes = await readFile(companion);
    companionSections = parseSections(companionBytes);
  } catch (error) {
    log.debug(`No usable companion at ${companion}`, error);
    return null;
  }
  const companionInspection = inspectSections(companionSections);

  // Without DWARF the companion is not a debug file, so pairing with it would
  // upload nothing useful under an id the module now claims.
  if (companionInspection.quality !== "dwarf") {
    return null;
  }

  const refusal = pairingRefusal(companion, bytes, companionSections, options);
  if (refusal) {
    return {
      path: wasmPath,
      action: "skipped",
      quality: "external-debug-info",
      warning: refusal,
    };
  }

  const adopted = companionInspection.buildId;
  const buildId = adopted ?? options.buildId ?? randomBuildId();

  if (options.dryRun) {
    return {
      path: wasmPath,
      action: "already-prepared",
      quality: "external-debug-info",
      // A generated id does not exist yet; only report one already on disk.
      ...(adopted ? { buildId: formatBuildId(adopted) } : {}),
      companion,
      warning: "would reconcile build_id with companion",
    };
  }

  if (!adopted) {
    await replaceFile(companion, stampBuildId(companionBytes, buildId).module);
  }
  await replaceFile(wasmPath, stampBuildId(bytes, buildId).module);

  return {
    path: wasmPath,
    action: "already-prepared",
    quality: "external-debug-info",
    buildId: formatBuildId(buildId),
    companion,
    warning: adopted
      ? "reconciled build_id with companion"
      : "reconciled build_id with companion (stamped both files)",
  };
}

/**
 * Report the split a dry run stopped short of performing.
 *
 * The companion is named after the build id, so a module carrying none — and
 * given none explicitly — has no name to report: the real run will mint a
 * random id. Reporting a name built from an id generated here would name a file
 * that never appears, so the placeholder stands in and the preview shows the
 * shape of the name instead.
 */
function reportWouldSplit(
  path: string,
  inspection: WasmInspection,
  options: PrepareOptions,
): PrepareResult {
  const settled = inspection.buildId ?? options.buildId;
  const name = settled ? formatBuildId(settled) : BUILD_ID_PLACEHOLDER;
  return {
    path,
    action: "would-split",
    quality: inspection.quality,
    ...(settled ? { buildId: formatBuildId(settled) } : {}),
    companion: companionPath(path, name, options.outDir),
  };
}

/**
 * Classify and, where possible, split a single `.wasm` file.
 *
 * Modules that cannot be split are stamped with a build id and reported with a
 * warning rather than failing the run, so a scan over a build directory does
 * not stop at the first module lacking DWARF.
 *
 * @param path - Path of the module to prepare.
 * @param options - Dry-run, output directory, and stripping behaviour.
 * @returns What was done, including the companion path when one was produced.
 */
export async function prepareWasmFile(
  path: string,
  options: PrepareOptions = {},
): Promise<PrepareResult> {
  // One module failing must not stop the rest of a scan from being prepared
  // and uploaded.
  try {
    return await prepareModule(path, options);
  } catch (error) {
    log.debug(`Could not prepare ${path}`, error);
    return {
      path,
      action: "skipped",
      quality: "none",
      warning: `could not prepare: ${(error as Error).message}`,
    };
  }
}

/** {@link prepareWasmFile}, throwing when a read or write fails. */
async function prepareModule(
  path: string,
  options: PrepareOptions,
): Promise<PrepareResult> {
  if (isDebugCompanionPath(path)) {
    return {
      path,
      action: "skipped",
      quality: "dwarf",
      warning:
        "already a debug companion (<stem>.<build_id>.debug.wasm); skipping",
    };
  }

  const bytes = await readFile(path);
  let inspection: WasmInspection;
  try {
    inspection = inspectWasm(bytes);
  } catch (error) {
    return {
      path,
      action: "skipped",
      quality: "none",
      warning: `not a valid WASM module: ${(error as Error).message}`,
    };
  }

  // Naming a companion takes the id it will carry, so the conventional path
  // only exists once the module has one.
  const knownCompanion = inspection.buildId
    ? companionPath(path, formatBuildId(inspection.buildId), options.outDir)
    : null;

  if (inspection.quality !== "dwarf" && knownCompanion) {
    const existing = await findExistingCompanion(
      path,
      inspection,
      knownCompanion,
      options,
    );
    if (existing) {
      return {
        path,
        action: "already-prepared",
        quality: existing.quality,
        buildId: formatBuildId(inspection.buildId as Uint8Array),
        companion: existing.companion,
      };
    }
  }

  // Repair before skipping: an unstamped module with a companion is a pair a
  // previous tool left half-finished, not a module that cannot be prepared.
  if (!inspection.buildId && inspection.quality === "external-debug-info") {
    const repaired = await repairUnpairedCompanion(
      path,
      bytes,
      inspection,
      options,
    );
    if (repaired) {
      return repaired;
    }
  }

  const skipped = await reportSkip(path, bytes, inspection, options);
  if (skipped) {
    return skipped;
  }

  const claimedBy = options.companionClaims?.get(resolve(path));
  if (claimedBy !== undefined) {
    return {
      path,
      action: "skipped",
      quality: inspection.quality,
      warning: `Its companion would replace the one ${claimedBy} writes, since both share a file name and build id. Prepare it separately or with a different --out-dir.`,
    };
  }

  if (options.dryRun) {
    return reportWouldSplit(path, inspection, options);
  }

  // Resolved here rather than inside the split, because the companion is named
  // after the id and the split needs that name as its pointer. An id already on
  // the module still wins: `splitWasm` ignores `buildId` when it finds one.
  const buildId = inspection.buildId ?? options.buildId ?? randomBuildId();
  const companion = companionPath(path, formatBuildId(buildId), options.outDir);

  const split = splitWasm(withoutExternalDebugInfo(bytes), {
    companion: true,
    strip: true,
    buildId,
    stripNames: options.stripNames ?? false,
    externalDebugInfo: externalDebugInfoPath(path, companion),
  });

  // The module is replaced after its companion is written, so check it can be
  // before writing anything.
  await access(path, constants.W_OK);
  await access(dirname(path), constants.W_OK);

  // Write the companion first: if the process dies between the two writes, an
  // orphan companion is recoverable, whereas a stripped module whose DWARF was
  // never saved anywhere is not.
  // `--out-dir` may name a directory that does not exist yet.
  await mkdir(dirname(companion), { recursive: true });
  await writeFile(companion, split.companion as Uint8Array);
  try {
    await replaceFile(path, split.module);
  } catch (error) {
    // The module keeps its DWARF, so the companion is not needed and would
    // only be left behind under an id the module never got.
    await rm(companion, { force: true });
    throw error;
  }

  return {
    path,
    action: "split",
    quality: inspection.quality,
    buildId: formatBuildId(split.buildId),
    companion,
  };
}

/**
 * Path to upload to Sentry for a result, if it produced one.
 *
 * Only split modules yield a debug file. A name/symtab-only module keeps its
 * `name` section in the deployable copy and runtimes resolve function names
 * from it directly, so uploading it would add nothing the stack trace does not
 * already carry.
 */
export function uploadPath(result: PrepareResult): string | null {
  if (result.action === "split" || result.action === "already-prepared") {
    return result.companion ?? null;
  }
  return null;
}
