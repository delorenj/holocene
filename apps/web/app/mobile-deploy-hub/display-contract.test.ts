import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// AD-66 Display (mobile-deploy-hub DW-37): the page shows holders as given, with no mapping to agents, panes or
// projects, and a repo link may only use Holocene's existing pjangler read, GET /api/modules/projects. That read
// carries no repo identity (canonical id and name only) and HOLOC-70 forbids guessing a project from a repo name, so
// today a repo renders as given and links only to its own run (UX-DR11). These pins read every page module's syntax
// tree (comments, regex literals and JSX text are not strings to it); the mounted-page half, which checks what each
// surface renders, is in deploy-hub-app.test.tsx.

const MODULE_PREFIX = "/api/modules/mobile-deploy-hub/";
const PROJECTS_READ = "/api/modules/projects";
const RUN_LINK = "https://github.com/${}/actions/runs/${}";

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
function walk(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}
const inType = (n: ts.Node): boolean => {
  for (let p = n.parent; p; p = p.parent) if (ts.isTypeNode(p) && !ts.isExpressionWithTypeArguments(p)) return true;
  return false;
};

/** Every string a module writes, as its shape: a template's substitutions read `${}`. Comments, regex and JSX text are not strings. */
export function literals(source: ts.SourceFile): string[] {
  const out: string[] = [];
  walk(source, (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      if (!ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent) && !ts.isExternalModuleReference(n.parent) && !inType(n)) out.push(n.text);
    } else if (ts.isTemplateExpression(n)) out.push(n.head.text + n.templateSpans.map((s) => "${}" + s.literal.text).join(""));
  });
  return out;
}
/** A string that names an API path may only name the page's module, or the existing pjangler read exactly. A fragment
 *  such as "/api" or "/modules/projects/" (one half of a concatenated lookup) is refused, as is a project-by-id path. */
export const allowedLiteral = (value: string) => {
  if (/\/api\b|\bmodules\//.test(value)) return value.startsWith(MODULE_PREFIX) || value === PROJECTS_READ;
  if (/:\/\/|github\.com/.test(value)) return value === RUN_LINK;
  return true;
};

// Extended: concatenated, templated, or handed to a constructor (`new URL(path, origin)` then `searchParams`).
const isConcat = (n: ts.Node) =>
  ts.isTemplateSpan(n.parent) || (ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.PlusToken) || ts.isNewExpression(n.parent);
/** Where the pjangler read is extended rather than used whole (a query, a path suffix): each is a second, filtered lookup. */
export function extendedProjectsRead(source: ts.SourceFile): string[] {
  const out: string[] = [];
  const names = new Set<string>();
  walk(source, (n) => {
    if (!ts.isStringLiteralLike(n) || n.text !== PROJECTS_READ) return;
    let top: ts.Node = n;
    while (ts.isParenthesizedExpression(top.parent) || ts.isAsExpression(top.parent)) top = top.parent;
    if (isConcat(top)) out.push(`${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${top.parent.getText(source).slice(0, 80)}`);
    if (ts.isVariableDeclaration(top.parent) && ts.isIdentifier(top.parent.name)) names.add(top.parent.name.text);
  });
  walk(source, (n) => {
    if (ts.isIdentifier(n) && names.has(n.text) && !ts.isVariableDeclaration(n.parent) && isConcat(n))
      out.push(`${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${n.parent.getText(source).slice(0, 80)}`);
  });
  return out;
}

/** Every module specifier a page module imports, statically or dynamically. */
export function imports(source: ts.SourceFile): string[] {
  const out: string[] = [];
  walk(source, (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) out.push(n.moduleSpecifier.text);
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require")))
      out.push(n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) ? n.arguments[0].text : "<computed>");
  });
  return out;
}
// The shared hub pieces the page is built on (Epic 14's client, the shell and tokens); none of them reads agents, panes
// or projects. A new ../ import is a new dependency this list has to name, so a lookup cannot arrive through one.
const SHARED = new Set(["react", "../hub/hub-app", "../hub/hub-shell", "../hub/hub.css", "../hub/live-stream", "../hub/live-sync", "../hub/types", "../hub/ui"]);
export const allowedImport = (spec: string) => (spec.startsWith("./") && !spec.includes("..")) || SHARED.has(spec);

