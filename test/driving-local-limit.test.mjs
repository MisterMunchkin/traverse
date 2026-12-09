import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {normalizeObservation} from '../src/driving/contract.mjs';
import * as policy from '../src/driving/policy.mjs';
const {decideAction} = policy;
import {drive} from '../src/driving/loop.mjs';

const route = id => ({id, url: id, guards: [], registrations: []});
const graph = () => ({schema: 'traverse-navigation', schemaVersion: 1, coverage: 'partial-static-source', limits: {unsupported: []}, nodes: [route('/welcome'), route('/done')], edges: [{owner: '/welcome', from: '/welcome', to: '/done', label: 'Next', kind: 'action', conditions: [], source: {file: 'welcome.tsx', line: 4}}], unresolved: [], sites: [], registrations: [], files: {}});
// A goal long enough that the essential local input lands between the default limit and 2,400 estimated tokens.
const task = {goal: 'Finish the welcome step. ' + 'Keep every earlier answer unchanged. '.repeat(120), expect: {visible: [{label: 'Done'}]}};
const snapshot = (labels = ['Next', 'Skip']) => normalizeObservation({nodes: [{index: 0, type: 'Other', label: 'Welcome'}, ...labels.map((label, i) => ({index: i + 1, type: 'Button', label, ref: 'e' + i}))]}, {target: {platform: 'ios', app: 'test.app'}});
const sure = q => ({choice: 'c0', confidence: 1, probabilities: Object.fromEntries(q.options.map(o => [o.id, o.id === 'c0' ? 1 : 0])), raw: {usage: {input_tokens: 1}}});
const unsure = q => ({choice: 'c0', confidence: .6, probabilities: Object.fromEntries(q.options.map(o => [o.id, o.id === 'c0' ? .6 : .4 / (q.options.length - 1)])), raw: {usage: {input_tokens: 1}}});

test('the default local token limit is the research setting of 1,500 and an over-limit input escalates without asking tev1', async () => {
  assert.equal(policy.DEFAULT_LOCAL_TOKEN_LIMIT, 1500);
  let asked = false;
  const r = await decideAction({task, observation: snapshot(), graph: graph(), ask: async q => { asked = true; return sure(q); }});
  assert.equal(r.kind, 'escalate');
  assert.equal(r.brief.localEscalation.code, 'CONTEXT_LIMIT');
  assert.equal(asked, false);
  assert.equal(r.brief.context.budget.limitTokens, 1500);
  const estimate = r.brief.context.budget.estimatedInputTokens;
  assert.ok(estimate > 1500 && estimate <= 2400, `fixture estimate ${estimate} must sit between the two limits`);
});

test('an opt-in local token limit of 2,400 lets the same input reach tev1 and records the limit used', async () => {
  let asked;
  const r = await decideAction({task, observation: snapshot(), graph: graph(), localTokenLimit: 2400, ask: async q => { asked = q; return sure(q); }});
  assert.equal(r.via, 'tev1');
  assert.ok(asked);
  assert.equal(r.localEvidence.context.budget.limitTokens, 2400);
  assert.ok(r.localEvidence.context.budget.estimatedInputTokens > 1500);
});

test('raising the token limit leaves the 0.819 acceptance margin in force', async () => {
  const r = await decideAction({task, observation: snapshot(), graph: graph(), localTokenLimit: 2400, ask: async q => unsure(q)});
  assert.equal(r.kind, 'escalate');
  assert.equal(r.brief.localEscalation.code, 'LOW_MARGIN');
});

test('the local token limit must be an integer within what the pinned model context can hold', async () => {
  assert.equal(policy.MAX_LOCAL_TOKEN_LIMIT, 4000);
  for (const localTokenLimit of [0, -1, 1500.5, '2400', 4001, null])
    await assert.rejects(decideAction({task, observation: snapshot(), graph: graph(), localTokenLimit, ask: async q => sure(q)}), /Local token limit/);
});

test('the local token limit widens only what tev1 sees; the frontier brief is the one built at 1,500', async () => {
  // An unrelated route makes the complete graph larger than the retrieved one, so the two limits pick different windows.
  const wider = () => { const g = graph(); g.nodes.push(route('/elsewhere')); g.edges.push({owner: '/elsewhere', from: '/elsewhere', to: '/done', label: 'Elsewhere', kind: 'action', conditions: [], source: {file: 'elsewhere.tsx', line: 2}}); return g; };
  const base = await decideAction({task, observation: snapshot(), graph: wider(), ask: async q => sure(q)});
  const raised = await decideAction({task, observation: snapshot(), graph: wider(), localTokenLimit: 2400, ask: async q => unsure(q)});
  assert.equal(base.brief.localEscalation.code, 'CONTEXT_LIMIT');
  assert.equal(raised.brief.localEscalation.code, 'LOW_MARGIN');
  assert.equal(raised.localContext.scope, 'complete');
  assert.notEqual(base.brief.context.scope, 'complete');
  assert.deepEqual(raised.brief.state, base.brief.state);
  assert.deepEqual(raised.brief.context, base.brief.context);
  assert.equal(raised.brief.context.budget.limitTokens, 1500);
  for (const [budget, limit] of [[raised.localContext.budget, 2400], [base.localContext.budget, 1500]]) assert.deepEqual([budget.limitTokens, budget.graphTokenBudget], [limit, Math.max(0, limit - budget.reservedTokens)]);
});

test('drive records the local token limit in its inputs and result, defaulting to 1,500', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'traverse-limit-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const runner = () => {
    let done = false;
    const now = () => snapshot(done ? ['Done'] : ['Next', 'Skip']);
    return {name: 'fixture', session: 'owned', target: {platform: 'ios', app: 'test.app'}, open: async () => {}, close: async () => {}, screenshot: async () => {}, observe: async () => now(), act: async () => { done = true; return {execution: 'acknowledged', observation: now()}; }};
  };
  for (const [name, limit, expected] of [['default', undefined, 1500], ['raised', 2400, 2400]]) {
    const d = path.join(dir, name);
    fs.mkdirSync(d);
    const r = await drive({runner: runner(), task, graph: graph(), directory: d, ask: async q => sure(q), localModel: 'tev1', ...(limit ? {localTokenLimit: limit} : {})});
    assert.equal(r.localTokenLimit, expected);
    assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'inputs.json'), 'utf8')).localTokenLimit, expected);
  }
});
