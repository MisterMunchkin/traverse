// Host-owned synthetic apps and hand-written facts; never selected by an author.
import assert from 'node:assert/strict';
export const REACT_ROUTER_PROFILE = 'react-router-declarative-source-inventory/1';
export function reactRouterCases() {
  const files = {
    'src/app.tsx': `import {BrowserRouter, Routes, Route, Link} from 'react-router';
import Home from './pages/home';
import Login from './pages/login';
import Projects from './pages/projects';
import NewProject from './pages/new-project';
import Project from './pages/project';
import Files from './pages/files';
import Shell from './layouts/shell';
import RequireAuth from './layouts/require-auth';
export default function App() {
  return <BrowserRouter>
    <Link to="/login" aria-label="Sign in"/>
    <Routes>
      <Route element={<Shell/>}>
        <Route index element={<Home/>}/>
        <Route path="login" element={<Login/>}/>
      </Route>
      <Route element={<RequireAuth/>}>
        <Route path="projects">
          <Route index element={<Projects/>}/>
          <Route path="new" element={<NewProject/>}/>
          <Route path=":pid" element={<Project/>}/>
        </Route>
      </Route>
      <Route path="files/*" element={<Files/>}/>
    </Routes>
  </BrowserRouter>;
}`,
    'src/layouts/shell.tsx': `import {Outlet} from 'react-router';export default function Shell(){return <Outlet/>}`,
    'src/layouts/require-auth.tsx': `import {Navigate, Outlet} from 'react-router';
export default function RequireAuth() {
  if (!signedIn) return <Navigate to="/login"/>;
  return <Outlet/>;
}`,
    'src/pages/home.tsx': `import Menu from '../components/menu';export default()=> <Menu/>`,
    'src/pages/login.tsx': `export default()=>null`,
    'src/pages/projects.tsx': `export default()=>null`,
    'src/pages/new-project.tsx': `export default()=>null`,
    'src/pages/project.tsx': `import {useNavigate as useNav} from 'react-router';
export default function Project() {
  const go = useNav();
  return <><button onClick={()=>go('/projects')}/><button onClick={()=>go(destination)}/><button onClick={()=>go(-1)}/></>;
}`,
    'src/pages/files.tsx': `export default()=>null`,
    'src/components/menu.tsx': `import {Link, NavLink} from 'react-router';export default()=> <><Link to="/projects" aria-label="Projects"/><Link to={computed}/><Link to="/missing/a/b"/><Link to="../login"/><Link to="https://example.test"/><NavLink to="/files/a/b"/><Link to="/projects/42?tab=x#top"/><Link to="/projects/new"/></>`,
  };
  return [
    {name: 'react-router-base', profile: REACT_ROUTER_PROFILE, routeRoot: 'src', files, destination: '/projects', label: 'Projects'},
    {name: 'react-router-changed', profile: REACT_ROUTER_PROFILE, routeRoot: 'src', files: {...files, 'src/components/menu.tsx': files['src/components/menu.tsx'].replace('to="/projects" aria-label="Projects"', 'to="/login" aria-label="Login"')}, destination: '/login', label: 'Login'},
  ];
}
export function reactRouterFacts(g, fixture) {
  assert.deepEqual(g.nodes.map(n => [n.id, n.file]).sort(), [['/', 'src/pages/home.tsx'], ['/login', 'src/pages/login.tsx'], ['/projects', 'src/pages/projects.tsx'], ['/projects/new', 'src/pages/new-project.tsx'], ['/projects/:pid', 'src/pages/project.tsx'], ['/files/*', 'src/pages/files.tsx']].sort(), 'React Router conformance: exact screens');
  assert.ok(g.nodes.every(n => n.url === n.id && n.role === null && !n.guards.length && !n.registrations.length), 'Layout routes do not imply roles or auth guarantees');
  const menu = g.edges.find(e => e.from === '/' && e.label === fixture.label);
  assert.equal(menu?.to, fixture.destination, 'React Router conformance: changed component target');
  assert.deepEqual(menu.componentPath, ['src/pages/home.tsx', 'src/components/menu.tsx']);
  assert.equal(g.edges.filter(e => e.source.file === 'src/app.tsx' && e.to === '/login' && e.label === 'Sign in').length, 6, 'React Router conformance: the routes file wraps every screen');
  assert.ok(g.edges.some(e => e.from === '/' && e.target === '/projects/42?tab=x#top' && e.to === '/projects/:pid'), 'dynamic segment');
  assert.ok(g.edges.some(e => e.from === '/' && e.target === '/projects/new' && e.to === '/projects/new'), 'static segment outranks dynamic');
  assert.ok(g.edges.some(e => e.from === '/' && e.target === '/files/a/b' && e.to === '/files/*'), 'splat');
  assert.ok(g.edges.some(e => e.from === '/projects/:pid' && e.to === '/projects' && e.method === 'navigate' && e.pureNavigation), 'useNavigate alias');
  const redirects = g.edges.filter(e => e.kind === 'redirect');
  assert.deepEqual(redirects.map(e => e.from).sort(), ['/projects', '/projects/:pid', '/projects/new'], 'React Router conformance: layout route scope');
  assert.ok(redirects.every(e => e.method === 'Redirect' && e.to === '/login' && e.componentPath.join() === `${g.nodes.find(n => n.id === e.from).file},src/layouts/require-auth.tsx`));
  assert.deepEqual(redirects[0].conditions, [{expression: '!signedIn', truthy: true, file: 'src/layouts/require-auth.tsx', line: 3}], 'React Router conformance: conditional auth redirect');
  assert.deepEqual(g.unresolved.map(e => [e.owner, e.reason]).sort(), [['/', 'dynamic-target'], ['/', 'missing-route'], ['/', 'relative-target'], ['/', 'external-target'], ['/projects/:pid', 'dynamic-target'], ['/projects/:pid', 'history-dependent']].sort(), 'React Router conformance: uncertainty');
  assert.equal(g.registrations.length, 0);
}