const NETWORK = new Set(["fetch", "EventSource", "XMLHttpRequest", "WebSocket", "sendBeacon"]);
// The page builds no URL objects: every path it reads is a literal or a template the string pin can see.
const URL_BUILDERS = new Set(["URL", "URLSearchParams"]);
export const urlBuilders = (source: ts.SourceFile) => {
  let count = 0;
  walk(source, (n) => {
    if (ts.isIdentifier(n) && URL_BUILDERS.has(n.text) && !inType(n) && !ts.isPropertyAccessExpression(n.parent)) count++;
  });
  return count;
};
/** How many times a module reaches for the network (a value use of fetch, EventSource and the like, not a type). */
export function networkSites(source: ts.SourceFile): number {
  let count = 0;
  walk(source, (n) => {
    if (ts.isIdentifier(n) && NETWORK.has(n.text) && !inType(n)) count++;
  });
  return count;
}
// Every place the page touches the network today: each is a module read (status, pools, discovery, identity, capacity,
// utilisation) or a module write, injected as `fetchImpl`. A new site must be named here, so a lookup cannot hide in a handler.
// HOLOC-111: discovery, Registry list, correlated outcome, refreshed Registry, verify and explicit Register.
const NETWORK_SITES: Record<string, number> = { "board-live.ts": 1, "board-read.ts": 1, "write-client.ts": 1, "add-device.tsx": 6 };

// The calls a holder may be handed to: the parsers' copy (`str`), the views' joiners (`parts`, `field`), the write
// summary's printer (`s`) and the own check (`own.includes`). Any other call could rewrite it, so it has to be named here.
const HOLDER_CALLEES = new Set(["str", "parts", "field", "s", "own.includes"]);
// Component props a holder may be handed to, each of which prints it unchanged (none today).
const HOLDER_PROPS = new Set<string>([]);
const isHolder = (n: ts.Node) =>
  (ts.isPropertyAccessExpression(n) && n.name.text === "holder") ||
  (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === "holder") ||
  (ts.isIdentifier(n) && n.text === "holder" && !ts.isPropertyAccessExpression(n.parent) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
    !(ts.isBindingElement(n.parent) && n.parent.name === n) && !ts.isPropertySignature(n.parent) && !ts.isParameter(n.parent) && !inType(n));

// An array that holds a holder may only be filtered, measured and joined: a `.map` over it could rewrite the holder.
const ARRAY_MEMBERS = new Set(["filter", "join", "length"]);
function arrayRewrites(source: ts.SourceFile, array: ts.ArrayLiteralExpression): string | null {
  // Follow the array (and a filtered copy of it) through the variables it is stored in, to every use.
  const uses = (decl: ts.VariableDeclaration, depth: number): string | null => {
    const name = (decl.name as ts.Identifier).text;
    let found: string | null = null;
    walk(decl.parent.parent.parent, (n) => {
      if (!found && ts.isIdentifier(n) && n.text === name && n !== decl.name) found = check(n, depth + 1);
    });
    return found;
  };
  const check = (use: ts.Node, depth: number): string | null => {
    if (depth > 4) return "an array holding a holder passed through too many variables";
    let n = use;
    for (;;) {
      const p = n.parent;
      if (ts.isPropertyAccessExpression(p) && p.expression === n) {
        if (!ARRAY_MEMBERS.has(p.name.text)) return `.${p.name.text} on an array holding a holder`;
        if (p.name.text !== "filter") return null;
        n = ts.isCallExpression(p.parent) && p.parent.expression === p ? p.parent : p;
      } else if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p)) n = p;
      else if (ts.isVariableDeclaration(p) && p.initializer === n && ts.isIdentifier(p.name)) return uses(p, depth);
      else if (ts.isCallExpression(p) && p.arguments.includes(n as ts.Expression) && HOLDER_CALLEES.has(p.expression.getText(source))) return null;
      else if (ts.isSpreadElement(p) && ts.isCallExpression(p.parent) && HOLDER_CALLEES.has(p.parent.expression.getText(source))) return null;
      else if (ts.isConditionalExpression(p) && p.condition === n) return null;
      else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.left === n) return null;
      else return `an array holding a holder used in a ${ts.SyntaxKind[p.kind]}: ${p.getText(source).slice(0, 80)}`;
    }
  };
  return check(array, 0);
}

