import './support/isolated-approval-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {inspectProject, initProject} from '../src/project.mjs';
import {extractNavigationSource} from '../src/source/navigation.mjs';
import {validateGraph, digest} from '../src/extractor-pipeline/contract.mjs';
import {reactRouterCases, reactRouterFacts, REACT_ROUTER_PROFILE} from '../src/extractor-pipeline/fixtures-react-router.mjs';
import {extractionOptions} from '../src/extractor-pipeline/profiles.mjs';
import {createRequest, referenceArtifact, accept, refresh, review, artifactHash, environmentIdentity} from '../src/extractor-pipeline/pipeline.mjs';
import {checkGraph, refreshGraph, watchGraph} from '../src/graph.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const write = (dir, name, value) => { fs.mkdirSync(path.dirname(path.join(dir, name)), {recursive: true}); fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value)); };
const base = reactRouterCases()[0].files;
function fixture(t, dependencies = {'react-router': '8.5.4', react: '19.2.9', 'react-dom': '19.2.9'}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'traverse-rr-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  write(dir, 'package.json', {dependencies});
  write(dir, 'package-lock.json', {lockfileVersion: 3, packages: {'': {dependencies}, ...Object.fromEntries(Object.entries(dependencies).map(([name, version]) => ['node_modules/' + name, {version: version.replace(/^~/, '')}]))}});
  for (const [name, version] of Object.entries(dependencies)) write(dir, `node_modules/${name}/package.json`, {name, version: version.replace(/^~/, '')});
  for (const [name, text] of Object.entries(base)) write(dir, name, text);
  return dir;
}
const extract = project => extractNavigationSource(project.spec.source.files, extractionOptions(project.spec));
const checked = project => validateGraph(extract(project), project.spec.source.files, extractionOptions(project.spec));
const approval = artifact => review(artifact, 'synthetic fixture exact-byte review', 'I reviewed these bytes and trust host execution');
const routes = body => base['src/app.tsx'].replace(/<Routes>[\s\S]*<\/Routes>/, `<Routes>${body}</Routes>`);

test('React Router declarative routes: deterministic screens, layouts, params, redirects and uncertainty', t => {
  const dir = fixture(t), project = inspectProject(dir), options = extractionOptions(project.spec);
  assert.equal(project.config.profile, REACT_ROUTER_PROFILE);
  assert.deepEqual(project.config.framework, {package: 'react-router', version: '8.5.4'});
  assert.deepEqual(project.provenance.versions, {'react-router': '8.5.4', react: '19.2.9', 'react-dom': '19.2.9'});
  for (const c of reactRouterCases()) {
    const g = extractNavigationSource(c.files, options); reactRouterFacts(validateGraph(g, c.files, options), c);
    assert.deepEqual(extractNavigationSource(Object.fromEntries(Object.entries(c.files).reverse()), options), g, 'input order is immaterial');
  }
  assert.equal(fs.existsSync(path.join(dir, '.wayfinder')), false);
});

test('React Router tilde ranges, aliases and an unexecuted Vite config are fingerprinted inputs', t => {
  const dir = fixture(t, {'react-router': '~8.5.2', react: '~19.2.7', 'react-dom': '~19.2.7'});
  write(dir, 'tsconfig.json', {compilerOptions: {paths: {'@ui/*': ['./ui/*']}}});
  write(dir, 'ui/menu.tsx', `import {Link} from 'react-router';export default()=> <Link to="/login" aria-label="Alias"/>`);
  write(dir, 'src/pages/home.tsx', `import Menu from '@ui/menu';export default()=> <Menu/>`);
  write(dir, 'vite.config.ts', `throw Error('MUST-NOT-EXECUTE')`);
  const p = inspectProject(dir), g = checked(p);
  assert.ok(p.provenance.inputHashes['vite.config.ts'] && p.provenance.inputHashes['tsconfig.json']);
  assert.ok(g.edges.some(e => e.from === '/' && e.label === 'Alias' && e.componentPath.join() === 'src/pages/home.tsx,ui/menu.tsx'));
});

