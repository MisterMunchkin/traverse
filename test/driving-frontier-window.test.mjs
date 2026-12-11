import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {normalizeObservation, expectationHolds} from '../src/driving/contract.mjs';
import {decideAction} from '../src/driving/policy.mjs';
import {observedContext} from '../src/driving/context.mjs';
import {drive} from '../src/driving/loop.mjs';

// Synthetic reduction of the native shape: one mapped screen in a large graph, a banner with
// two buttons whose labels repeat as child text, and many unlabeled layout containers.
const route = id => ({id, url: id, guards: [], registrations: []});
const edge = (from, to, label = null) => ({owner: from, from, to, label, kind: 'action', conditions: [], source: {file: from + '.tsx', line: 4}});
const graph = () => ({schema: 'traverse-navigation', schemaVersion: 1, coverage: 'partial-static-source', limits: {unsupported: ['runtime visibility']},
  nodes: [route('/start'), route('/next'), {...route('/account'), guards: [{expression: 'signedIn', truthy: true}]}, ...Array.from({length: 138}, (_, i) => route('/other-' + i))],
  edges: [edge('/start', '/next'), edge('/next', '/account'), ...Array.from({length: 138}, (_, i) => edge('/other-' + i, '/start'))],
  unresolved: [], sites: [], registrations: [], files: {}});
const screenMap = {'/start': [{identifier: 'start-root'}]};
const task = {goal: 'Dismiss the notice', screenMap, expect: {absent: [{label: 'Notice text'}]}};
const layout = (from, count, parent) => Array.from({length: count}, (_, i) => ({index: from + i, parentIndex: i ? from + i - 1 : parent, type: 'android.view.viewgroup'}));
const screen = () => normalizeObservation({nodes: [
  {index: 0, identifier: 'start-root', type: 'android.widget.framelayout'},
  ...layout(1, 6, 0),
  {index: 7, parentIndex: 6, type: 'android.widget.textview', label: 'Notice text'},
  {index: 8, parentIndex: 6, type: 'Button', label: 'Dismiss notice', ref: 'e1', hittable: true},
  {index: 9, parentIndex: 8, type: 'android.widget.textview', label: 'Dismiss notice'},
  {index: 10, parentIndex: 6, type: 'Button', label: 'Update', ref: 'e2', hittable: true},
  {index: 11, parentIndex: 10, type: 'android.widget.textview', label: 'Update now'},
  {index: 12, parentIndex: 6, type: 'android.view.viewgroup', enabled: false},
  {index: 13, parentIndex: 12, type: 'android.widget.textview', label: 'Inside disabled'},
  {index: 14, parentIndex: 6, type: 'TextField', value: 'Draft'},
]}, {target: {platform: 'ios', app: 'test.app'}});
const pick = q => ({choice: 'c0', confidence: 1, probabilities: Object.fromEntries(q.options.map(o => [o.id, o.id === 'c0' ? 1 : 0])), raw: {usage: {input_tokens: 1}}});
function directory(t) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'traverse-fwin-'))); t.after(() => fs.rmSync(d, {recursive: true, force: true})); return d; }

test('model UI omits empty layout rows and text repeating its control, keeping controls, values, disabled rows and containment', () => {
  const o = screen(), rows = observedContext(o), byLabel = label => rows.filter(r => r.label === label);
  assert.equal(rows.length, 8);
  assert.ok(rows.every(r => r.label !== '' || r.identifier || r.value !== undefined || r.enabled === false), 'every kept row carries a label, identifier, value or disabled state');
  for (const control of o.controls) assert.ok(rows.some(r => r.id === control.id), 'offered control ' + control.label + ' is kept');
  assert.equal(byLabel('Dismiss notice').length, 1, 'child text repeating its button is dropped');
  assert.equal(byLabel('Update now').length, 1, 'child text that differs from its button is kept');
  assert.equal(byLabel('Notice text')[0].parent, 0, 'reparented to the nearest kept ancestor');
  assert.equal(byLabel('Update now')[0].parent, 10);
  const disabled = rows.find(r => r.enabled === false && r.label === '');
  assert.ok(disabled, 'an unlabeled disabled row is kept');
  assert.equal(byLabel('Inside disabled')[0].parent, disabled.index);
  assert.equal(rows.find(r => r.value === 'Draft')?.parent, 0, 'an unlabeled row with a value is kept');
  assert.ok(expectationHolds({visible: [{label: 'Dismiss notice'}]}, o), 'expectations still read the full observation');
});