/** Where a holder value goes that is not a copy or a print: each entry is `line: what`. Empty means every holder reaches the markup as given. */
export function holderRewrites(source: ts.SourceFile): string[] {
  const out: string[] = [];
  const at = (n: ts.Node, what: string) => out.push(`${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${what}`);
  walk(source, (node) => {
    if (ts.isBindingElement(node) && node.propertyName && ts.isIdentifier(node.propertyName) && node.propertyName.text === "holder") at(node, "a holder destructured under another name");
    if (!isHolder(node)) return;
    let n: ts.Node = node;
    for (;;) {
      const p = n.parent;
      if (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ts.isAsExpression(p)) n = p;
      else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && p.left === n && ts.isStringLiteralLike(p.right)) n = p;
      else break;
    }
    const p = n.parent;
    if (ts.isCallExpression(p) && p.arguments.includes(n as ts.Expression)) {
      const callee = p.expression.getText(source);
      if (!HOLDER_CALLEES.has(callee)) at(p, `a holder handed to ${callee}(): if it prints the holder unchanged, add "${callee}" to HOLDER_CALLEES`);
      else {
        // A printer's answer is still the holder: a method or index on it (`s(h).split("@")[0]`) rewrites it.
        let r: ts.Node = p;
        while (ts.isParenthesizedExpression(r.parent) || ts.isNonNullExpression(r.parent) || ts.isAsExpression(r.parent)) r = r.parent;
        if ((ts.isPropertyAccessExpression(r.parent) || ts.isElementAccessExpression(r.parent)) && r.parent.expression === r && !(callee === "parts" && ts.isPropertyAccessExpression(r.parent) && r.parent.name.text === "length"))
          at(r.parent, `a holder's printed form rewritten: ${r.parent.parent.getText(source).slice(0, 80)}`);
      }
    } else if (ts.isArrayLiteralExpression(p)) {
      const why = arrayRewrites(source, p);
      if (why) at(p, why);
    } else if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) {
      // A host element's attribute (a title, an aria-label) prints it; a component's prop hands it on, so name the prop.
      const tag = p.parent.parent.parent.tagName.getText(source);
      const prop = `${tag}.${p.parent.name.getText(source)}`;
      if (/^[A-Z]/.test(tag) && !HOLDER_PROPS.has(prop)) at(p, `a holder handed to the component prop ${prop}: if it prints the holder unchanged, add "${prop}" to HOLDER_PROPS`);
    } else if (ts.isTemplateSpan(p) || ts.isJsxExpression(p) || ts.isShorthandPropertyAssignment(p)) {
      // printed in a string or the markup, or copied
    } else if (ts.isPropertyAssignment(p) && p.initializer === n) {
      // copied into a parsed row
    } else if (
      ts.isBinaryExpression(p) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(p.operatorToken.kind) &&
      (p.left.kind === ts.SyntaxKind.NullKeyword || p.right.kind === ts.SyntaxKind.NullKeyword)
    ) {
      // a presence check
    } else at(p, `a holder used in a ${ts.SyntaxKind[p.kind]}: ${p.getText(source).slice(0, 80)}`);
  });
  return out;
}

const dir = import.meta.dirname;
const sources = readdirSync(dir)
  .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== "fixtures.ts")
  .map((f) => ({ file: f, source: parse(f, readFileSync(join(dir, f), "utf8")) }));
const scratch = (text: string, file = "scratch.tsx") => parse(file, text);

test("the pins read syntax, not text: comments, regex literals and JSX text neither hide nor invent a string", () => {
  assert.deepEqual(literals(scratch('/** `https://x/${a}` */ const a = "/api/modules/agents"; // `http://z`\nconst b = `//not a comment`;')), ["/api/modules/agents", "//not a comment"]);
  assert.deepEqual(literals(scratch('export const scheme = /https?:\\/\\//; export const lookup = () => fetch("/api/modules/agents");')), ["/api/modules/agents"], "a regex with // hides nothing");
  assert.deepEqual(literals(scratch('export const E = () => <p>It\'s ready</p>; // fetch("/api/modules/agents")')), [], "a JSX apostrophe opens no string");
  assert.deepEqual(literals(scratch("const u = `/api/modules/projects/${encodeURIComponent(repo)}`; const v = \"/api\" + `/modules/projects/${id}`;")), [
    "/api/modules/projects/${}",
    "/api",
    "/modules/projects/${}",
  ]);
});

