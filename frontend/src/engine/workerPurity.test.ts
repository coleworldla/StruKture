/**
 * A worker's import graph has to stay pure [1ed2bdf].
 *
 * The alignment worker once imported its FFT from bands.ts, and bands.ts reaches the stores, the log and the project: the
 * inline worker bundle pulled in the whole app and the production build refused it ("UMD and IIFE output formats are not
 * supported for code-splitting builds"). Typecheck, the suite and the dev server all let it through — only the release
 * build noticed. This test reads the source instead: from every `*.worker.ts` it follows each import that survives
 * compilation (not `import type`, not an import whose every name is `type`, not `export type … from`) through the
 * relative modules it reaches, and fails on
 *   - an `@/…` import (the app's alias: the way into the rest of the app),
 *   - a bare package import (react, zustand, node:… — a worker bundles what it imports),
 *   - any module that is a store (src/store/, `*Store.ts`), the log (src/log/), the live engine state (engine/state.ts,
 *     engine/tick.ts) or React (a .tsx file),
 *   - a module that touches the DOM: `window`, `document`, `localStorage`, `sessionStorage` or `navigator` read as the
 *     page's globals (a worker has none of them — a local of the same name, a property, a type or a `typeof x` guard
 *     is not a use), and since 0.23.1 also the window-only APIs (`requestAnimationFrame`, `Image`, `location`, the
 *     dialogs, `matchMedia`, `getComputedStyle`, `AudioContext`, `HTMLElement`), a shorthand `{ document }`, and a read
 *     through the global object (`globalThis.localStorage`, `self.document`),
 *   - a relative import that does not resolve to a file.
 * The failure message prints the whole closure, each module with what imported it.
 *
 * The GENERATOR's registry (engine/kfGen/registry.ts) is held to the same rule although no worker runs it yet
 * [0.23.1]: engine/kfGen promises a generator reads no store, the DOM or `E`, and it once reached zustand, the log,
 * localStorage and the live state through curves.ts — waves.ts took its curve maths from curveTypes.ts, which took
 * it from curves.ts, and audio.ts took the easing names from curves.ts directly. The first worker to run a generator
 * would have failed the release build the way the aligner did. The maths is in engine/curveMath.ts now.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ENGINE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(ENGINE, '..');
const rel = (file: string) => relative(SRC, file).split('\\').join('/');

/** The specifiers a module imports at run time, in source order — TypeScript's own parser, so comments and strings cannot fool it. */
function runtimeImports(fileName: string, text = readFileSync(fileName, 'utf8')): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
      // `import type …`, or `import { type A, type B }` with no default: erased. `import {} from` and `import './x'` are kept (side effects)
      const erased = !!clause && (clause.isTypeOnly || (!clause.name && !!named && named.length > 0 && named.every((e) => e.isTypeOnly)));
      if (!erased) out.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const named = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
      const erased = node.isTypeOnly || (!!named && named.length > 0 && named.every((e) => e.isTypeOnly));
      if (!erased) out.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length && ts.isStringLiteralLike(node.arguments[0])) {
      out.push(node.arguments[0].text);                                              // import('…')
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) {
      out.push(node.moduleReference.expression.text);                                // import x = require('…')
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier.replace(/[?#].*$/, ''));             // './x.worker?worker&inline' is the file './x.worker'
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Why a module in a worker's closure must not be there, or null. */
function forbidden(file: string): string | null {
  const r = rel(file);
  if (r.startsWith('store/') || /Store\.tsx?$/.test(r)) return 'a store';
  if (r.startsWith('log/')) return 'the log';
  if (r === 'engine/state.ts' || r === 'engine/tick.ts') return 'the live engine state';
  if (r.endsWith('.tsx')) return 'React';
  return null;
}

/**
 * The page's globals a worker does not have (or must not lean on): the five the scan began with, and the window-only
 * APIs a module written for the page reaches for without thinking [0.23.1] — the frame clock, images, the address bar,
 * the three dialogs, media queries and computed style, the audio graph, elements.
 */
const DOM_GLOBALS = new Set([
  'window', 'document', 'localStorage', 'sessionStorage', 'navigator',
  'requestAnimationFrame', 'Image', 'location', 'alert', 'confirm', 'prompt', 'matchMedia', 'getComputedStyle', 'AudioContext', 'HTMLElement',
]);
/** The names a module reaches the global object by — `globalThis.document` and `self.localStorage` are reads of the page. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'self']);

/**
 * Where a module reads one of the page's globals, as 'window (line 12)'. The module is bound on its own with no
 * library (noLib, noResolve): a name the checker cannot resolve is a global, and one it can is a local of that
 * name (tempoDetection.ts has a `window` of its own) or an import. A property (`x.window`), a property's or a
 * binding's name (`{ window: 1 }`, `const { window: w } = o`), a type and a `typeof window` guard are not reads.
 * Three ways in that the first scan missed [0.23.1]:
 *   - a shorthand property, `{ document }`: its name is the property's declaration, so the checker resolves it to the
 *     property — the value it reads is getShorthandAssignmentValueSymbol, undefined for a global;
 *   - through the global object: `globalThis.localStorage`, `self.document`, `globalThis['navigator']` (when that
 *     globalThis / self is the global one — a parameter named `self` is not; the checker's own globalThis symbol has
 *     no declarations);
 *   - the window-only APIs above.
 * And two the second scan missed [0.23.1 U3]:
 *   - the global object wrapped: `(globalThis as X).localStorage` (the idiom this codebase uses to reach a global it has
 *     no type for), `(self as any).document`, `globalThis!.localStorage`, `(globalThis).navigator`, `<any>self`, `x
 *     satisfies T` — none of them changes what the expression is, so they are taken off before it is judged;
 *   - destructured from it: `const { document } = globalThis`, `const { requestAnimationFrame: raf } = self`, a
 *     parameter's default, a destructuring assignment — the property read is the binding's propertyName ?? name (or a
 *     string naming it), whatever the local it lands in is called.
 */
function domUses(fileName: string, text = readFileSync(fileName, 'utf8')): string[] {
  const host = ts.createCompilerHost({ noLib: true, noResolve: true });
  const read = host.getSourceFile;
  host.getSourceFile = (name, lang, ...rest) => (resolve(name) === resolve(fileName)
    ? ts.createSourceFile(name, text, lang, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    : read.call(host, name, lang, ...rest));
  const program = ts.createProgram([fileName], { noLib: true, noResolve: true, types: [], jsx: ts.JsxEmit.Preserve }, host);
  const source = program.getSourceFile(fileName);
  if (!source) return [`${rel(fileName)} could not be read`];
  const checker = program.getTypeChecker();
  const inType = (n: ts.Node): boolean => { for (let a: ts.Node | undefined = n.parent; a; a = a.parent) if (ts.isTypeNode(a)) return true; return false; };
  /** An expression without what wraps it and changes nothing it is: (x), x as T, <T>x, x!, x satisfies T. */
  const bare = (e: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertionExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
    return e;
  };
  /** `globalThis` / `self` meaning the global object: unresolved, or the checker's intrinsic globalThis (no declarations) — however wrapped. */
  const globalObject = (wrapped: ts.Expression): boolean => {
    const e = bare(wrapped);
    if (!ts.isIdentifier(e) || !GLOBAL_OBJECTS.has(e.text)) return false;
    const sym = checker.getSymbolAtLocation(e);
    return !sym || !sym.declarations?.length;
  };
  /** The property a destructuring names: an identifier, a string, or a computed string (`['Image']`); null for anything else. */
  const keyName = (key: ts.Node | undefined): string | null => {
    if (!key) return null;
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text;
    if (ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)) return key.expression.text;
    return null;
  };
  /** Where an object binding pattern takes its values from: a declaration's initializer or a parameter's default. */
  const patternSource = (p: ts.ObjectBindingPattern): ts.Expression | undefined =>
    ts.isVariableDeclaration(p.parent) || ts.isParameter(p.parent) ? p.parent.initializer : undefined;
  const out: string[] = [];
  const seen = new Set<ts.Node>();                                              // one read, one line — however many ways found it
  const found = (name: string, at: ts.Node) => {
    if (seen.has(at)) return;
    seen.add(at);
    out.push(`${name} (line ${source.getLineAndCharacterOfPosition(at.getStart()).line + 1})`);
  };
  const visit = (node: ts.Node) => {
    // destructured from the global object: `const { document } = globalThis`, `const { requestAnimationFrame: raf } = self`
    if (ts.isBindingElement(node) && !node.dotDotDotToken && ts.isObjectBindingPattern(node.parent)) {
      const from = patternSource(node.parent);
      const key = node.propertyName ?? node.name;
      const name = keyName(key);
      if (from && name && DOM_GLOBALS.has(name) && globalObject(from)) found(name, key);
    }
    // …and in a destructuring assignment: `({ window: w } = globalThis)`
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && globalObject(node.right)) {
      const target = bare(node.left);
      if (ts.isObjectLiteralExpression(target)) {
        for (const p of target.properties) {
          const key = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
          const name = keyName(key);
          if (key && name && DOM_GLOBALS.has(name)) found(name, key);
        }
      }
    }
    if (ts.isIdentifier(node) && DOM_GLOBALS.has(node.text)) {
      const p = node.parent;
      if (ts.isPropertyAccessExpression(p) && p.name === node) {
        // `x.document` is a property — unless x is the global object, and then it is the page's document
        if (globalObject(p.expression) && !ts.isTypeOfExpression(p.parent)) found(node.text, node);
      } else if (ts.isShorthandPropertyAssignment(p) && p.name === node) {
        if (!checker.getShorthandAssignmentValueSymbol(p)) found(node.text, node);
      } else {
        const aName = ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p)) && p.name === node)
          || (ts.isBindingElement(p) && p.propertyName === node);
        if (!aName && !ts.isTypeOfExpression(p) && !inType(node) && !checker.getSymbolAtLocation(node)) found(node.text, node);
      }
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && DOM_GLOBALS.has(node.argumentExpression.text)
      && globalObject(node.expression) && !ts.isTypeOfExpression(node.parent)) {
      found(node.argumentExpression.text, node.argumentExpression);           // globalThis['navigator']
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

interface Closure { modules: Map<string, string | null>; violations: string[] }

/** Every module a file reaches at run time (with the module that first imported it), and what is wrong on the way. */
function importClosure(entry: string): Closure {
  const modules = new Map<string, string | null>([[entry, null]]);
  const violations: string[] = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    const why = forbidden(file);
    if (why) violations.push(`${rel(file)} is ${why} (imported by ${rel(modules.get(file) ?? file)})`);
    const dom = domUses(file);
    if (dom.length) violations.push(`${rel(file)} touches the DOM: ${dom.join(', ')}`);
    for (const specifier of runtimeImports(file)) {
      if (specifier.startsWith('@/')) { violations.push(`${rel(file)} imports '${specifier}' — the app alias`); continue; }
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) { violations.push(`${rel(file)} imports '${specifier}' — a package`); continue; }
      const target = resolveRelative(file, specifier);
      if (!target) { violations.push(`${rel(file)} imports '${specifier}' — which resolves to no file`); continue; }
      if (target.endsWith('.json')) continue;                                        // data
      if (!modules.has(target)) { modules.set(target, file); queue.push(target); }
    }
  }
  return { modules, violations };
}