test('model UI keeps an unlabeled active overlay and reparents its controls beneath it', () => {
  const o = normalizeObservation({nodes: [{index: 0, identifier: 'start-root'}, {index: 1, type: 'Alert'}, {index: 2, parentIndex: 1, type: 'Other'}, {index: 3, parentIndex: 2, type: 'Button', label: 'OK', ref: 'e1'}]}, {target: {platform: 'ios', app: 'test.app'}});
  const rows = observedContext(o), overlay = rows.find(r => r.id === o.modalScope.activeId);
  assert.ok(overlay, 'the active overlay row is kept even without a label');
  assert.equal(rows.find(r => r.label === 'OK').parent, overlay.index);
});

test('frontier context "window" sends the matched screen window instead of the complete graph', async () => {
  let request; const g = graph();
  const r = await decideAction({task, observation: screen(), graph: g, policy: 'frontier', frontierContext: 'window', frontier: async q => { request = q; return {pick: 'c0'}; }});
  assert.equal(r.via, 'frontier');
  assert.deepEqual(request.state.navigationGraph.nodes.map(n => n.id), ['/start', '/next']);
  assert.equal(request.context.scope, 'screen-window'); assert.equal(request.context.matchedRoute, '/start');
  assert.equal(request.context.omitted.nodes, g.nodes.length - 2); assert.equal(request.context.screen.runtimeRouteVerified, false);
  assert.ok(JSON.stringify(request).length * 10 < JSON.stringify(g).length, 'request is a small fraction of the graph');
});

// Requirement changed (owner decision 2026-12-09): window is the default; complete is an explicit override.
test('the frontier gets the matched window by default', async () => {
  let request; const g = graph();
  await decideAction({task, observation: screen(), graph: g, policy: 'frontier', frontier: async q => { request = q; return {pick: 'c0'}; }});
  assert.equal(request.context.scope, 'screen-window'); assert.deepEqual(request.state.navigationGraph.nodes.map(n => n.id), ['/start', '/next']);
});

test('frontier context "complete" expands a matched window to the whole graph', async () => {
  let request; const g = graph();
  await decideAction({task, observation: screen(), graph: g, policy: 'frontier', frontierContext: 'complete', frontier: async q => { request = q; return {pick: 'c0'}; }});
  assert.equal(request.state.navigationGraph.nodes.length, g.nodes.length);
  assert.equal(request.context.expandedFrom, 'screen-window'); assert.equal(request.context.window.scope, 'screen-window');
});

test('an unknown screen keeps the complete graph for the frontier even in window mode', async () => {
  let request; const g = graph();
  const unknown = normalizeObservation({nodes: [{index: 0, identifier: 'elsewhere'}, {index: 1, type: 'Button', label: 'Go', ref: 'e1'}]}, {target: {platform: 'ios', app: 'test.app'}});
  const r = await decideAction({task, observation: unknown, graph: g, frontierContext: 'window', frontier: async q => { request = q; return {pick: 'c0'}; }});
  assert.equal(r.localEscalation.code, 'SCREEN_UNKNOWN');
  assert.equal(request.state.navigationGraph.nodes.length, g.nodes.length); assert.equal(request.context.scope, 'complete');
});

test('a saved handoff without a frontier carries the window in window mode', async () => {
  const r = await decideAction({task, observation: screen(), graph: graph(), policy: 'local-first', frontierContext: 'window', ask: async () => ({choice: 'c0', confidence: .5, probabilities: {c0: .5, c1: .5}, raw: {usage: {input_tokens: 1}}})});
  assert.equal(r.kind, 'escalate'); assert.equal(r.reason, 'LOW_MARGIN');
  assert.equal(r.brief.context.scope, 'screen-window'); assert.deepEqual(r.brief.state.navigationGraph.nodes.map(n => n.id), ['/start', '/next']);
});

test('a route named in the goal keeps its owned edges and guards inside the anchored local window (default context)', async () => {
  let asked;
  await decideAction({task: {...task, goal: 'Dismiss the notice, then open /next and continue to /account'}, observation: screen(), graph: graph(), ask: async q => { asked = q; return pick(q); }});
  const window = JSON.parse(asked.state).navigationGraph;
  assert.deepEqual(window.nodes.map(n => n.id), ['/start', '/next', '/account']);
  assert.ok(window.edges.some(e => e.owner === '/next' && e.to === '/account'));
  assert.equal(window.nodes.find(n => n.id === '/account').guards[0].expression, 'signedIn');
  assert.deepEqual(window.context.namedOwners, ['/next', '/account']);
});

