// AC4: no /hq code may define its own browser-facing contract dialect.
//
// Scans every source file under apps/web/app/hq (and /mini), plus any apps/api/src file
// whose path or content is about hq/delohq, plus every apps/api route a /hq or /mini
// browser file can reach through a proxy or fetch (its registration, and the local
// modules its handler calls), and flags:
//   schema_version               a schema_version key or identifier (constructors
//                                stamp it; consumers never write it)
//   local-envelope-type          a local type/interface named *Envelope/*Projection
//   camel-envelope-fields        generatedAt + observedAt together
//   snake-envelope-fields        generated_at + observed_at in a file that does
//                                not import @holocene/delohq-contracts
//   legacy-ok-dialect            an object or type literal with an `ok` key plus
//                                an `error` or `status` key
//   non-registry-payload-import  (web /hq only) any (type) import from
//                                @holocene/org-model or @holocene/modules-hermes-fleet
// Importing the contract package never exempts a whole file.
//
// Files that violate today are pinned in LEGACY_DIALECT_ALLOWLIST. The list
// can only shrink: a new violation, a new reason on a listed file, or a listed
// reason that no longer occurs all fail the test.

import assert from "node:assert/strict";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateProjectionEnvelope } from "./index.js";

// dist-test/<file>.js -> packages/delohq-contracts -> holocene root
const here = dirname(fileURLToPath(import.meta.url));
const holoceneRoot = resolve(here, "..", "..", "..");
const HQ_WEB_DIR = join(holoceneRoot, "apps", "web", "app", "hq");
// Holocene Mini's browser route mounts the same client; anything added there is the same browser surface.
const MINI_WEB_DIR = join(holoceneRoot, "apps", "web", "app", "mini");
const API_SRC_DIR = join(holoceneRoot, "apps", "api", "src");

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
// (delo)?hq, any case, not followed by a lowercase letter: matches `hq/`,
// `HQ_`, `deloHqProjection`, `hqClient`; not `hqs`-style words.
const HQ_MENTION = /(?:[Dd][Ee][Ll][Oo])?[Hh][Qq](?![a-z])/;

export const DIALECT_REASONS = [
  "schema_version",
  "local-envelope-type",
  "camel-envelope-fields",
  "snake-envelope-fields",
  "legacy-ok-dialect",
  "non-registry-payload-import"
] as const;

export type DialectReason = (typeof DIALECT_REASONS)[number];

// Holocene-root-relative, POSIX separators. Story 1.2 moves the routes onto
// envelopes; Story 1.3 moves hq-client onto the Company projection. Remove an
// entry (or a reason) as soon as it stops violating.
const LEGACY_DIALECT_ALLOWLIST: Readonly<Record<string, readonly DialectReason[]>> = {
  "apps/web/app/hq/api/action/route.ts": ["legacy-ok-dialect"],
  "apps/web/app/hq/api/org-tree/route.ts": ["legacy-ok-dialect"],
  "apps/web/app/hq/api/snapshot/route.ts": ["legacy-ok-dialect"],
  "apps/web/app/hq/hq-client.tsx": ["legacy-ok-dialect", "non-registry-payload-import"],
  // Reached through the /hq action proxy (/api/modules/hermes-fleet/...): controlAgentUnit's
  // { ok, error|status } control body (DW-34). Its envelope migration is DeloHQ Story 1.2's work.
  "apps/api/src/fleet.ts": ["legacy-ok-dialect"]
};

// The legacy { ok, error|status } literals each allowlisted file holds today, by
// shape and count. A file-level reason alone would let a second legacy body into a
// listed file unseen (fleet.ts serves several reached routes), so the literals are
// pinned too: a new one fails, and one that goes must come off its count.
const LEGACY_OK_LITERALS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "apps/web/app/hq/api/action/route.ts": { "{ ok, error, message }": 6, "{ ok, error, reason }": 1 },
  "apps/web/app/hq/api/org-tree/route.ts": { "{ ok, error, message }": 2, "{ ok, error, reason }": 1 },
  "apps/web/app/hq/api/snapshot/route.ts": { "{ ok, error, message }": 2, "{ ok, error, reason }": 1 },
  "apps/web/app/hq/hq-client.tsx": { "{ ok, status, data }": 5 },
  "apps/api/src/fleet.ts": { "{ ok, error }": 3, "{ ok, agent_id, service, action, unit, error }": 1, "{ ok, agent_id, service, action, unit, status }": 1 }
};

// Pure: how a file's legacy literals differ from its pinned counts.
export function legacyPinFailures(rel: string, violations: readonly DialectViolation[], pinned: Readonly<Record<string, number>>): string[] {
  const legacy = violations.find((v) => v.reason === "legacy-ok-dialect");
  const counts: Record<string, number> = {};
  for (const shape of legacy?.shapes ?? []) counts[shape] = (counts[shape] ?? 0) + 1;
  const failures: string[] = [];
  for (const shape of new Set([...Object.keys(counts), ...Object.keys(pinned)])) {
    const now = counts[shape] ?? 0;
    const was = pinned[shape] ?? 0;
    if (now > was) failures.push(`${rel}: new legacy literal ${shape} (${now}, pinned ${was}) — use @holocene/delohq-contracts instead`);
    else if (now < was) failures.push(`${rel}: ${shape} went from ${was} to ${now} — lower its LEGACY_OK_LITERALS count`);
  }
  return failures;
}

// ---- lexing ----------------------------------------------------------------

