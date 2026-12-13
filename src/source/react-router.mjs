// Bounded React Router 8.5 declarative profile. No configuration or application code is executed.
import ts from 'typescript';
import {CONTRACT, manifest, sourceFingerprint, sha} from '../extractor-pipeline/contract.mjs';
import {parseTsx, unwrap, attrValue, attrExpression, attrNode, hasSpread, findFunction, openingOf} from './ast.mjs';
import {conditions, targets, localFile, sourceAt, fail} from './next.mjs';

// Data and framework mode decide routes or navigation outside <Routes>/<Route>; another profile must own them.
const DATA_MODE = new Set(['createBrowserRouter', 'createHashRouter', 'createMemoryRouter', 'createStaticRouter', 'createRoutesFromElements', 'createRoutesFromChildren', 'useRoutes', 'RouterProvider', 'redirect', 'redirectDocument', 'replace', 'Form', 'useSubmit', 'useFetcher', 'HydratedRouter']);
const ROUTE_PROPS = new Set(['path', 'index', 'element']);
const STATIC = /^[\w-]+(?:\.[\w-]+)*$/, DYNAMIC = /^:[A-Za-z_]\w*$/;
const literal = value => value?.kind === 'literal' ? value.value : undefined;
const segments = id => id.split('/').filter(Boolean);
// React Router's own ranking (static 10, dynamic 3, empty 1, splat -2, plus segment count). The +2 index
// bonus is omitted: index routes cannot hold a splat here, and two distinct splat-free patterns that both
// match one path have the same segment count, so they differ by a multiple of 7 (static versus dynamic).
function score(id) {
  const parts = id.split('/');
  return parts.filter(p => p !== '*').reduce((total, p) => total + (DYNAMIC.test(p) ? 3 : p === '' ? 1 : 10), parts.length + (parts.includes('*') ? -2 : 0));
}
function matches(pattern, target) {
  const want = segments(target), have = segments(pattern);
  for (let i = 0; i < have.length; i++) {
    if (have[i] === '*') return true;
    if (want[i] === undefined) return false;
    // Matching is case-insensitive unless a route opts in, which this profile does not support.
    if (!DYNAMIC.test(have[i]) && have[i].toLowerCase() !== want[i].toLowerCase()) return false;
  }
  return want.length === have.length;
}
// `shadows` are elementless path parents: React Router matches them (rendering an empty outlet), so a
// lower-ranked screen such as a catch-all must not claim their URL.
function resolve(target, nodes, shadows) {
  if (!target.startsWith('/') || target.startsWith('//')) return {reason: /^(?:[a-z]+:|\/\/)/i.test(target) ? 'external-target' : 'relative-target', candidates: []};
  const pathname = target.split(/[?#]/)[0], ranked = nodes.filter(n => matches(n.url, pathname)).map(n => [n.id, score(n.url)]);
  const best = Math.max(...ranked.map(([, s]) => s)), top = ranked.filter(([, s]) => s === best).map(([id]) => id).sort();
  if (top.length > 1) return {reason: 'ambiguous-route', candidates: top};
  if (shadows.some(url => matches(url, pathname) && score(url) >= best)) return {reason: 'missing-route', candidates: []};
  return top.length === 1 ? {to: top[0]} : {reason: 'missing-route', candidates: []};
}

export function extractReactRouterSource(input, {aliases = {}} = {}) {
  const files = Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)));
  const parsed = new Map(), sites = [], imports = new Map(), declarations = [];
  for (const [file, text] of Object.entries(files)) {
    const sf = /\.[jt]sx$/.test(file) ? parseTsx(file, text) : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
    if (sf.parseDiagnostics.length) fail(sf, sf, 'Source contains syntax errors');
    const names = {links: new Set(), redirects: new Set(), hooks: new Set(), routes: new Set(), route: new Set(), routers: new Set(), library: new Set()};
    const navigators = new Set(), bindings = new Map(), used = new Set(), forwarded = new Set(), reexports = [];
    for (const n of sf.statements) if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && n.importClause) {
      const spec = n.moduleSpecifier.text, clause = n.importClause;
      if (clause.isTypeOnly) continue;
      if (spec === 'react-router-dom') fail(sf, n, 'react-router-dom is the React Router 6/7 package; import from "react-router" in this profile');
      if (spec.startsWith('react-router/') || spec.startsWith('@react-router/')) fail(sf, n, `${spec}: data and framework mode require another profile`);
      if (spec === 'react-router') {
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) fail(sf, n, 'Namespace navigation imports require another extraction profile');
        if (clause.name) fail(sf, n, 'react-router has no default export; use named imports');
        for (const b of clause.namedBindings?.elements ?? []) {
          if (b.isTypeOnly) continue;
          const name = (b.propertyName ?? b.name).text, local = b.name.text;
          if (DATA_MODE.has(name)) fail(sf, b, `${name}: data and framework mode require another profile`);
          names.library.add(local);
          if (['Link', 'NavLink'].includes(name)) names.links.add(local);
          if (name === 'Navigate') names.redirects.add(local);
          if (name === 'useNavigate') names.hooks.add(local);
          if (name === 'Routes') names.routes.add(local);
          if (name === 'Route') names.route.add(local);
          if (['BrowserRouter', 'HashRouter', 'MemoryRouter'].includes(name)) names.routers.add(local);
        }
        continue;
      }
      const local = localFile(files, file, spec, aliases);
      if (clause.name && local !== undefined) bindings.set(clause.name.text, local);
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const b of clause.namedBindings.elements) if (!b.isTypeOnly && local !== undefined) bindings.set(b.name.text, local);
    }
    // Value forwarding stays in the same file-level ownership graph as JSX imports (as in the Next profile).
    for (const n of sf.statements) {
      if (ts.isExportDeclaration(n) && !n.isTypeOnly && (!n.exportClause || ts.isNamedExports(n.exportClause))) {
        const values = n.exportClause?.elements.filter(b => !b.isTypeOnly);
        if (values?.length === 0) continue;
        if (n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
          const spec = n.moduleSpecifier.text, dest = localFile(files, file, spec, aliases);
          if (dest === null) fail(sf, n, `Missing local component re-export input: ${spec}`);
          if (dest !== undefined) reexports.push(dest);
        } else if (!n.moduleSpecifier) for (const b of values ?? []) forwarded.add((b.propertyName ?? b.name).text);
      } else if (ts.isExportAssignment(n) && !n.isExportEquals && ts.isIdentifier(unwrap(n.expression))) forwarded.add(unwrap(n.expression).text);
    }
    // A <Route element> is rendered by the router for its own URL, not by the file declaring it.
    const routeElement = n => ts.isJsxAttribute(n) && n.name.getText(sf) === 'element' && names.route.has(n.parent.parent.tagName.getText(sf));
    const collect = n => {
      if (routeElement(n)) return;
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(unwrap(n.initializer)) && names.hooks.has(unwrap(n.initializer).expression.getText(sf))) {
        if (!ts.isIdentifier(n.name) || !(n.parent.flags & ts.NodeFlags.Const)) fail(sf, n, 'useNavigate requires a const identifier binding');
        navigators.add(n.name.text);
      }
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText(sf);
        used.add(tag.split('.')[0]);
        if (names.routes.has(tag)) declarations.push({file, sf, node: ts.isJsxOpeningElement(n) ? n.parent : n, names, bindings});
        if (names.routers.has(tag) && attrNode(n, 'basename')) fail(sf, n, 'Router basename requires another profile');
      }
      ts.forEachChild(n, collect);
    };
    collect(sf);
    const tracked = new Set([...names.links, ...names.redirects, ...names.hooks, ...navigators]), seen = new Set();
    const boundNames = name => !name ? [] : ts.isIdentifier(name) ? [name.text] : ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? name.elements.flatMap(e => ts.isBindingElement(e) ? boundNames(e.name) : []) : [];
    const checkBindings = n => {
      if (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassExpression(n)) for (const name of boundNames(n.name).filter(name => tracked.has(name))) {
        if (!navigators.has(name) || seen.has(name) || !ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name)) fail(sf, n, 'Shadowed navigation binding is unsupported');
        seen.add(name);
      }
      ts.forEachChild(n, checkBindings);
    };
    checkBindings(sf);
    imports.set(file, [...new Set([...bindings].filter(([name]) => used.has(name) || forwarded.has(name)).map(([name, dest]) => {
      if (!dest) fail(sf, sf, `Missing local component input: ${name}`);
      return dest;
    }).concat(reexports))]);
    parsed.set(file, {sf, names, bindings});
    const add = (n, method, kind, expression, values, label = null, pureNavigation = true) => sites.push({file, method, kind, expression, targets: values, label, pureNavigation, conditions: conditions(sf, n), source: sourceAt(sf, n)});
    const walk = n => {
      if (routeElement(n)) return;
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = n.tagName.getText(sf), link = names.links.has(tag);
        if (link || names.redirects.has(tag)) {
          const expression = attrExpression(n, 'to'), value = literal(attrValue(sf, n, 'to'));
          add(n, link ? 'Link' : 'Redirect', link ? 'action' : 'redirect', expression?.getText(sf) ?? value ?? null, hasSpread(n) ? [] : expression ? targets(sf, expression) : typeof value === 'string' ? [{path: value, conditions: []}] : [], link ? literal(attrValue(sf, n, 'aria-label')) ?? null : null);
        }
      }
      if (ts.isCallExpression(n) && navigators.has(n.expression.getText(sf))) {
        const first = n.arguments[0] && unwrap(n.arguments[0]);
        const delta = first && (ts.isNumericLiteral(first) ? Number(first.text) : ts.isPrefixUnaryExpression(first) && first.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(first.operand) ? -Number(first.operand.text) : undefined);
        if (delta !== undefined && delta >= 0) fail(sf, n, 'Forward history navigation is deferred (navigate(0) reloads; a positive delta goes forward)');
        const pure = ts.isArrowFunction(n.parent) && unwrap(n.parent.body) === n;
        if (delta !== undefined) add(n, 'back', 'history', first.getText(sf), [], null, pure);
        else add(n, 'navigate', 'action', n.arguments[0]?.getText(sf) ?? null, targets(sf, n.arguments[0]), null, pure);
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  if (declarations.length !== 1) throw Error(declarations.length ? `${declarations[1].file}: Exactly one <Routes> declaration is supported; descendant or multiple <Routes> require another profile` : 'No <Routes> declaration found; this profile reads declarative <Routes>/<Route> only');
  const [{file: routesFile, sf, node: routesNode, names, bindings}] = declarations;
  const nodes = [], ancestry = new Map(), shadows = [];
  if (ts.isJsxElement(routesNode) ? routesNode.openingElement.attributes.properties.length : routesNode.attributes.properties.length) fail(sf, routesNode, '<Routes> props such as location require another profile');
  const isRoute = child => (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) && names.route.has(openingOf(child).tagName.getText(sf));
  const children = el => (ts.isJsxElement(el) ? el.children : []).filter(child => {
    if (ts.isJsxText(child) && !child.text.trim() || ts.isJsxExpression(child) && !child.expression) return false;
    if (!isRoute(child)) fail(sf, child, '<Routes> children must be static <Route> declarations; conditional or generated routes require another profile');
    return true;
  });
  const elementFile = (open) => {
    const a = attrNode(open, 'element');
    if (!a) return null;
    const e = a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression && unwrap(a.initializer.expression);
    if (!e || !ts.isJsxSelfClosingElement(e) || !ts.isIdentifier(e.tagName)) fail(sf, a, '<Route element> must be a single self-closing component, such as element={<Page/>}; wrapped elements require another profile');
    const name = e.tagName.text;
    if (names.library.has(name)) fail(sf, a, `<Route element={<${name}/>}> uses a react-router element; redirect routes require another profile`);
    if (bindings.has(name)) { const dest = bindings.get(name); if (!dest) fail(sf, a, `Missing local component input: ${name}`); return dest; }
    if (findFunction(sf, name) || sf.statements.some(s => ts.isClassDeclaration(s) && s.name?.text === name)) return routesFile;
    fail(sf, a, `Missing local component input: ${name}`);
  };
  const route = (el, prefix, layouts) => {
    const open = openingOf(el);
    if (hasSpread(open)) fail(sf, open, 'Spread <Route> props require another profile');
    for (const p of open.attributes.properties) if (!ROUTE_PROPS.has(p.name.getText(sf))) fail(sf, p, `Unsupported <Route> prop ${p.name.getText(sf)}; it requires another profile`);
    const pathAttr = attrNode(open, 'path'), indexAttr = attrNode(open, 'index');
    let path;
    if (pathAttr) {
      const init = pathAttr.initializer, value = init && (ts.isStringLiteral(init) ? init : ts.isJsxExpression(init) && init.expression && unwrap(init.expression));
      if (!value || !(ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) || !value.text) fail(sf, pathAttr, 'Route path must be a static string path');
      path = value.text;
    }
    if (indexAttr && literal(attrValue(sf, open, 'index')) !== true) fail(sf, indexAttr, 'Route index must be the literal true');
    const kids = children(el), file = elementFile(open), index = !!indexAttr;
    if (index && (path !== undefined || kids.length)) fail(sf, open, 'Index routes cannot have a path or child routes');
    if (!file && !kids.length) fail(sf, open, '<Route> needs an element or child routes');
    if (path?.startsWith('/') && prefix.length) fail(sf, pathAttr, 'Absolute child paths require another profile; use a path relative to the parent');
    if (prefix.includes('*') && (path !== undefined || index)) fail(sf, open, 'Splat must be the last segment of a route path');
    const parts = path === undefined ? [] : segments(path);
    parts.forEach((part, i) => {
      if (part.endsWith('?')) fail(sf, pathAttr, 'Optional segments are deferred; declare each path explicitly');
      if (part === '*' ? i !== parts.length - 1 : !STATIC.test(part) && !DYNAMIC.test(part)) fail(sf, pathAttr, part === '*' ? 'Splat must be the last segment of a route path' : `Unsupported route path segment ${part}`);
    });
    const full = [...prefix, ...parts], hasIndexChild = kids.some(k => attrNode(openingOf(k), 'index'));
    // A parent with an index child is only a layout: React Router ranks the index route first at that URL.
    if (file && (index || path !== undefined) && !hasIndexChild) {
      const id = '/' + full.join('/');
      if (nodes.some(n => n.id === id)) fail(sf, open, `Duplicate route path ${id}`);
      nodes.push({id, url: id, file, role: null, registrations: [], guards: []});
      ancestry.set(id, layouts);
    } else if (!file && path !== undefined && !hasIndexChild) shadows.push('/' + full.join('/'));
    for (const kid of kids) route(kid, full, file && kids.length ? [...layouts, file] : layouts);
  };
  for (const child of children(routesNode)) route(child, [], []);
  if (!nodes.length) throw Error(`${routesFile}: <Routes> declares no screens`);
  const edges = [], unresolved = [];
  for (const owner of nodes) {
    // The file rendering <Routes> wraps every screen, like a root layout; ancestor elements wrap their children.
    const queue = [[owner.file], ...[routesFile, ...ancestry.get(owner.id)].map(file => [owner.file, file])], visited = new Set();
    for (let i = 0; i < queue.length; i++) {
      const chain = queue[i], file = chain.at(-1);
      if (visited.has(file) || chain.length > 8) continue;
      visited.add(file);
      for (const site of sites.filter(s => s.file === file)) {
        const common = {owner: owner.id, componentPath: chain, source: site.source, method: site.method, expression: site.expression};
        if (site.kind === 'history' || !site.targets.length) { unresolved.push({...common, reason: site.kind === 'history' ? 'history-dependent' : 'dynamic-target'}); continue; }
        for (const target of site.targets) {
          const result = resolve(target.path, nodes, shadows), fields = {...common, target: target.path, conditions: [...site.conditions, ...target.conditions], label: site.label, pureNavigation: site.pureNavigation, kind: site.kind};
          if (result.to) edges.push({id: 'nav-' + sha(JSON.stringify([owner.id, sites.indexOf(site), site.source, target.path, target.conditions])).slice(0, 16), from: owner.id, to: result.to, ...fields});
          else unresolved.push({...fields, ...result});
        }
      }
      for (const next of imports.get(file) ?? []) queue.push([...chain, next]);
    }
  }
  return {...CONTRACT, parser: 'typescript@' + ts.version, files: manifest(files), sourceFingerprint: sourceFingerprint(files), nodes, registrations: [], sites, edges, unresolved, coverage: 'partial-static-source', limits: {componentDepth: 8, unsupported: ['runtime visibility', 'business/API effects', 'unresolved dynamic targets', 'history-dependent targets', 'imperative helper call graph']}, stats: {files: Object.keys(files).length, nodes: nodes.length, registrations: 0, edges: edges.length, unresolved: unresolved.length}};
}