test('React Router route ranking follows static, dynamic, splat and case rules, and keeps equal ranks ambiguous', t => {
  const dir = fixture(t);
  write(dir, 'src/app.tsx', routes(`<Route path="/" element={<Home/>}/><Route path=":team/settings" element={<Login/>}/><Route path="docs/:page" element={<Projects/>}/><Route path="files/*" element={<Files/>}/><Route path="files/:id" element={<Project/>}/><Route path="files" element={<Shell/>}/><Route path="archive/*" element={<Files/>}/>`));
  write(dir, 'src/pages/home.tsx', `import {Link} from 'react-router';export default()=> <><Link to="/docs/settings"/><Link to="/files/a"/><Link to="/files"/><Link to="/files/a/b"/><Link to="/archive"/><Link to="/FILES/B"/></>`);
  const g = checked(inspectProject(dir));
  assert.ok(g.unresolved.some(e => e.target === '/docs/settings' && e.reason === 'ambiguous-route' && e.candidates.join() === '/:team/settings,/docs/:page'));
  assert.equal(g.edges.find(e => e.target === '/files/a')?.to, '/files/:id', 'dynamic outranks splat');
  assert.equal(g.edges.find(e => e.target === '/files')?.to, '/files', 'the splat penalty ranks an exact path first');
  assert.equal(g.edges.find(e => e.target === '/archive')?.to, '/archive/*', 'splat matches its prefix');
  assert.equal(g.edges.find(e => e.target === '/FILES/B')?.to, '/files/:id', 'paths match case-insensitively');
  assert.equal(g.edges.find(e => e.target === '/files/a/b')?.to, '/files/*');
  const forged = structuredClone(g); forged.edges.find(e => e.target === '/files/a').to = '/files/*';
  assert.throws(() => validateGraph(forged, inspectProject(dir).spec.source.files, extractionOptions(inspectProject(dir).spec)), /fabricated\/ambiguous resolved route/);
});

test('React Router parents with an index child are layouts, and parents without one are screens', t => {
  const dir = fixture(t);
  write(dir, 'src/app.tsx', routes(`<Route path="projects" element={<Shell/>}><Route index element={<Projects/>}/><Route path=":pid" element={<Project/>}/></Route><Route path="login" element={<Login/>}><Route path="help" element={<Home/>}/></Route>`));
  const g = checked(inspectProject(dir));
  assert.deepEqual(g.nodes.map(n => n.id).sort(), ['/login', '/login/help', '/projects', '/projects/:pid']);
  assert.equal(g.nodes.find(n => n.id === '/projects').file, 'src/pages/projects.tsx', 'index route owns the parent URL');
});

test('React Router elementless path parents still own their URL, so a catch-all cannot claim it', t => {
  const dir = fixture(t);
  write(dir, 'src/app.tsx', routes(`<Route index element={<Home/>}/><Route path="files"><Route path="new" element={<Files/>}/></Route><Route path="*" element={<Login/>}/>`));
  write(dir, 'src/pages/home.tsx', `import {Link} from 'react-router';export default()=> <><Link to="/files"/><Link to="/elsewhere"/><Link to="/files/new"/></>`);
  const g = checked(inspectProject(dir));
  assert.deepEqual(g.unresolved.filter(e => e.target === '/files').map(e => [e.reason, e.candidates]), [['missing-route', []]], 'React Router matches the elementless parent and renders an empty outlet');
  assert.equal(g.edges.find(e => e.target === '/elsewhere')?.to, '/*');
  assert.equal(g.edges.find(e => e.target === '/files/new')?.to, '/files/new');
});

test('React Router history, forward and shadowed navigation keep their honest classes', t => {
  const dir = fixture(t);
  write(dir, 'src/pages/home.tsx', `import {useNavigate} from 'react-router';export default function Home(){const navigate=useNavigate();return <><button onClick={()=>signedIn ? navigate('/login') : navigate(-2)}/><button onClick={()=>navigate(signedIn ? '/login' : next)}/></>}`);
  const g = checked(inspectProject(dir));
  assert.deepEqual(g.edges.find(e => e.from === '/' && e.source.file === 'src/pages/home.tsx').conditions.map(c => [c.expression, c.truthy]), [['signedIn', true]]);
  assert.ok(g.unresolved.some(e => e.owner === '/' && e.method === 'back' && e.reason === 'history-dependent'));
  assert.ok(g.unresolved.some(e => e.owner === '/' && e.method === 'navigate' && e.reason === 'dynamic-target'), 'a partly dynamic conditional stays uncertain');
  write(dir, 'src/pages/home.tsx', `import {useNavigate} from 'react-router';export default function Home(){const navigate=useNavigate();return <button onClick={()=>navigate(1)}/>}`);
  assert.throws(() => extract(inspectProject(dir)), /src\/pages\/home.tsx:1: Forward history navigation is deferred/);
  write(dir, 'src/pages/home.tsx', `import {Link} from 'react-router';export default function Home({Link: Other}){const Link=Other;return <Link to="/login"/>}`);
  assert.throws(() => extract(inspectProject(dir)), /Shadowed navigation binding/);
});