const show = (c: Closure) => [...c.modules].map(([m, by]) => `  ${rel(m)}${by ? `  <- ${rel(by)}` : ''}`).join('\n');

function workersUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && !name.startsWith('.')) out.push(...workersUnder(p)); }
    else if (/\.worker\.tsx?$/.test(name)) out.push(p);
  }
  return out.sort();
}

describe('every worker imports only pure modules [1ed2bdf]', () => {
  const found = workersUnder(SRC).map(rel);

  it('finds the workers the app starts (a new one is scanned without being listed)', () => {
    expect(found).toEqual(expect.arrayContaining(['engine/lightactBake.worker.ts', 'engine/songAlign.worker.ts', 'engine/tempoAnalysis.worker.ts']));
  });

  for (const worker of found) {
    it(`${worker}: no store, log, DOM, React, app alias or package anywhere in its import closure`, () => {
      const closure = importClosure(resolve(SRC, worker));
      expect(closure.violations, `${worker} reaches:\n${show(closure)}\n`).toEqual([]);
      expect(closure.modules.size).toBeGreaterThan(1);                                // it was really followed
    });
  }

  it('the graph really is followed — the baker reaches its evaluator and tempo map, the aligner its FFT; type-only imports (state.ts, analysis.ts) are not', () => {
    const names = (w: string) => [...importClosure(resolve(ENGINE, w)).modules.keys()].map(rel);
    expect(names('lightactBake.worker.ts')).toEqual(expect.arrayContaining(['engine/lightactBake.ts', 'engine/parameterEvaluation.ts', 'engine/tempoMap.ts']));
    expect(names('songAlign.worker.ts')).toEqual(expect.arrayContaining(['engine/songAlign.ts', 'engine/fft.ts']));
    expect(names('tempoAnalysis.worker.ts')).toEqual(expect.arrayContaining(['engine/tempoAnalysisCore.ts', 'engine/tempoDetection.ts', 'engine/tempoMap.ts']));
    // parameterEvaluation.ts takes KfPoint from state.ts and tempoMap.ts takes Analysis from analysis.ts — as types, erased
    for (const w of ['lightactBake.worker.ts', 'tempoAnalysis.worker.ts']) expect(names(w)).not.toContain('engine/analysis.ts');
  });

  it('the scan catches what 1ed2bdf fixed: bands.ts — where the aligner once took its FFT from — reaches the stores, the log and a package', () => {
    const closure = importClosure(resolve(ENGINE, 'bands.ts'));
    const text = closure.violations.join('\n');
    expect(text).toMatch(/'@\/store\/app' — the app alias/);
    expect(text).toMatch(/'@\/log\/log' — the app alias/);
    expect(text).toMatch(/'zustand' — a package/);
    expect(text).toMatch(/engine\/state\.ts is the live engine state/);
    expect(text).toMatch(/engine\/projectStore\.ts is a store/);
  });

  it('reads imports as the compiler does: type-only imports are erased, everything else is followed', () => {
    const text = [
      "import type { A } from './a';",
      "import { type B, type C } from './b';",
      "import { type D, e } from './c';",
      "export type { F } from './d';",
      "export { g } from './e';",
      "import './f';",
      "// import { fake } from './comment';",
      "const s = \"import { alsoFake } from './string'\";",
      "const h = () => import('./g');",
      "import x, { type Y } from './h';",
      "export * from './i';",
      "import {} from './j';",
      "export { type K, type L } from './k';",
    ].join('\n');
    expect(runtimeImports('probe.ts', text)).toEqual(['./c', './e', './f', './g', './h', './i', './j']);
  });

  it('reads the page\'s globals as a worker would miss them: a local, a property, a type or a typeof guard is not a use', () => {
    const text = [
      "const a = window.innerWidth;",                                  // line 1: a use
      "export function f() { return localStorage.getItem('k'); }",    // line 2: a use
      "const b = { window: 1 }.window;",                               // a property, twice
      "for (const window of [{ bpm: 1 }]) console.log(window.bpm);",   // a local of that name
      "function g(document: { title: string }) { return document.title; }",
      "type T = typeof window;",                                       // a type
      "const c = typeof navigator !== 'undefined';",                   // a guard
      "import { sessionStorage } from './store';",                     // an import of that name
      "const d = sessionStorage;",
      "// document.body in a comment",
      "const e = \"document.body in a string\";",
      "const h = () => document.body;",                                // line 12: a use
    ].join('\n');
    expect(domUses(join(ENGINE, 'probe.ts'), text)).toEqual(['window (line 1)', 'localStorage (line 2)', 'document (line 12)']);
  });

  it('reads a global however it is reached: a shorthand property, through globalThis / self, and the window-only APIs [0.23.1]', () => {
    const text = [
      "export const a = { document };",                                        // line 1: a shorthand reads the global
      "export const b = globalThis.localStorage;",                              // line 2
      "export const c = self.document.title;",                                  // line 3
      "export const d = globalThis['navigator'];",                              // line 4
      "export const e = requestAnimationFrame(() => 0);",                       // line 5
      "export const f = new Image();",                                          // line 6
      "export const g = location.href;",                                        // line 7
      "export function h() { alert('x'); return confirm('y') && prompt('z'); }", // line 8: three
      "export const i = matchMedia('(x)').matches && getComputedStyle;",         // line 9: two
      "export const j = new AudioContext();",                                   // line 10
      "export const k = (x: unknown) => x instanceof HTMLElement;",             // line 11
      "export const l = { ...{ window } };",                                    // line 12
    ].join('\n');
    expect(domUses(join(ENGINE, 'probe.ts'), text)).toEqual([
      'document (line 1)', 'localStorage (line 2)', 'document (line 3)', 'navigator (line 4)', 'requestAnimationFrame (line 5)',
      'Image (line 6)', 'location (line 7)', 'alert (line 8)', 'confirm (line 8)', 'prompt (line 8)', 'matchMedia (line 9)',
      'getComputedStyle (line 9)', 'AudioContext (line 10)', 'HTMLElement (line 11)', 'window (line 12)',
    ]);
  });

  it('…and still does not count what is not a read of the page: a local in a shorthand, a property name, a chain not on the global, a type, a guard, a parameter named self', () => {
    const text = [
      "export function a() { const document = { title: 't' }; return { document }; }",   // a local, shorthand
      "import { location } from './here'; export const b = { location };",              // an import, shorthand
      "export const c = { alert: 1, confirm() { return 0; }, 'prompt': 2 };",           // property names
      "export const d = (o: { self: { document: 1 } }) => o.self.document;",            // not the global self
      "export function e(el: HTMLElement): Image | null { return el ? null : null; }",  // types
      "const { matchMedia: mm } = { matchMedia: 0 }; export const f = mm;",             // a binding's property name
      "export const g = typeof requestAnimationFrame === 'function';",                   // a guard
      "export const h = typeof globalThis.document === 'undefined';",                    // a guard through globalThis
      "export const i = globalThis.setTimeout;",                                         // globalThis, no DOM name
      "export function j(self: { document: string }) { return self.document; }",        // a parameter named self
      "export const k = globalThis['setTimeout'];",
      "export const l = (o: unknown) => (o as { document: string }).document;",          // a wrapped object that is not the global one [U3]
      "export const m = (o: { self: { navigator: 1 } }) => (o.self as any)!.navigator;",  // …nor the global self
      "export const n = ({ navigator }: { navigator: string }) => navigator;",           // a parameter's own destructuring
      "export function p(self: { document: string }) { const { document } = self; return document; }",   // out of a parameter named self
      "const { location: here } = { location: 1 }; export const q = here;",              // out of an object
      "export const r = (globalThis as any).setTimeout;",                                // wrapped globalThis, no DOM name
      "const { setTimeout: st } = globalThis; export const s = st;",                     // destructured, no DOM name
    ].join('\n');
    expect(domUses(join(ENGINE, 'probe.ts'), text)).toEqual([]);
  });

  it('reads a global through a wrapped global object and out of a destructuring of it [0.23.1 U3]', () => {
    const text = [
      "export const a = (globalThis as { localStorage: Storage }).localStorage;",        // line 1: the idiom parameterGroups.ts uses
      "export const b = (self as any).document;",                                         // line 2
      "export const c = globalThis!.localStorage;",                                        // line 3
      "export const d = (globalThis).navigator;",                                          // line 4
      "export const e = (<any>self).location;",                                            // line 5: an old-style assertion
      "export const f = (globalThis satisfies object as any)['sessionStorage'];",          // line 6
      "const { document } = globalThis; export const g = document;",                       // line 7: once, where it is read
      "const { requestAnimationFrame: raf } = self; export const h = raf;",                // line 8
      "export function i({ matchMedia } = globalThis as any) { return matchMedia; }",      // line 9: a parameter's default
      "let w: unknown; ({ window: w } = (globalThis as any)); export const j = w;",        // line 10: a destructuring assignment
      "const { 'navigator': nav, ['Image']: Img } = self; export const k = [nav, Img];",   // line 11: two, by string
      "export const l = ((globalThis as unknown) as { alert: () => void }).alert;",        // line 12: wrapped twice
      "export const m = typeof (globalThis as any).document === 'undefined';",             // a guard, however wrapped
    ].join('\n');
    expect(domUses(join(ENGINE, 'probe.ts'), text)).toEqual([
      'localStorage (line 1)', 'document (line 2)', 'localStorage (line 3)', 'navigator (line 4)', 'location (line 5)', 'sessionStorage (line 6)',
      'document (line 7)', 'requestAnimationFrame (line 8)', 'matchMedia (line 9)', 'window (line 10)', 'navigator (line 11)', 'Image (line 11)',
      'alert (line 12)',
    ]);
  });

  it('a scratch worker outside the repo: the closure reports the shorthand, globalThis and window-only reads of a module it imports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukture-purity-'));
    try {
      writeFileSync(join(dir, 'scratch.worker.ts'), "import { snapshot } from './scratchHelper';\nself.onmessage = () => postMessage(snapshot());\n");
      writeFileSync(join(dir, 'scratchHelper.ts'), [
        "export function snapshot() {",
        "  const store = globalThis.localStorage;",
        "  return { document, store, at: requestAnimationFrame(() => 0) };",
        "}",
      ].join('\n'));
      const closure = importClosure(join(dir, 'scratch.worker.ts'));
      expect([...closure.modules.keys()].map((m) => m.split(/[\\/]/).pop())).toEqual(['scratch.worker.ts', 'scratchHelper.ts']);
      expect(closure.violations).toHaveLength(1);
      expect(closure.violations[0]).toMatch(/scratchHelper\.ts touches the DOM: localStorage \(line 2\), document \(line 3\), requestAnimationFrame \(line 3\)$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the GENERATOR registry imports only pure modules [0.23.1]', () => {
  const REGISTRY = resolve(ENGINE, 'kfGen/registry.ts');

  it('engine/kfGen/registry.ts: no store, log, DOM, React, app alias or package anywhere in its import closure', () => {
    const closure = importClosure(REGISTRY);
    expect(closure.violations, `engine/kfGen/registry.ts reaches:\n${show(closure)}\n`).toEqual([]);
    const names = [...closure.modules.keys()].map(rel);
    // followed all the way: every generator family, and the curve maths WAVES › CURVE and AUDIO's easing lists use
    expect(names).toEqual(expect.arrayContaining([
      'engine/kfGen/waves.ts', 'engine/kfGen/audio.ts', 'engine/kfGen/envelopes.ts', 'engine/kfGen/rhythm.ts', 'engine/kfGen/song.ts',
      'engine/kfGen/math.ts', 'engine/kfGen/lanes.ts', 'engine/curveTypes.ts', 'engine/curveMath.ts', 'engine/parameterEvaluation.ts',
    ]));
    expect(names).not.toContain('engine/curves.ts');
  });

  it('every module in engine/kfGen but the gallery (its RECENT and ★ FAVOURITES are a device store) is pure on its own', () => {
    const dir = join(ENGINE, 'kfGen');
    const modules = readdirSync(dir).filter((n) => /\.ts$/.test(n) && !/\.test\.ts$/.test(n) && n !== 'gallery.ts');
    expect(modules).toEqual(expect.arrayContaining(['registry.ts', 'waves.ts', 'audio.ts', 'types.ts', 'util.ts']));
    for (const m of modules) {
      const closure = importClosure(join(dir, m));
      expect(closure.violations, `engine/kfGen/${m} reaches:\n${show(closure)}\n`).toEqual([]);
    }
  });

  it('the scan catches the trap it closes: curves.ts — where kfGen once took its curve maths — reaches zustand, the log, localStorage\'s module and the live state', () => {
    const text = importClosure(resolve(ENGINE, 'curves.ts')).violations.join('\n');
    expect(text).toMatch(/engine\/curves\.ts imports 'zustand' — a package/);
    expect(text).toMatch(/engine\/curves\.ts imports '@\/persist\/local' — the app alias/);
    expect(text).toMatch(/engine\/curves\.ts imports '@\/log\/log' — the app alias/);
    expect(text).toMatch(/engine\/state\.ts is the live engine state/);
  });
});

/**
 * KEYFRAMES' snapper and grid table are held to the same rule [0.24.0]: engine/kfSnap.ts is configured wholly by its
 * arguments (engine/kfMagnets.ts gathers the live targets), and engine/kfGrid.ts is import-free — the device prefs
 * validate a saved GRID with it and must stay outside the engine's import cycle. Either one reaching a store, the log
 * or the live state would drag the app into whatever imports it.
 */
describe('the KEYFRAMES snapper and grid import only pure modules [0.24.0]', () => {
  it('engine/kfSnap.ts: no store, log, DOM, React, app alias or package anywhere in its import closure — it reaches the tempo map', () => {
    const closure = importClosure(resolve(ENGINE, 'kfSnap.ts'));
    expect(closure.violations, `engine/kfSnap.ts reaches:\n${show(closure)}\n`).toEqual([]);
    const names = [...closure.modules.keys()].map(rel);
    expect(names).toEqual(expect.arrayContaining(['engine/kfSnap.ts', 'engine/tempoMap.ts']));
    expect(names).not.toContain('engine/analysis.ts');                               // its Analysis is a type, erased
  });

  it('engine/kfGrid.ts: no violation, and nothing at all is imported at run time', () => {
    const closure = importClosure(resolve(ENGINE, 'kfGrid.ts'));
    expect(closure.violations, `engine/kfGrid.ts reaches:\n${show(closure)}\n`).toEqual([]);
    expect([...closure.modules.keys()].map(rel)).toEqual(['engine/kfGrid.ts']);
  });
});

/**
 * The mode UI table (engine/modeUi.ts) is held to the same rule and more [0.25.0]: kfEdit — a module of the engine's
 * import cycle — reads its MODE_UI at load to build INTERP_MODES, which is safe only while modeUi is a LEAF outside the
 * cycle, always evaluated first. So its closure is pinned exactly: itself, the evaluator and the tempo map, nothing else.
 */
describe('the mode UI table is a pure leaf [0.25.0]', () => {
  it('engine/modeUi.ts: no violation, and its closure is exactly modeUi, parameterEvaluation and tempoMap', () => {
    const closure = importClosure(resolve(ENGINE, 'modeUi.ts'));
    expect(closure.violations, `engine/modeUi.ts reaches:\n${show(closure)}\n`).toEqual([]);
    expect([...closure.modules.keys()].map(rel).sort()).toEqual(['engine/modeUi.ts', 'engine/parameterEvaluation.ts', 'engine/tempoMap.ts']);
  });
});

/**
 * Song time (engine/songTime.ts) is held to the same rule [0.24.0]: the formats and grammars read the tempo map and
 * the SMPTE maths only — the live song, the settings and the stores come in through engine/kfTime.ts, which is impure
 * on purpose. A worker (or the baker) can then name positions the way KEYFRAMES does without reaching the app.
 */
describe('song time imports only pure modules [0.24.0]', () => {
  const SONG_TIME = resolve(ENGINE, 'songTime.ts');

  it('engine/songTime.ts: no store, log, DOM, React, app alias or package anywhere in its import closure — and it reaches the tempo map and the SMPTE maths', () => {
    const closure = importClosure(SONG_TIME);
    expect(closure.violations, `engine/songTime.ts reaches:\n${show(closure)}\n`).toEqual([]);
    const names = [...closure.modules.keys()].map(rel);
    expect(names).toEqual(expect.arrayContaining(['engine/songTime.ts', 'engine/tempoMap.ts', 'time/smpte.ts']));
    expect(names).not.toContain('engine/analysis.ts');                               // its Analysis is a type, erased
  });

  it('a scratch copy of songTime.ts whose closure reaches the app store fails the check — the check really runs on it', () => {
    // beside the source, not in the temp folder: its imports must be relative, and the temp folder can be on another drive (CI's runner)
    const scratchRoot = resolve(SRC, '..', 'node_modules', '.cache');
    mkdirSync(scratchRoot, { recursive: true });
    const dir = mkdtempSync(join(scratchRoot, 'strukture-songtime-'));
    try {
      // the real source, its relative imports pointed back at the real modules, plus one import that reaches '@/store/app'
      const to = (file: string) => { const r = relative(dir, file).split('\\').join('/'); return r.startsWith('.') ? r : `./${r}`; };
      const text = readFileSync(SONG_TIME, 'utf8')
        .replace("'./tempoMap'", `'${to(resolve(ENGINE, 'tempoMap'))}'`)
        .replace("'../time/smpte'", `'${to(resolve(SRC, 'time/smpte'))}'`)
        .replace("'./analysis'", `'${to(resolve(ENGINE, 'analysis'))}'`);
      writeFileSync(join(dir, 'songTime.ts'), `import './scratchLeak';\n${text}`);
      writeFileSync(join(dir, 'scratchLeak.ts'), "import { useApp } from '@/store/app';\nexport const leak = () => useApp.getState();\n");
      const closure = importClosure(join(dir, 'songTime.ts'));
      const names = [...closure.modules.keys()].map(rel);
      expect(names).toEqual(expect.arrayContaining(['engine/tempoMap.ts', 'time/smpte.ts']));
      expect(names.some((n) => n.endsWith('scratchLeak.ts'))).toBe(true);
      expect(closure.violations).toHaveLength(1);
      expect(closure.violations[0]).toMatch(/scratchLeak\.ts imports '@\/store\/app' — the app alias$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
