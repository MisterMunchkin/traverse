import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {normalizeObservation} from '../src/driving/contract.mjs';
import {drive} from '../src/driving/loop.mjs';

// Synthetic reduction of a native stack transition: right after "Log in" is acknowledged, the
// outgoing welcome screen and the incoming sign-in screen are both in the tree; a moment later
// only the sign-in screen remains. The fixture enforces the real runner's rules: an action must
// name the latest observation, and a fresh snapshot with a different fingerprint is refused
// before dispatch.
const route = id => ({id, url: id, guards: [], registrations: []});
const edge = (from, to) => ({owner: from, from, to, label: null, kind: 'action', conditions: [], source: {file: from + '.tsx', line: 3}});
const graph = {schema: 'traverse-navigation', schemaVersion: 1, coverage: 'partial-static-source', limits: {unsupported: []},
  nodes: [route('/welcome'), route('/sign-in')], edges: [edge('/welcome', '/sign-in')], unresolved: [], sites: [], registrations: [], files: {}};
const task = {goal: 'Open the login screen and ask for help with a forgotten password', actionTypes: ['press'],
  screenMap: {'/welcome': [{label: 'Select your role'}], '/sign-in': [{label: 'Welcome Back'}]},
  expect: {visible: [{label: 'Continue to example.com'}]}};
const target = {platform: 'ios', app: 'test.app'};
const welcome = [{type: 'Other', label: 'Select your role'}, {type: 'Button', label: 'Log in', ref: 'e1'}];
const signIn = [{type: 'Other', label: 'Welcome Back'}, {type: 'Button', label: 'Forgot your password?', ref: 'e2'}];
const sheet = [{type: 'Other', label: 'Continue to example.com'}];
const snapshot = nodes => normalizeObservation({nodes: nodes.map((n, index) => ({index, ...n}))}, {target});
function directory(t) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'traverse-settle-'))); t.after(() => fs.rmSync(d, {recursive: true, force: true})); return d; }

function transitionRunner({changing = false} = {}) {
  let screen = 'welcome', pending = null, last = null, observes = 0, spinning = false;
  const calls = [];
  const current = () => {
    if (spinning) return snapshot([...signIn, {type: 'Other', label: 'Loading ' + observes}]);
    if (pending) { const nodes = pending; pending = null; return snapshot(nodes); }
    return snapshot(screen === 'welcome' ? welcome : screen === 'sign-in' ? signIn : [...signIn, ...sheet]);
  };
  const observe = async () => { observes++; calls.push('observe'); last = current(); return last; };
  return {calls, get observes() { return observes; }, name: 'fixture', session: 'owned', target,
    open: async () => calls.push('open'), close: async () => calls.push('close'), screenshot: async () => {}, observe,
    act: async action => {
      if (!last || last.id !== action.observationId) throw Object.assign(Error('Action needs the latest observation'), {code: 'STALE_OBSERVATION'});
      const selected = last, fresh = await observe();
      if (fresh.fingerprint !== selected.fingerprint)
        throw Object.assign(Error('UI changed; select again from the new observation'), {code: 'STALE_OBSERVATION', actionEvidence: {action, execution: 'not-dispatched', observation: fresh}});
      const label = fresh.controls.find(c => c.id === action.target)?.label;
      calls.push('press:' + label);
      if (label === 'Log in' && changing) spinning = true;
      else if (label === 'Log in') { screen = 'sign-in'; pending = [...welcome, ...signIn]; }
      if (label === 'Forgot your password?') screen = 'sheet';
      return {action, execution: 'acknowledged', effect: 'unverified', observation: await observe()};
    }};
}
const byLabel = label => async request => ({pick: request.options.find(o => o.description.includes(label))?.id ?? 'none'});
const frontier = async request => byLabel(request.options.some(o => o.description.includes('Forgot')) ? 'Forgot' : 'Log in')(request);
const events = dir => fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);

test('after an acknowledged action the loop waits for the UI to settle before matching the screen and deciding', async t => {
  const dir = directory(t), runner = transitionRunner(), requests = [];
  const result = await drive({task, graph, runner, directory: dir, policy: 'frontier', frontier: async q => { requests.push(q); return frontier(q); }});
  assert.equal(result.status, 'verified', result.error ?? '');
  assert.equal(result.steps, 2);
  assert.deepEqual(runner.calls.filter(c => c.startsWith('press:')), ['press:Log in', 'press:Forgot your password?']);
  assert.deepEqual(requests.map(q => q.context.screen.status), ['matched', 'matched'], 'the second decision sees one screen, not the transition');
  assert.equal(requests[1].context.screen.route, '/sign-in');
  const settled = events(dir).filter(e => e.type === 'settled');
  assert.equal(settled.length, 2);
  assert.ok(settled.every(e => e.settled === true));
  assert.ok(settled[0].snapshots >= 2, 'the transition snapshot was not accepted as settled');
  assert.equal(settled[1].snapshots, 1, 'an already stable screen costs one confirming snapshot');
});

test('a screen that keeps changing after an action proceeds after a bounded number of snapshots and says so', async t => {
  const dir = directory(t), runner = transitionRunner({changing: true});
  const result = await drive({task, graph, runner, directory: dir, policy: 'frontier', maxSteps: 1, settle: {snapshots: 3, timeoutMs: 60000},
    frontier: async q => ({pick: q.options.find(o => o.description.includes('Log in')).id})});
  assert.equal(result.steps, 1);
  const settled = events(dir).filter(e => e.type === 'settled');
  assert.equal(settled.length, 1);
  assert.equal(settled[0].settled, false);
  assert.equal(settled[0].snapshots, 3);
  assert.equal(result.status, 'step-limit', 'settling never takes an action or consumes a step');
});

test('settle limits are validated before a runner opens', async t => {
  const runner = transitionRunner();
  for (const settle of [{snapshots: 0, timeoutMs: 1000}, {snapshots: 21, timeoutMs: 1000}, {snapshots: 2, timeoutMs: 0}, {snapshots: 2}])
    await assert.rejects(drive({task, graph, runner, directory: directory(t), policy: 'frontier', frontier, settle}), /Settle limits/);
  assert.equal(runner.calls.includes('open'), false);
});