test('React Router unsupported inputs fail precisely without executing config or writing state', t => {
  const mutations = [
    ['src/app.tsx', routes('<Route path=":lang?/docs" element={<Home/>}/>'), /src\/app.tsx:\d+: Optional segments are deferred/],
    ['src/app.tsx', routes('{signedIn && <Route path="login" element={<Login/>}/>}'), /static <Route> declarations/],
    ['src/app.tsx', routes('<Route path="login" Component={Login}/>'), /Unsupported <Route> prop Component/],
    ['src/app.tsx', routes('<Route path="login" lazy={() => import("./pages/login")}/>'), /Unsupported <Route> prop lazy/],
    ['src/app.tsx', routes('<Route path="login" element={<Gate><Login/></Gate>}/>'), /single self-closing component/],
    ['src/app.tsx', routes('<Route path="login" element={<Login/>}/><Route path="/login" element={<Home/>}/>'), /Duplicate route path \/login/],
    ['src/app.tsx', routes('<Route path="projects"><Route path="/projects/new" element={<Login/>}/></Route>'), /Absolute child paths/],
    ['src/app.tsx', routes('<Route path="files/*/more" element={<Files/>}/>'), /Splat must be the last segment/],
    ['src/app.tsx', routes('<Route path="login"/>'), /needs an element or child routes/],
    ['src/app.tsx', routes('<Route path={dynamicPath} element={<Login/>}/>'), /static string path/],
    ['src/app.tsx', routes('<Route path="login" element={<Missing/>}/>'), /Missing local component input: Missing/],
    ['src/pages/files.tsx', `import {Routes, Route} from 'react-router';export default()=> <Routes><Route path="a" element={null}/></Routes>`, /Exactly one <Routes> declaration/],
    ['src/data.tsx', `import {createBrowserRouter} from 'react-router';export const router = createBrowserRouter([])`, /createBrowserRouter: data and framework mode/],
    ['src/ns.tsx', `import * as rr from 'react-router';export default()=> <rr.Link to="/login"/>`, /Namespace navigation imports/],
    ['src/old.tsx', `import {Link} from 'react-router-dom';export default()=> <Link to="/login"/>`, /react-router-dom/],
    ['src/pages/broken.tsx', 'export default function(', /syntax errors/],
    ['react-router.config.ts', `throw Error('MUST-NOT-EXECUTE')`, /react-router.config.ts: framework mode/],
    ['node_modules/react-router/package.json', {name: 'react-router', version: '8.4.0'}, /incompatible.*react-router/],
    ['node_modules/react/package.json', {name: 'react', version: '19.2.3'}, /incompatible.*react/],
    ['tsconfig.json', {compilerOptions: {baseUrl: '.'}}, /baseUrl is unsupported/],
    ['src/app.tsx', base['src/app.tsx'].replace('<Routes>', '<Routes location={fixed}>'), /<Routes> props such as location/],
  ];
  for (const [name, value, expected] of mutations) {
    const dir = fixture(t); write(dir, name, value);
    assert.throws(() => extract(inspectProject(dir)), expected, name);
    assert.equal(fs.existsSync(path.join(dir, '.wayfinder')), false);
  }
  const old = fixture(t, {'react-router-dom': '7.18.7', 'react-router': '8.5.4', react: '19.2.9', 'react-dom': '19.2.9'});
  assert.throws(() => inspectProject(old), /react-router-dom/);
  const nextApp = fixture(t, {'react-router': '8.5.4', next: '16.4.6', react: '19.2.9', 'react-dom': '19.2.9'});
  assert.throws(() => inspectProject(nextApp), /Pages Router/, 'a Next project that also depends on react-router keeps the Next profile');
  const expoApp = fixture(t, {'react-router': '8.5.4', 'expo-router': '57.0.1', react: '19.2.9', 'react-dom': '19.2.9'});
  assert.throws(() => inspectProject(expoApp), error => !/React Router|react-router/.test(error.message), 'an Expo project that also depends on react-router keeps the Expo profile');
});