interface Lexed {
  // Comments removed, strings verbatim. Used for import detection.
  code: string;
  // Comments removed; a string becomes "<content>" when its content is a bare
  // identifier (so quoted keys survive) and "" otherwise. Braces inside
  // strings, templates, and regex literals are gone, so brace matching is safe.
  shape: string;
}

// No "<": in JSX, `</p>` must not start a regex literal.
const REGEX_PRECEDER = /[(,=:[!&|?{};+\-*%>~^]$|(?:^|[^\w$])(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await)$/;

export interface LexOptions {
  // .tsx/.jsx: an apostrophe between two word characters is JSX text
  // (`don't`), not the start of a string.
  jsx?: boolean;
}

export function lex(source: string, options: LexOptions = {}): Lexed {
  let code = "";
  let shape = "";
  let i = 0;
  const n = source.length;
  const emitString = (raw: string, content: string) => {
    code += raw;
    shape += /^[A-Za-z_$][\w$]*$/.test(content) ? `"${content}"` : '""';
  };
  // Skips a quoted string starting at `start`; returns the index after it.
  const skipQuoted = (start: number, quote: string): number => {
    let j = start + 1;
    while (j < n && source[j] !== quote) {
      if (source[j] === "\\") j++;
      else if (source[j] === "\n") break;
      j++;
    }
    return Math.min(j + 1, n);
  };
  // Skips a template literal, including nested ${...} with strings/templates.
  const skipTemplate = (start: number): number => {
    let j = start + 1;
    while (j < n) {
      const c = source[j];
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === "`") return j + 1;
      if (c === "$" && source[j + 1] === "{") {
        let depth = 1;
        j += 2;
        while (j < n && depth > 0) {
          const d = source[j];
          if (d === "{") depth++;
          else if (d === "}") depth--;
          else if (d === '"' || d === "'") {
            j = skipQuoted(j, d);
            continue;
          } else if (d === "`") {
            j = skipTemplate(j);
            continue;
          }
          j++;
        }
        continue;
      }
      j++;
    }
    return n;
  };
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      code += " ";
      shape += " ";
      continue;
    }
    if (c === "'" && options.jsx && /\w/.test(source[i - 1] ?? "") && /\w/.test(next ?? "")) {
      code += c;
      shape += c;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = skipQuoted(i, c);
      emitString(source.slice(i, end), source.slice(i + 1, end - 1));
      i = end;
      continue;
    }
    if (c === "`") {
      const end = skipTemplate(i);
      code += source.slice(i, end);
      shape += '""';
      i = end;
      continue;
    }
    if (c === "/" && REGEX_PRECEDER.test(code.trimEnd())) {
      let j = i + 1;
      let inClass = false;
      while (j < n && source[j] !== "\n") {
        const d = source[j];
        if (d === "\\") j++;
        else if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
        j++;
      }
      j++;
      while (j < n && /[a-z]/i.test(source[j])) j++;
      code += source.slice(i, j);
      shape += "/re/";
      i = j;
      continue;
    }
    code += c;
    shape += c;
    i++;
  }
  return { code, shape };
}

// ---- object / type literal keys -------------------------------------------

export interface BraceLiteral {
  // Byte offset of "{" within the shape text.
  start: number;
  keys: Map<string, string>;
  // True when the literal is the body of an `interface` or a `type X =`.
  typeLiteral: boolean;
}

