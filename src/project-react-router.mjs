import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {noSymlinks} from './installation.mjs';
import {CONTRACT, compatibility, manifest, sha, sourceFingerprint} from './extractor-pipeline/contract.mjs';

// Bounded React Router declarative-mode profile. Configuration is hashed, never executed.
export const REACT_ROUTER_PROFILE = 'react-router-declarative-source-inventory/1';
const exists = name => { try { fs.lstatSync(name); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
// React Router 8 requires React 19.2.7 or newer as a peer.
const PACKAGES = [['react-router', '8.5', 0], ['react', '19.2', 7], ['react-dom', '19.2', 7]];
export function inspectReactRouterProject(root) {
  const hashes = {};
  function read(name) {
    const full = path.join(root, name); noSymlinks(full, {label: 'input'});
    const stat = fs.statSync(full), limit = name === 'package-lock.json' ? 16 : 1;
    if (!stat.isFile() || stat.size > limit * 1024 * 1024) throw Error(`${name}: expected regular input under ${limit} MiB`);
    const text = fs.readFileSync(full, 'utf8'); hashes[name] = sha(text); return text;
  }
  const json = name => { try { return JSON.parse(read(name)); } catch (e) { if (e instanceof SyntaxError) throw Error(`${name}: malformed JSON`); throw e; } };
  const pkg = json('package.json'), lock = json('package-lock.json'), versions = {};
  if (![2, 3].includes(lock.lockfileVersion)) throw Error('package-lock.json: npm lockfile v2 or v3 required');
  const declared = {...pkg.dependencies, ...pkg.devDependencies};
  if (declared['react-router-dom']) throw Error('package.json: react-router-dom is the React Router 6/7 package; this profile supports react-router 8.5 imports from "react-router" only');
  if (declared['@react-router/dev']) throw Error('package.json: @react-router/dev means framework mode, which requires another profile');
  for (const [name, line, minimumPatch] of PACKAGES) {
    const installed = json(`node_modules/${name}/package.json`), want = pkg.dependencies?.[name];
    const range = /^(~?)(\d+\.\d+)\.(\d+)$/.exec(want ?? ''), version = installed.version ?? '';
    const patch = Number(/^\d+\.\d+\.(\d+)$/.exec(version)?.[1] ?? NaN);
    if (!range || range[2] !== line || installed.name !== name || !version.startsWith(line + '.') || !(patch >= minimumPatch) || version !== lock.packages?.[`node_modules/${name}`]?.version || want !== lock.packages?.['']?.dependencies?.[name] || (range[1] ? patch < Number(range[3]) : want !== version)) throw Error(`Missing/incompatible installed, declared or locked ${name}; this profile requires ${line}.${minimumPatch ? minimumPatch + '+' : 'x'} as an exact or tilde npm dependency; run npm ci`);
    versions[name] = version;
  }
  if (versions.react !== versions['react-dom']) throw Error('react/react-dom installed versions must match');
  for (const name of ['react-router.config.ts', 'react-router.config.js', 'react-router.config.mjs', 'app/routes.ts', 'app/routes.js']) if (exists(path.join(root, name))) throw Error(`${name}: framework mode requires another profile; config is never executed`);
  if (!exists(path.join(root, 'src'))) throw Error('src/: declarative React Router sources must live under src/');
  // Bundler config never decides declarative routes. It is fingerprinted so a change is visible, never evaluated.
  const vite = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts', 'vite.config.cjs'].filter(name => exists(path.join(root, name)));
  if (vite.length > 1) throw Error('Ambiguous vite.config inputs');
  for (const name of vite) read(name);
  const aliases = {};
  if (exists(path.join(root, 'jsconfig.json')) && exists(path.join(root, 'tsconfig.json'))) throw Error('Ambiguous tsconfig.json/jsconfig.json inputs');
  for (const name of ['tsconfig.json', 'jsconfig.json'].filter(name => exists(path.join(root, name)))) {
    const parsed = ts.parseConfigFileTextToJson(name, read(name));
    if (parsed.error) throw Error(`${name}: malformed JSON`);
    const config = parsed.config;
    if (config.extends || config.references) throw Error(`${name}: inherited or referenced configuration requires another profile`);
    if (Object.hasOwn(config.compilerOptions ?? {}, 'baseUrl')) throw Error(`${name}: baseUrl is unsupported, including '.' and './'; use relative imports or project-relative wildcard aliases`);
    Object.assign(aliases, config.compilerOptions?.paths ?? {});
    for (const [key, values] of Object.entries(aliases)) if (!/^[\w@/-]+\/\*$/.test(key) || !Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string' || !(values[0] === './*' || /^(?:\.\/)?[\w-]+(?:\/[\w-]+)*\/\*$/.test(values[0])) || values[0].replace(/^\.\//, '').split('/').some(p => !p || p === '..' || ['node_modules', '.git', '.wayfinder'].includes(p))) throw Error(`${name}: aliases require one project-relative wildcard target`);
    const keys = Object.keys(aliases);
    if (keys.some(a => keys.some(b => a !== b && a.startsWith(b.slice(0, -1))))) throw Error(`${name}: overlapping aliases are unsupported`);
  }
  const files = {}, includedDirectories = []; let count = 0, bytes = 0;
  function walk(relative, depth = 0) {
    const full = path.join(root, relative); noSymlinks(full, {label: 'input'});
    if (depth > 16 || !fs.statSync(full).isDirectory()) throw Error(`${relative}: invalid/deep source directory`);
    for (const entry of fs.readdirSync(full, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++count > 10000) throw Error('Source entry count exceeds 10000');
      const name = relative + '/' + entry.name;
      if (entry.isSymbolicLink()) throw Error(`Symlink input is unsupported: ${name}`);
      if (entry.isDirectory()) { if (!['node_modules', '.git', '.wayfinder', 'dist', 'build'].includes(entry.name)) walk(name, depth + 1); }
      else if (/\.[jt]sx?$/.test(name) && !/\.d\.ts$/.test(name)) {
        const source = read(name); delete hashes[name]; bytes += Buffer.byteLength(source);
        if (bytes > 16 * 1024 * 1024) throw Error('Source size exceeds 16 MiB');
        files[name] = source;
      }
    }
  }
  // './*' would reach the whole project; it covers the bounded src inventory only.
  const directories = [...new Set(['src', ...Object.values(aliases).map(v => v[0].replace(/^\.\//, '').slice(0, -2)).filter(Boolean)])].sort();
  for (const name of directories) if (exists(path.join(root, name)) && !includedDirectories.some(parent => name.startsWith(parent + '/'))) { walk(name); includedDirectories.push(name); }
  if (!Object.keys(files).length) throw Error('No source files found under src/');
  const fingerprint = sourceFingerprint(files), settings = {framework: {package: 'react-router', version: versions['react-router']}, routing: {config: {aliases, versions}, conventions: {routeRoot: 'src'}}, contract: CONTRACT, profile: REACT_ROUTER_PROFILE};
  const spec = {...settings, source: {revision: `content-sha256:${fingerprint}`, files}}; compatibility(spec);
  return {root, config: {schema: 'wayfinder-project/2', ...settings}, spec, provenance: {schema: 'wayfinder-project-snapshot/1', revisionKind: 'content-addressed-source-not-git-or-build', sourceFingerprint: fingerprint, sourceManifest: manifest(files), inputHashes: hashes, versions, includedDirectories, limitations: ['React Router 8.5 declarative <Routes>/<Route> with React 19.2; configuration is never executed', 'Partial file-level declared navigation, not runtime visibility or auth proof', 'No installed build identity']}};
}