test('React Router acceptance, exact trust, independent rejection and source refresh reuse the shared pipeline', async t => {
  const dir = fixture(t), request = createRequest(inspectProject(dir).spec), artifact = referenceArtifact(request);
  const changed = structuredClone(artifact); changed.files['extract.mjs'] += '\n// changed';
  await assert.rejects(accept(request, changed, approval(artifact), path.join(dir, 'unreviewed')), /review does not bind/);
  const accepted = await accept(request, artifact, approval(artifact), path.join(dir, 'accepted'));
  assert.equal(accepted.conformance.length, 2);
  const altered = structuredClone(artifact);
  altered.files['extract.mjs'] = artifact.files['extract.mjs'].replace('process.stdout.write(JSON.stringify(', 'const g=(').replace(')));', '));g.edges[0].label="Fabricated";process.stdout.write(JSON.stringify(g));');
  await assert.rejects(accept(request, altered, approval(altered), path.join(dir, 'fabricated')), /REFERENCE_SEMANTICS_MISMATCH/);
  write(dir, 'src/components/menu.tsx', reactRouterCases()[1].files['src/components/menu.tsx']);
  const newer = createRequest(inspectProject(dir).spec);
  reactRouterFacts(await refresh(accepted, newer, path.join(dir, 'refreshed')), reactRouterCases()[1]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'refreshed/refresh.json'))).authorCalls, 0);
  const incompatible = structuredClone(newer); incompatible.compatibility.routing.config.aliases = {'@/*': ['./src/*']};
  await assert.rejects(refresh(accepted, createRequest({...incompatible.compatibility, source: newer.source}), path.join(dir, 'incompatible')), /CACHE_INCOMPATIBLE/);
  const identity = environmentIdentity();
  for (const file of ['src/source/react-router.mjs', 'src/project-react-router.mjs']) assert.ok(identity.reference[file], file);
  assert.ok(identity.pipeline['fixtures-react-router.mjs']);
});

test('React Router CLI graph lifecycle and runtime preflight consume the unchanged graph contract', async t => {
  const dir = fixture(t), cli = path.join(root, 'bin/traverse.mjs'), p = inspectProject(dir);
  const artifact = referenceArtifact(createRequest(p.spec)); write(dir, 'candidate.json', artifact);
  const result = spawnSync(process.execPath, [cli, 'init', '--adapter', path.join(dir, 'candidate.json'), '--trust-adapter', artifactHash(artifact), '--json'], {cwd: dir, encoding: 'utf8', timeout: 30000});
  assert.equal(result.status, 0, result.stdout + result.stderr); assert.equal(JSON.parse(result.stdout).ready, true);
  const {drivingProject} = await import('../src/driving/sessions.mjs');
  assert.equal((await drivingProject(dir)).graph.nodes.length, 6);
  const saved = path.join(dir, '.wayfinder/graph.json'), before = fs.readFileSync(saved);
  write(dir, 'src/components/menu.tsx', reactRouterCases()[1].files['src/components/menu.tsx']);
  assert.equal((await checkGraph(dir)).ready, false);
  assert.equal((await refreshGraph({project: dir})).authorCalls, 0);
  assert.equal((await checkGraph(dir)).ready, true);
  assert.notEqual(digest(fs.readFileSync(saved)), digest(before));
  const valid = fs.readFileSync(saved); write(dir, 'src/pages/home.tsx', 'export default function(');
  await assert.rejects(refreshGraph({project: dir}), /syntax errors/);
  assert.deepEqual(fs.readFileSync(saved), valid, 'failed extraction preserves last valid graph');
});