test('unknown frontier context is rejected before a runner opens, and drive records the chosen context', async t => {
  await assert.rejects(decideAction({task, observation: screen(), graph: graph(), frontierContext: 'partial'}), /Frontier context must be window or complete/);
  let opened = 0;
  const runner = {name: 'fixture', session: 'owned', target: {platform: 'ios', app: 'test.app'}, open: async () => opened++, close: async () => {}, screenshot: async () => {}, observe: async () => screen(), act: async () => { throw Error('unexpected'); }};
  await assert.rejects(drive({task, graph: graph(), runner, directory: directory(t), frontierContext: 'partial'}), /Frontier context must be window or complete/);
  assert.equal(opened, 0);
  const dir = directory(t);
  const r = await drive({task, graph: graph(), runner, directory: dir, frontierContext: 'window', ask: async () => { throw Error('local unavailable'); }});
  assert.equal(r.status, 'needs-frontier'); assert.equal(r.frontierContext, 'window');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'inputs.json'))).frontierContext, 'window');
  assert.equal(r.escalation.brief.context.scope, 'screen-window');
});

test('repeated text is dropped through nested repeats regardless of order, but text with its own identifier or value stays', () => {
  const o = normalizeObservation({nodes: [
    {index: 0, identifier: 'start-root'},
    {index: 1, parentIndex: 0, type: 'Button', label: 'Save', ref: 'e1'},
    {index: 2, parentIndex: 1, type: 'Other'},
    {index: 3, parentIndex: 2, type: 'StaticText', label: 'Save'},
    {index: 4, parentIndex: 3, type: 'StaticText', label: 'Save'},
    {index: 5, parentIndex: 1, type: 'StaticText', label: 'Save', identifier: 'save-caption'},
    {index: 6, parentIndex: 1, type: 'StaticText', label: 'Save', value: '3 items'},
  ]}, {target: {platform: 'ios', app: 'test.app'}});
  const reversed = {...o, nodes: [...o.nodes].reverse()};
  for (const observation of [o, reversed]) {
    const rows = observedContext(observation);
    assert.deepEqual(rows.filter(r => r.label === 'Save').map(r => r.index).sort(), [1, 5, 6]);
    assert.ok(rows.filter(r => r.index !== 0).every(r => r.parent === (r.index === 1 ? 0 : 1)));
  }
});

test('Android model rows omit bundleId while ownership stays enforced on the full observation', () => {
  const o = normalizeObservation({nodes: [
    {index: 0, bundleId: 'com.example', identifier: 'start-root'},
    {index: 1, parentIndex: 0, bundleId: 'com.example', type: 'Button', label: 'Go', ref: 'e1'},
  ]}, {target: {platform: 'android', app: 'com.example', device: 'emulator-5554'}});
  assert.ok(o.nodes.every(n => n.bundleId === 'com.example'));
  assert.ok(observedContext(o).every(r => !Object.hasOwn(r, 'bundleId')));
});

test('a window-mode handoff keeps the unverified screen receipt and omitted counts', async () => {
  const r = await decideAction({task, observation: screen(), graph: graph(), frontierContext: 'window', ask: async () => { throw Error('local unavailable'); }});
  assert.equal(r.reason, 'LOCAL_UNAVAILABLE');
  assert.equal(r.brief.state.screen.runtimeRouteVerified, false); assert.equal(r.brief.context.screen.runtimeRouteVerified, false);
  assert.equal(r.brief.context.screen.method, 'visible-selector-match'); assert.ok(r.brief.context.omitted.nodes > 0);
  assert.equal(Object.hasOwn(r.brief.context, 'window'), false);
  assert.deepEqual(r.brief.context.ui, {rows: observedContext(screen()).length, omittedRows: screen().nodes.filter(n => n.visible).length - observedContext(screen()).length});
  assert.ok(r.brief.context.ui.omittedRows > 0);
});

test('drive defaults to the window context and records it', async t => {
  const runner = {name: 'fixture', session: 'owned', target: {platform: 'ios', app: 'test.app'}, open: async () => {}, close: async () => {}, screenshot: async () => {}, observe: async () => screen(), act: async () => { throw Error('unexpected'); }};
  const dir = directory(t);
  const r = await drive({task, graph: graph(), runner, directory: dir, ask: async () => { throw Error('local unavailable'); }});
  assert.equal(r.status, 'needs-frontier'); assert.equal(r.frontierContext, 'window');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'inputs.json'))).frontierContext, 'window');
  assert.equal(r.escalation.brief.context.scope, 'screen-window');
});