// Splits a brace body on top-level `,` / `;` and returns each segment's key
// and raw value (shorthand keys map to their own name).
function topLevelKeys(body: string): Map<string, string> {
  const keys = new Map<string, string>();
  const segments: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of body) {
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (depth === 0 && (c === "," || c === ";")) {
      segments.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  segments.push(current);
  for (const raw of segments) {
    const segment = raw.trim().replace(/^readonly\s+/, "");
    const keyed = /^"?([A-Za-z_$][\w$]*)"?\s*\??\s*:(?!:)([\s\S]*)$/.exec(segment);
    if (keyed) {
      keys.set(keyed[1], keyed[2].trim());
      continue;
    }
    const shorthand = /^([A-Za-z_$][\w$]*)$/.exec(segment);
    if (shorthand) keys.set(shorthand[1], shorthand[1]);
  }
  return keys;
}

const INTERFACE_HEAD = /\binterface\s+[\w$]+(?:\s*<[^{]*>)?(?:\s+extends\s+[^{]+)?\s*$/;
const TYPE_ALIAS_HEAD = /\btype\s+[\w$]+(?:\s*<[^=]*>)?\s*=[^;={}]*$/;

function isTypeLiteralContext(before: string): boolean {
  const tail = before.slice(-300);
  return INTERFACE_HEAD.test(tail) || TYPE_ALIAS_HEAD.test(tail);
}

export function braceLiterals(shape: string): BraceLiteral[] {
  const out: BraceLiteral[] = [];
  const stack: number[] = [];
  for (let i = 0; i < shape.length; i++) {
    if (shape[i] === "{") stack.push(i);
    else if (shape[i] === "}") {
      const start = stack.pop();
      if (start === undefined) continue;
      out.push({ start, keys: topLevelKeys(shape.slice(start + 1, i)), typeLiteral: isTypeLiteralContext(shape.slice(0, start)) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function isLegacyOkLiteral(keys: Map<string, string>): boolean {
  return keys.has("ok") && (keys.has("error") || keys.has("status"));
}

// ---- detector --------------------------------------------------------------

const IMPORTS_CONTRACTS = /from\s+["']@holocene\/delohq-contracts["']|import\s*\(\s*["']@holocene\/delohq-contracts["']\s*\)/;
const LOCAL_TYPE = /\b(?:type|interface)\s+(\w*(?:Envelope|Projection))\b/;
const NON_REGISTRY_PKG = String.raw`@holocene\/(?:org-model|modules-hermes-fleet)`;
// Any import form counts: `import type`, `import { type X }`, and a plain
// `import { X }` of an interface are all the same payload type to TS, and
// `import("...")` covers type queries.
const NON_REGISTRY_TYPE_IMPORT = new RegExp(
  [
    String.raw`\b(?:import|export)\b[^;]*?\bfrom\s*["']${NON_REGISTRY_PKG}["']`,
    String.raw`\bimport\s*\(\s*["']${NON_REGISTRY_PKG}["']\s*\)`
  ].join("|")
);

export interface DialectViolation {
  reason: DialectReason;
  detail: string;
  // legacy-ok-dialect: every offending literal's keys, one entry per literal, sorted.
  shapes?: string[];
}

export interface DetectOptions extends LexOptions {
  // Web /hq files may not take browser payload types from other packages.
  browserSurface?: boolean;
}

export function findDialectViolations(content: string, options: DetectOptions = {}): DialectViolation[] {
  const { code, shape } = lex(content, options);
  const literals = braceLiterals(shape);
  const found: DialectViolation[] = [];
  if (/\bschema_version\b/.test(shape)) {
    found.push({ reason: "schema_version", detail: "writes schema_version (constructors stamp it)" });
  }
  const type = LOCAL_TYPE.exec(shape);
  if (type) found.push({ reason: "local-envelope-type", detail: `declares local type ${type[1]}` });
  if (/\bgeneratedAt\b/.test(shape) && /\bobservedAt\b/.test(shape)) {
    found.push({ reason: "camel-envelope-fields", detail: "declares generatedAt + observedAt" });
  }
  // A local type carrying both fields is a local envelope whatever the file
  // imports; an object literal (a constructor argument) is fine when the
  // contract is imported.
  const localType = literals.find((l) => l.typeLiteral && l.keys.has("generated_at") && l.keys.has("observed_at"));
  if (localType) {
    found.push({ reason: "snake-envelope-fields", detail: "declares a local type with generated_at + observed_at" });
  } else if (!IMPORTS_CONTRACTS.test(code) && /\bgenerated_at\b/.test(shape) && /\bobserved_at\b/.test(shape)) {
    found.push({ reason: "snake-envelope-fields", detail: "declares generated_at + observed_at without importing the contract" });
  }
  const legacy = literals.filter((literal) => isLegacyOkLiteral(literal.keys));
  if (legacy.length > 0) {
    const shapes = [...new Set(legacy.map((l) => `{ ${[...l.keys.keys()].join(", ")} }`))];
    found.push({
      reason: "legacy-ok-dialect",
      detail: `legacy { ok, error|status } literal: ${shapes.join(" | ")}`,
      shapes: legacy.map((l) => `{ ${[...l.keys.keys()].join(", ")} }`).sort()
    });
  }
  if (options.browserSurface) {
    const imported = NON_REGISTRY_TYPE_IMPORT.exec(code);
    if (imported) {
      found.push({ reason: "non-registry-payload-import", detail: `browser payload type from a non-registry package: ${imported[0].replace(/\s+/g, " ")}` });
    }
  }
  return found;
}

// ---- file discovery ----------------------------------------------------------

function walk(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) out.push(...walk(full));
    else if (stat.isFile() && SOURCE_FILE.test(name)) out.push(full);
  }
  return out;
}

interface GuardedFile {
  path: string;
  rel: string;
  browserSurface: boolean;
}

function toRel(file: string): string {
  return relative(holoceneRoot, file).split(sep).join("/");
}

// Pure: is this apps/api/src file (path relative to apps/api/src) DeloHQ code?
export function isGuardedApiFile(relPath: string, content: string): boolean {
  const { code } = lex(content, { jsx: JSX_FILE.test(relPath) });
  return HQ_MENTION.test(relPath) || HQ_MENTION.test(code) || IMPORTS_CONTRACTS.test(code);
}

const JSX_FILE = /\.(tsx|jsx)$/;

// ---- following the /hq proxies into the API (DW-34) ----------------------------
//
// Authorship (path, a code mention, a contracts import) is not the whole surface:
// a /hq route that proxies `/api/modules/<x>/...` hands the browser whatever the
// API's handler for that path returns, whoever wrote it. So every API route a /hq
// or /mini browser file can reach is guarded too: its registration (the inline
// handler, as a unit of its own) and, one hop further, each local module whose
// imported function that handler calls (whole file, like any guarded file).

// Inside any string or template, wherever it starts (`${apiInternalUrl}/api/modules/org/tree`).
const API_PATH_IN_CODE = /\/api\/modules\/[^"'`$?#\s)]*/g;

// The static start of a path literal: a template stops at its first `${`, any
// path at its query string. Every result is used as a prefix.
function staticPathPrefix(path: string): string {
  return path.split("${")[0].split("?")[0].split("#")[0];
}

// Pure: the API path prefixes a browser-surface file names (fetches, a proxy's
// allowed prefix, a path built for a proxy). Comments are not code.
export function proxiedApiPrefixes(content: string, options: LexOptions = {}): string[] {
  const { code } = lex(content, options);
  const out = new Set<string>();
  for (const [path] of code.matchAll(API_PATH_IN_CODE)) {
    if (path.length > "/api/modules/".length) out.add(path);
  }
  return [...out].sort();
}

// A route a proxy can reach: one path is a prefix of the other (a proxy's
// `/api/modules/hermes-fleet/` reaches every route under it; a fetch of
// `/api/modules/hermes-fleet/agents/${id}/log` reaches `.../agents/:agentId/log`).
export function routeReached(routePath: string, prefixes: readonly string[]): boolean {
  const routeStatic = routePath.split(":")[0];
  // On a path-segment boundary: `/api/modules/org/tree` does not reach `/api/modules/org/treehouse`.
  const within = (path: string, prefix: string) =>
    path.startsWith(prefix) && (prefix.endsWith("/") || path.length === prefix.length || path[prefix.length] === "/");
  return prefixes.some((p) => within(routeStatic, p) || within(p, routeStatic));
}

export interface RouteRegistration {
  method: string;
  path: string;
  // The registration call `(...)`, comments removed: the inline handler.
  slice: string;
  // Local modules (relative to the file, as imported) whose imported functions the handler calls.
  calls: string[];
}

const ROUTE_REGISTRATION = /\.\s*(get|post|put|patch|delete|all)\s*(?:<[^()]*>)?\s*\(\s*(["'`])(\/api\/modules\/[^"'`]*)\2/g;
// Value imports from a local module: `import a, { b, c as d } from "./x.js"` and `import * as ns from "./x.js"`.
const LOCAL_VALUE_IMPORT = /\bimport\s+(?!type\b)(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\}|\*\s*as\s+([A-Za-z_$][\w$]*))?\s*from\s*["'](\.{1,2}\/[^"']+)["']/g;

// Index after a string, template or regex literal starting at `i`, or `i` when none starts there.
// A `/` opens a regex where the lexer's rule says so (`[)]` inside one must not close a call).
function skipLiteral(code: string, i: number): number {
  const c = code[i];
  if (c === '"' || c === "'" || c === "`") {
    let j = i + 1;
    for (; j < code.length && code[j] !== c; j++) if (code[j] === "\\") j++;
    return j + 1;
  }
  if (c === "/" && REGEX_PRECEDER.test(code.slice(Math.max(0, i - 40), i).trimEnd())) {
    let j = i + 1;
    let inClass = false;
    for (; j < code.length && code[j] !== "\n"; j++) {
      const d = code[j];
      if (d === "\\") j++;
      else if (d === "[") inClass = true;
      else if (d === "]") inClass = false;
      else if (d === "/" && !inClass) break;
    }
    return j + 1;
  }
  return i;
}

// Index after the `)` that closes the `(` at `open`, skipping strings and templates.
function closeParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const end = skipLiteral(code, i);
    if (end > i) {
      i = end - 1;
      continue;
    }
    const c = code[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return code.length;
}

// True when the call `(...)` has a second argument: a route has a handler, a `map.get("/api/...")` does not.
function hasSecondArgument(call: string): boolean {
  let depth = 0;
  for (let i = 0; i < call.length; i++) {
    const end = skipLiteral(call, i);
    if (end > i) {
      i = end - 1;
      continue;
    }
    const c = call[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 1 && call.slice(i + 1).trim() !== ")") return true;
  }
  return false;
}

// Pure: the `/api/modules/...` routes a file registers with a literal path.
export function apiRouteRegistrations(content: string): RouteRegistration[] {
  const { code } = lex(content);
  const imported = new Map<string, string>();
  for (const m of code.matchAll(LOCAL_VALUE_IMPORT)) {
    const [, defaultName, named, namespace, from] = m;
    if (defaultName) imported.set(defaultName, from);
    if (namespace) imported.set(namespace, from);
    for (const spec of (named ?? "").split(",")) {
      const parts = spec.trim().split(/\s+as\s+/);
      if (spec.trim().startsWith("type ") || !parts[0]) continue;
      imported.set((parts[1] ?? parts[0]).trim(), from);
    }
  }
  const out: RouteRegistration[] = [];
  for (const m of code.matchAll(ROUTE_REGISTRATION)) {
    const open = code.indexOf("(", (m.index ?? 0) + m[0].indexOf("("));
    const slice = code.slice(open, closeParen(code, open));
    if (!hasSecondArgument(slice)) continue;
    const calls = new Set<string>();
    // Any use counts: a call, a handler passed by reference, a namespace member (`fleet.snapshot()`).
    // Matched on the slice's shape, so a name inside a string (a path segment) is not a use.
    const { shape } = lex(slice);
    for (const [name, from] of imported) if (new RegExp(String.raw`(?<![\w$."'])${name.replace(/\$/g, "\\$")}(?![\w$"'])`).test(shape)) calls.add(from);
    out.push({ method: m[1].toUpperCase(), path: staticPathPrefix(m[3]), slice, calls: [...calls].sort() });
  }
  return out;
}

// `./fleet.js` imported from apps/api/src/server.ts -> apps/api/src/fleet.ts
function resolveLocalModule(fromFile: string, spec: string): string | undefined {
  const base = resolve(dirname(fromFile), spec).replace(/\.(m|c)?js$/, "");
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, "index.ts")]) {
    try {
      if (lstatSync(candidate).isFile()) return candidate;
    } catch {
      // not this one
    }
  }
  return undefined;
}

interface GuardedUnit extends GuardedFile {
  // The text to scan: the file, or one route's registration.
  content: string;
}

// The API routes the browser surface reaches, each as a unit keyed
// `apps/api/src/<file> <METHOD> <path>`, plus the local modules their handlers call.
function proxiedApiUnits(browserFiles: readonly GuardedFile[]): GuardedUnit[] {
  const prefixes = [...new Set(browserFiles.flatMap((f) => proxiedApiPrefixes(readFileSync(f.path, "utf8"), { jsx: JSX_FILE.test(f.path) })))];
  const units = new Map<string, GuardedUnit>();
  for (const file of walk(API_SRC_DIR)) {
    if (/\.test\.[^.]+$/.test(file)) continue;
    for (const route of apiRouteRegistrations(readFileSync(file, "utf8"))) {
      if (!routeReached(route.path, prefixes)) continue;
      const rel = `${toRel(file)} ${route.method} ${route.path}`;
      units.set(rel, { path: file, rel, browserSurface: false, content: route.slice });
      for (const spec of route.calls) {
        const module = resolveLocalModule(file, spec);
        if (module && !units.has(toRel(module))) units.set(toRel(module), { path: module, rel: toRel(module), browserSurface: false, content: readFileSync(module, "utf8") });
      }
    }
  }
  return [...units.values()];
}

function guardedFiles(): GuardedUnit[] {
  const web = [...walk(HQ_WEB_DIR), ...walk(MINI_WEB_DIR)].map((path) => ({ path, rel: toRel(path), browserSurface: true }));
  const api = walk(API_SRC_DIR)
    .filter((file) => isGuardedApiFile(relative(API_SRC_DIR, file).split(sep).join("/"), readFileSync(file, "utf8")))
    .map((path) => ({ path, rel: toRel(path), browserSurface: false }));
  const units = new Map<string, GuardedUnit>();
  for (const f of [...web, ...api]) units.set(f.rel, { ...f, content: readFileSync(f.path, "utf8") });
  for (const u of proxiedApiUnits(web)) if (!units.has(u.rel)) units.set(u.rel, u);
  return [...units.values()];
}

function reasonsOf(content: string, options: DetectOptions): DialectReason[] {
  return findDialectViolations(content, options).map((v) => v.reason);
}

// ---- detector unit tests ------------------------------------------------------

test("detector flags every dialect reason", () => {
  const cases: Array<[string, DialectReason, DetectOptions?]> = [
    [`return { schema_version: "1", data };`, "schema_version"],
    [`const v = body["schema_version"];`, "schema_version"],
    [`export interface HqEnvelope<T> { data: T }`, "local-envelope-type"],
    [`type CompanyProjection = { x: 1 }`, "local-envelope-type"],
    [`const s = { generatedAt: a, observedAt: b };`, "camel-envelope-fields"],
    [`const e = { generated_at: a, observed_at: b };`, "snake-envelope-fields"],
    [`return Response.json({ ok: false, error: "unauthorized", reason: result.reason }, { status: 401 });`, "legacy-ok-dialect"],
    [`type ActionResult = { ok: boolean; status: number; data: any };`, "legacy-ok-dialect"],
    [`return { ok: res.ok, status: res.status, data };`, "legacy-ok-dialect"],
    [`const x = { ok, error };`, "legacy-ok-dialect"],
    [`import type { OrgTree } from "@holocene/org-model";`, "non-registry-payload-import", { browserSurface: true }],
    [`import { useX, type Snapshot } from "@holocene/modules-hermes-fleet";`, "non-registry-payload-import", { browserSurface: true }],
    [`type T = import("@holocene/org-model").OrgNode;`, "non-registry-payload-import", { browserSurface: true }],
    [`import { OrgNode } from "@holocene/org-model";`, "non-registry-payload-import", { browserSurface: true }]
  ];
  for (const [source, reason, options] of cases) {
    assert.ok(reasonsOf(source, options ?? {}).includes(reason), `expected ${reason} for: ${source}`);
  }
});

test("importing the contract package never exempts a file", () => {
  const imports = `import { okProjection } from "@holocene/delohq-contracts";\n`;
  assert.ok(reasonsOf(`${imports}const x = { schema_version };`, {}).includes("schema_version"));
  assert.ok(reasonsOf(`${imports}interface MyEnvelope {}`, {}).includes("local-envelope-type"));
  assert.ok(reasonsOf(`${imports}const a = { generatedAt, observedAt };`, {}).includes("camel-envelope-fields"));
  assert.ok(reasonsOf(`${imports}Response.json({ ok: false, error: "x" });`, {}).includes("legacy-ok-dialect"));
  // snake_case envelope fields are the one thing the import legitimately explains.
  assert.deepEqual(reasonsOf(`${imports}const e = okProjection({ generated_at, observed_at });`, {}), []);
});

test("detector ignores plain guards, comments, strings, and unrelated shapes", () => {
  const clean = [
    `function authorize(): { ok: true } | { ok: false; response: Response } { return { ok: true }; }`,
    `export type VerifyResult = | { ok: true; user: TelegramUser } | { ok: false; reason: string };`,
    `// return { ok: false, error: "x" } and schema_version live in comments only`,
    `/* interface OldEnvelope {} generatedAt observedAt */`,
    "const msg = `{ ok: false, error: ${code} }`;",
    `const msg = "{ ok: false, status: 1 } schema_version";`,
    `if (!res.ok) setErr(r.data?.error || \`HTTP \${r.status}\`);`,
    `const generated_at = 1;`,
    `const re = /{ ok: 1, error: 2 }/; const y = { a: 1 };`
  ];
  for (const source of clean) {
    assert.deepEqual(findDialectViolations(source, { browserSurface: true }), [], source);
  }
  // Without the browser flag (apps/api), org-model type imports are fine.
  assert.deepEqual(reasonsOf(`import type { OrgTree } from "@holocene/org-model";`, {}), []);
});

test("JSX text does not derail the lexer", () => {
  const jsx = { jsx: true };
  const cases = [
    `return <div>don't panic</div>; const r = { ok: false, error };`,
    `const el = <p>it's fine</p>; Response.json({ ok: false, error: "x" });`,
    `const el = <span>a</span>; const r = { ok: false, error };`
  ];
  for (const source of cases) {
    assert.ok(reasonsOf(source, jsx).includes("legacy-ok-dialect"), source);
  }
  const { shape } = lex(`return <div>don't panic</div>; const r = { ok: false, error };`, jsx);
  assert.ok(shape.includes("{ ok: false, error }"), shape);
  // Outside JSX files an apostrophe still opens a string.
  assert.deepEqual(reasonsOf(`const s = 'x { ok: false, error } y';`, {}), []);
});

test("a local snake_case envelope type is flagged even when the package is imported", () => {
  const imports = `import { okProjection } from "@holocene/delohq-contracts";\n`;
  for (const decl of [
    `interface CompanySnapshot { generated_at: string; observed_at: string }`,
    `export interface Snap<T> extends Base { readonly generated_at: string; observed_at: string | null; data: T }`,
    `type Snap = { generated_at: string; observed_at: string };`
  ]) {
    assert.ok(reasonsOf(`${imports}${decl}`, {}).includes("snake-envelope-fields"), decl);
  }
  assert.deepEqual(reasonsOf(`${imports}const e = okProjection({ generated_at: now, observed_at: seen });`, {}), []);
});

test("isGuardedApiFile selects DeloHQ api code only", () => {
  assert.equal(isGuardedApiFile("hq/company.ts", "export const x = 1;"), true);
  assert.equal(isGuardedApiFile("company.ts", `import { okProjection } from "@holocene/delohq-contracts";`), true);
  assert.equal(isGuardedApiFile("company.ts", `// import { okProjection } from "@holocene/delohq-contracts";`), false);
  assert.equal(isGuardedApiFile("company.ts", "export function deloHqProjection() {}"), true);
  assert.equal(isGuardedApiFile("company.ts", "const hqClient = make();"), true);
  assert.equal(isGuardedApiFile("company.ts", '// /hq polls this\nconst x = 1;'), false);
  assert.equal(isGuardedApiFile("company.ts", '/* /hq polls this */ const x = 1;'), false);
  assert.equal(isGuardedApiFile("company.ts", 'fetch("/hq/x");'), true);
  assert.equal(isGuardedApiFile("company.tsx", "const el = <p>don't panic</p>; // /hq"), false);
  assert.equal(isGuardedApiFile("hook-hub.ts", "export const schema_version = 1; // hook hub receipts"), false);
});

// ---- the tree ----------------------------------------------------------------

test("the guard actually sees the /hq tree and only the /hq tree", () => {
  const files = guardedFiles().map((f) => f.rel);
  assert.ok(files.includes("apps/web/app/hq/hq-client.tsx"), `hq-client.tsx not scanned: ${files.join(", ")}`);
  for (const route of ["action", "org-tree", "snapshot"]) {
    assert.ok(files.includes(`apps/web/app/hq/api/${route}/route.ts`), `${route} route not scanned`);
  }
  assert.ok(!files.some((f) => f.endsWith("hook-hub.test.ts")), "hook-hub is not DeloHQ and must not be scanned");
});

test("proxiedApiPrefixes reads every API path a browser file names, comments aside", () => {
  const source = [
    `const ALLOWED_PREFIX = "/api/modules/hermes-fleet/";`,
    "await fetch(`${apiInternalUrl}/api/modules/org/tree`);",
    "run(`/api/modules/hermes-fleet/agents/${node.id}/services/${svc}/${act}`);",
    "getAction(`/api/modules/hermes-fleet/agents/${node.id}/log?lines=80`);",
    `fetch("/api/modules/projects?limit=5");`,
    `// fetch("/api/modules/secret/thing")`,
    `const bare = "/api/modules/";`
  ].join("\n");
  assert.deepEqual(proxiedApiPrefixes(source), [
    "/api/modules/hermes-fleet/",
    "/api/modules/hermes-fleet/agents/",
    "/api/modules/org/tree",
    "/api/modules/projects"
  ]);
});

test("routeReached matches a proxy prefix to the routes under it, and a built path to its route", () => {
  assert.equal(routeReached("/api/modules/hermes-fleet/agents/:agentId/services/:service/:action", ["/api/modules/hermes-fleet/"]), true);
  assert.equal(routeReached("/api/modules/hermes-fleet/agents/:agentId/log", ["/api/modules/hermes-fleet/agents/"]), true);
  assert.equal(routeReached("/api/modules/org/tree", ["/api/modules/org/tree"]), true);
  assert.equal(routeReached("/api/modules/mobile-deploy-hub/", ["/api/modules/hermes-fleet/"]), false);
  assert.equal(routeReached("/api/modules/hermes-fleetx/snapshot", ["/api/modules/hermes-fleet/"]), false);
});

test("apiRouteRegistrations finds literal-path routes, their inline handlers and the local modules they call", () => {
  const source = [
    `import { controlAgentUnit, getFleetSnapshot as snap } from "./fleet.js";`,
    `import type { OrgTree } from "./org.js";`,
    `import { unused } from "./other.js";`,
    `const m = new Map(); m.get("/api/modules/not-a-route");`,
    `app.get("/api/modules/hermes-fleet/snapshot", async () => snap());`,
    `app.post<{ Params: { agentId: string } }>(`,
    `  "/api/modules/hermes-fleet/agents/:agentId/services/:service/:action",`,
    `  async (req, reply) => {`,
    `    const result = await controlAgentUnit(req.params.agentId, ")", "x");`,
    `    if (!result.ok) return reply.status(400).send({ ok: false, error: "bad" });`,
    `    return result;`,
    `  }`,
    `);`,
    "app.get(`/api/modules/mobile-deploy-hub/${row.path}`, handler);"
  ].join("\n");
  const routes = apiRouteRegistrations(source);
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path} ${r.calls.join(",")}`), [
    "GET /api/modules/hermes-fleet/snapshot ./fleet.js",
    "POST /api/modules/hermes-fleet/agents/:agentId/services/:service/:action ./fleet.js",
    "GET /api/modules/mobile-deploy-hub/ "
  ]);
  // The inline handler is scanned on its own: its legacy body is seen, the string ")" does not end it early.
  assert.ok(reasonsOf(routes[1].slice, {}).includes("legacy-ok-dialect"), routes[1].slice);
  assert.deepEqual(reasonsOf(routes[0].slice, {}), []);
});

test("route slices survive regex literals, and handlers are followed by any use of a local import", () => {
  const source = [
    `import fleetDefault from "./fleet-default.js";`,
    `import * as fleet from "./fleet-ns.js";`,
    `import { handler, snapshot } from "./handlers.js";`,
    `app.get("/api/modules/hermes-fleet/a", async () => { const r = /[)]/; return { ok: false, error: "x" }; });`,
    `app.get("/api/modules/hermes-fleet/b", handler);`,
    `app.get("/api/modules/hermes-fleet/c", () => fleet.read());`,
    `app.get("/api/modules/hermes-fleet/d", fleetDefault);`,
    `app.get("/api/modules/hermes-fleet/snapshot", () => 1);`
  ].join("\n");
  const routes = apiRouteRegistrations(source);
  assert.deepEqual(routes.map((r) => `${r.path} ${r.calls.join(",")}`), [
    "/api/modules/hermes-fleet/a ",
    "/api/modules/hermes-fleet/b ./handlers.js",
    "/api/modules/hermes-fleet/c ./fleet-ns.js",
    "/api/modules/hermes-fleet/d ./fleet-default.js",
    // `snapshot` only appears in the path string: not a use of the import.
    "/api/modules/hermes-fleet/snapshot "
  ]);
  assert.ok(reasonsOf(routes[0].slice, {}).includes("legacy-ok-dialect"), `regex cut the handler short: ${routes[0].slice}`);
  assert.equal(routeReached("/api/modules/org/treehouse", ["/api/modules/org/tree"]), false);
  assert.equal(routeReached("/api/modules/org/tree/:id", ["/api/modules/org/tree"]), true);
});

test("a legacy literal beyond a file's pinned count fails, and one that goes must come off it", () => {
  const pinned = { "{ ok, error }": 1 };
  const one = findDialectViolations(`const a = { ok: false, error: "x" };`);
  const two = findDialectViolations(`const a = { ok: false, error: "x" }; const b = { ok: false, error: "y" };`);
  const other = findDialectViolations(`const a = { ok: false, error: "x" }; const b = { ok: true, status: 1 };`);
  assert.deepEqual(legacyPinFailures("f.ts", one, pinned), []);
  assert.match(legacyPinFailures("f.ts", two, pinned).join(), /new legacy literal \{ ok, error \} \(2, pinned 1\)/);
  assert.match(legacyPinFailures("f.ts", other, pinned).join(), /new legacy literal \{ ok, status \}/);
  assert.match(legacyPinFailures("f.ts", [], pinned).join(), /went from 1 to 0/);
});

test("the guard follows the /hq proxies into the API routes and modules they reach (DW-34)", () => {
  const files = guardedFiles().map((f) => f.rel);
  // The action proxy pins apps/api's hermes-fleet namespace: every route under it, and fleet.ts behind them.
  for (const unit of [
    "apps/api/src/server.ts POST /api/modules/hermes-fleet/agents/:agentId/services/:service/:action",
    "apps/api/src/server.ts GET /api/modules/hermes-fleet/agents/:agentId/log",
    "apps/api/src/server.ts GET /api/modules/hermes-fleet/snapshot",
    "apps/api/src/server.ts GET /api/modules/org/tree",
    "apps/api/src/fleet.ts",
    "apps/api/src/org.ts"
  ]) {
    assert.ok(files.includes(unit), `${unit} is reached through /hq but not scanned:\n  ${files.join("\n  ")}`);
  }
  // Nothing /hq cannot reach: no other module's routes, and server.ts is never scanned whole.
  assert.ok(!files.some((f) => f.includes("/api/modules/mobile-deploy-hub")), "mobile-deploy-hub routes are not reachable from /hq");
  assert.ok(!files.includes("apps/api/src/server.ts"), "server.ts is guarded per reached route, not as a whole file");
});

test("every allowlist entry names a scanned file and known reasons", () => {
  const scanned = new Set(guardedFiles().map((f) => f.rel));
  for (const file of Object.keys(LEGACY_OK_LITERALS)) {
    assert.ok(LEGACY_DIALECT_ALLOWLIST[file]?.includes("legacy-ok-dialect"), `${file} pins legacy literals but is not allowlisted for legacy-ok-dialect`);
  }
  for (const [file, reasons] of Object.entries(LEGACY_DIALECT_ALLOWLIST)) {
    if (reasons.includes("legacy-ok-dialect")) assert.ok(LEGACY_OK_LITERALS[file], `${file} is allowlisted for legacy-ok-dialect without pinning its literals in LEGACY_OK_LITERALS`);
  }
  for (const [file, reasons] of Object.entries(LEGACY_DIALECT_ALLOWLIST)) {
    assert.ok(scanned.has(file), `allowlisted file ${file} is not scanned (moved or deleted?): remove its LEGACY_DIALECT_ALLOWLIST entry`);
    assert.ok(reasons.length > 0, `allowlist entry ${file} lists no reasons: remove it`);
    for (const reason of reasons) assert.ok((DIALECT_REASONS as readonly string[]).includes(reason), `${file}: unknown reason ${reason}`);
  }
});

test("no /hq file defines a local dialect beyond the shrink-only allowlist", () => {
  const failures: string[] = [];
  for (const file of guardedFiles()) {
    const violations = findDialectViolations(file.content, {
      browserSurface: file.browserSurface,
      jsx: JSX_FILE.test(file.path)
    });
    const allowed = LEGACY_DIALECT_ALLOWLIST[file.rel];
    if (!allowed) {
      for (const v of violations) failures.push(`${file.rel}: ${v.reason} — ${v.detail} (import from @holocene/delohq-contracts instead)`);
      continue;
    }
    const seen = new Set(violations.map((v) => v.reason));
    failures.push(...legacyPinFailures(file.rel, violations, LEGACY_OK_LITERALS[file.rel] ?? {}));
    for (const v of violations) {
      if (!allowed.includes(v.reason)) failures.push(`${file.rel}: new violation ${v.reason} — ${v.detail} (not in its allowlist entry)`);
    }
    if (seen.size === 0) {
      failures.push(`${file.rel}: no longer violates — remove its LEGACY_DIALECT_ALLOWLIST entry`);
    } else {
      for (const reason of allowed) {
        if (!seen.has(reason)) failures.push(`${file.rel}: no longer shows ${reason} — remove that reason from its LEGACY_DIALECT_ALLOWLIST entry`);
      }
    }
  }
  assert.deepEqual(failures, [], `DeloHQ dialect guard:\n  ${failures.join("\n  ")}`);
});

// ---- legacy payloads are rejected by the validator ---------------------------

// Builds a fixture from a literal's keys: bare-identifier strings and booleans
// keep their value, anything else becomes a placeholder string.
function fixtureFrom(keys: Map<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of keys) {
    const str = /^"([\w$]*)"$/.exec(raw);
    if (str) out[key] = str[1] || "<string>";
    else if (raw === "true" || raw === "false") out[key] = raw === "true";
    else out[key] = "<expr>";
  }
  return out;
}

// Reads every `Response.json({ ... })` body out of a route file.
function routeFixtures(file: string): Array<Record<string, unknown>> {
  const { shape } = lex(readFileSync(file, "utf8"));
  const starts = [...shape.matchAll(/Response\.json\(\s*\{/g)].map((m) => (m.index ?? 0) + m[0].length - 1);
  const literals = braceLiterals(shape);
  return starts.map((start) => {
    const literal = literals.find((l) => l.start === start);
    assert.ok(literal, `${file}: could not parse Response.json literal at ${start}`);
    return fixtureFrom(literal.keys);
  });
}

function assertRejectedAsLegacy(name: string, fixture: unknown): void {
  const result = validateProjectionEnvelope(fixture);
  assert.equal(result.ok, false, `${name} validated as an envelope`);
  if (!result.ok) {
    assert.ok(result.issues.some((i) => /unknown field/.test(i)), `${name}: ${result.issues.join("\n")}`);
    assert.ok(result.issues.some((i) => /missing required field "schema_version"/.test(i)), name);
  }
}

// Only routes still allowlisted for the legacy dialect are read. Once a route
// is migrated and its entry removed, it simply drops out of this test.
const LEGACY_ROUTES = Object.entries(LEGACY_DIALECT_ALLOWLIST)
  .filter(([file, reasons]) => /^apps\/web\/app\/hq\/api\/.+\/route\.ts$/.test(file) && reasons.includes("legacy-ok-dialect"))
  .map(([file]) => file);

test("legacy payloads read from the allowlisted /hq routes are rejected", () => {
  for (const rel of LEGACY_ROUTES) {
    const legacy = routeFixtures(join(holoceneRoot, rel)).filter((f) => Object.prototype.hasOwnProperty.call(f, "ok"));
    assert.ok(
      legacy.length > 0,
      `${rel}: no legacy Response.json({ ok, ... }) body left — if the route is migrated, remove its LEGACY_DIALECT_ALLOWLIST entry`
    );
    for (const fixture of legacy) {
      const name = `${rel} ${JSON.stringify(fixture)}`;
      assertRejectedAsLegacy(name, fixture);
      const result = validateProjectionEnvelope(fixture);
      if (!result.ok) assert.ok(result.issues.some((i) => /unknown field "ok"/.test(i)), name);
    }
  }
});

// Hand-copied: the raw org-tree body the org-tree route relays verbatim
// (it is not a Response.json literal, so it cannot be read from the route).
const RELAYED_FIXTURES: Record<string, unknown> = {
  raw_org_tree: {
    generatedAt: "2026-09-27T12:00:00Z",
    source: "/home/delorenj/.hermes/org.yaml",
    company: { name: "DeLoNET" },
    root: { id: "ceo", children: [] },
    unmapped: [],
    totals: { agents: 0, working: 0, idle: 0, needsAttention: 0, unknown: 0 }
  },
  unauthorized: { ok: false, error: "unauthorized", reason: "hash mismatch" }
};

for (const [name, fixture] of Object.entries(RELAYED_FIXTURES)) {
  test(`legacy relayed payload "${name}" is rejected`, () => assertRejectedAsLegacy(name, fixture));
}