test('React Router watch refreshes accepted code and reports an unsupported dependency as stale', async t => {
  const dir = fixture(t), artifact = referenceArtifact(createRequest(inspectProject(dir).spec));
  initProject({project: dir}); write(dir, '.wayfinder/extractor/artifact.json', artifact);
  const result = spawnSync(process.execPath, [path.join(root, 'bin/traverse.mjs'), 'init', '--adapter', path.join(dir, '.wayfinder/extractor/artifact.json'), '--trust-adapter', artifactHash(artifact), '--json'], {cwd: dir, encoding: 'utf8', timeout: 30000});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const controller = new AbortController(), events = [];
  const deadline = setTimeout(() => controller.abort(), 15000); t.after(() => clearTimeout(deadline));
  const saved = path.join(dir, '.wayfinder/graph.json'); let valid;
  await watchGraph({project: dir, signal: controller.signal, debounceMs: 15, onEvent(event) {
    events.push(event);
    if (events.length === 1) write(dir, 'src/components/menu.tsx', reactRouterCases()[1].files['src/components/menu.tsx']);
    else if (events.length === 2) { valid = fs.readFileSync(saved); write(dir, 'node_modules/react-router/package.json', {name: 'react-router', version: '8.4.0'}); }
    else controller.abort();
  }});
  assert.deepEqual(events.map(e => e.status), ['ready', 'ready', 'stale']);
  assert.ok(events.slice(0, 2).every(e => e.authorCalls === 0));
  assert.deepEqual(fs.readFileSync(saved), valid);
});

test('React Router barrel re-exports and Link aliases keep owner, source and forwarding provenance once', t => {
  const dir = fixture(t);
  write(dir, 'src/pages/home.tsx', `import {Nav} from '../components';export default()=> <><Nav/><Nav/></>`);
  write(dir, 'src/components/index.ts', `export {default as Nav} from './forward';export type {Unused} from './missing-types';`);
  write(dir, 'src/components/forward.ts', `import Leaf from './leaf';export default Leaf;`);
  write(dir, 'src/components/leaf.tsx', `import {Link as Go, NavLink as Tab} from 'react-router';import Other from './other';export default()=> <><Go to="/login" aria-label="Go"/><Tab to="/projects" aria-label="Tab"/><Other/></>`);
  write(dir, 'src/components/other.tsx', `import Leaf from './leaf';export default()=> <Leaf/>`);
  const g = checked(inspectProject(dir));
  const go = g.edges.filter(e => e.from === '/' && e.label === 'Go');
  assert.equal(go.length, 1, 'an import cycle and a repeated component visit each file once');
  assert.deepEqual(go[0].componentPath, ['src/pages/home.tsx', 'src/components/index.ts', 'src/components/forward.ts', 'src/components/leaf.tsx']);
  assert.equal(g.edges.find(e => e.from === '/' && e.label === 'Tab')?.to, '/projects');
  assert.equal(new Set(g.edges.map(e => e.id)).size, g.edges.length, 'edge IDs are unique');
  assert.deepEqual(extract(inspectProject(dir)), extract(inspectProject(dir)), 'repeat extraction is identical');
  write(dir, 'src/components/index.ts', `export {default as Nav} from './absent';`);
  assert.throws(() => extract(inspectProject(dir)), /src\/components\/index.ts:1: Missing local component re-export input: .\/absent/);
});

test('React Router validator rejects forged screens and forged uncertainty independently', t => {
  const p = inspectProject(fixture(t)), files = p.spec.source.files, options = extractionOptions(p.spec), g = extract(p);
  const forge = (change, expected) => { const f = structuredClone(g); change(f); assert.throws(() => validateGraph(f, files, options), expected); };
  forge(f => { f.nodes[0].file = 'src/pages/absent.tsx'; }, /fabricated route file/);
  forge(f => { f.nodes[0].id = f.nodes[0].url = '/../escape'; }, /fabricated route identity/);
  forge(f => { f.nodes[0].url = '/elsewhere'; }, /fabricated route URL/);
  forge(f => { f.nodes[0].role = 'provider'; }, /fabricated route role/);
  forge(f => { f.unresolved.find(e => e.reason === 'missing-route').reason = 'ambiguous-route'; }, /uncertainty classification/);
  forge(f => { const e = f.unresolved.find(e => e.reason === 'missing-route'); e.candidates = ['/login']; }, /uncertainty endpoints/);
  forge(f => { f.edges.find(e => e.target === '/projects/new').to = '/projects/:pid'; }, /fabricated\/ambiguous resolved route/);
});