test("the page's own pins accept what they should and refuse a project lookup, a repo link or a mapping dependency", () => {
  for (const ok of ["/api/modules/mobile-deploy-hub/leases", PROJECTS_READ, RUN_LINK, "held by", "${}capacity?window="]) assert.equal(allowedLiteral(ok), true, ok);
  for (const bad of ["/api/modules/projects/${}", "/api/modules/projects/holocene", "/api", "/modules/projects/${}", "/api/modules/agents", "/api/modules/mobile-deploy-hubx/status", "https://github.com/${}", "http://127.0.0.1:8764/v1/registry", "github.com/${}"])
    assert.equal(allowedLiteral(bad), false, bad);
  assert.deepEqual(imports(scratch('import a from "react";\nimport {\n  b,\n} from "../hub/ui";\nimport "./x.css";\nexport { c } from "./y";\nconst d = await import("../candybar/project-choices");')), ["react", "../hub/ui", "./x.css", "./y", "../candybar/project-choices"]);
  assert.equal(allowedImport("../candybar/project-choices"), false);
  assert.equal(allowedImport("../hub/inspector-model"), false);
  assert.equal(allowedImport("./../projects/x"), false);
  assert.deepEqual(extendedProjectsRead(scratch('const a = fetch("/api/modules/projects");')), []);
  for (const bad of ['const u = new URL("/api/modules/projects", location.origin);', 'read("/api/modules/projects" + "?" + q);', 'const P = "/api/modules/projects"; read(`${P}?repo=${r}`);', 'const P = "/api/modules/projects"; read(P + "/holocene");'])
    assert.notDeepEqual(extendedProjectsRead(scratch(bad)), [], bad);
  assert.equal(urlBuilders(scratch("const u = new URL(p, o); u.searchParams.set('a', 'b'); const q = new URLSearchParams({ a });")), 2);
  assert.equal(urlBuilders(scratch("const u: URL | null = null; const v = window.URL;")), 0);
  assert.equal(networkSites(scratch("export const go = (f: typeof fetch = fetch) => f('/x'); const s = new EventSource('/y'); navigator.sendBeacon('/z');")), 3, "the type is not a site");
});

test("the holder pin passes a copy or a print and names every rewrite", () => {
  const clean = scratch('const a = { holder: str(r.holder) }; const t = `held by ${h.holder ?? "unknown"}`; const ok = h.holder !== null && own.includes(h.holder); const x = <li>{parts(h.role, h.holder)}</li>; const y = [r.holder, r.repo];');
  assert.deepEqual(holderRewrites(clean), []);
  assert.deepEqual(holderRewrites(scratch('const parts = [r.holder, r.repo].filter((p): p is string => !!p); const t = parts.length ? parts.join(" · ") : "unknown"; const u = <li title={`held by ${r.holder}`} aria-label={r.holder}>{r.holder}</li>;')), []);
  const rewrites = [
    "const a = r.holder?.toLowerCase();",
    "const a = r.holder.trim();",
    "const a = formatHolder(s.claimant.holder);",
    'const a = r.holder === "x" ? "y" : r.holder;',
    "const a = agents[r.holder];",
    "const a = r.holder;",
    "const { holder: who } = r;",
    'const a = r["holder"].split("@");',
    "const a = String(r.holder);",
    'const parts = [r.holder, r.repo]; const t = parts.map((p) => p.split("@")[0]).join(" · ");',
    'const t = [r.holder, r.repo].map((p) => p.toUpperCase()).join(" · ");',
    "const parts = [r.holder]; const first = parts[0].trim();",
    "const x = <Holder value={row.holder} />;",
    'const line = `held by ${s(body.holder).split("@")[0]}`;',
    "const t = str(r.holder)?.toLowerCase();",
  ];
  for (const text of rewrites) assert.notDeepEqual(holderRewrites(scratch(text)), [], text);
});

test("every page module reads only its own module or the existing pjangler read, and links only a deploy run", () => {
  assert.ok(sources.length >= 10, `read the page's modules (${sources.map((s) => s.file).join(", ")})`);
  for (const { file, source } of sources) {
    for (const value of literals(source))
      assert.ok(allowedLiteral(value), `${file} writes ${JSON.stringify(value)}: the page reads only its module or GET ${PROJECTS_READ}, and its only absolute URL is a deploy run's link (put any other URL in display text through the module's data, not the page source)`);
    for (const spec of imports(source)) assert.ok(allowedImport(spec), `${file} imports ${spec}: not one of the shared hub pieces`);
    assert.equal(networkSites(source), NETWORK_SITES[file] ?? 0, `${file}: a new network site; if it reads only the module (or GET ${PROJECTS_READ} whole) or writes the module, update its count in NETWORK_SITES`);
    assert.equal(urlBuilders(source), 0, `${file} builds a URL object; write the path as a literal or template so the string pin can read it`);
    assert.deepEqual(extendedProjectsRead(source), [], `${file}: GET ${PROJECTS_READ} is used whole; a query or suffix on it is a second, filtered project lookup`);
  }
});

test("no page module rewrites a holder: every holder reaches the markup as the read gave it", () => {
  for (const { file, source } of sources) assert.deepEqual(holderRewrites(source), [], `${file}`);
});
