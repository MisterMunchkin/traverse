import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createFrontier} from '../src/frontier/provider.mjs';
import {decideAction, emptyAccounting, addAccounting} from '../src/driving/policy.mjs';
import {drive} from '../src/driving/loop.mjs';
import {normalizeObservation} from '../src/driving/contract.mjs';
import {providerFixture} from './support/provider-fixture.mjs';
const target = {platform: 'web', app: 'http://fixture'};
const observation = saved => normalizeObservation({nodes: [{role: 'button', label: saved ? 'Saved' : 'Save', ref: 'e1'}]}, {target});
const task = {goal: 'Save', expect: {visible: [{label: 'Saved'}]}};
const graph = {nodes: [], edges: []};
const primary = {inputTokens: 5, cacheCreationInputTokens: 7, cacheReadInputTokens: 11, outputTokens: 3, costUSD: .015, contextWindow: 200000, cacheCreation: {ephemeral5mInputTokens: 7}};
const auxiliary = {inputTokens: 2, cacheCreationInputTokens: 3, cacheReadInputTokens: 4, outputTokens: 1, costUSD: .005};
const decide = frontier => decideAction({task, graph, observation: observation(false), policy: 'frontier', frontier});
const report = reportedModelUsage => decide(async () => ({pick: 'c0', reportedModelUsage}));
const metrics = (inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens, apiCostUsd, reportedCalls = 1) => ({inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens, apiCostUsd, reportedCalls});

test('saved Claude model reports include auxiliary usage without adding overlapping result counters', async t => {
  const f = providerFixture(t, 'claude', 'structured-model-reports');
  const frontier = await createFrontier({settings: f.profile, directory: path.join(f.dir, 'requests'), env: f.env});
  let presses = 0;
  const runner = {target, open: async () => {}, close: async () => {}, screenshot: async () => {},
    observe: async () => observation(presses === 2), act: async () => { presses++; return {execution: 'acknowledged', effect: 'unverified', observation: observation(presses === 2)}; }};
  const result = await drive({runner, task, graph, directory: path.join(f.dir, 'drive'), policy: 'frontier', frontier});
  assert.equal(result.status, 'verified');
  const a = result.accounting;
  assert.equal(a.frontierCalls, 2);
  assert.equal(a.frontierModelReportedInputTokens, 64);
  assert.equal(a.frontierModelReportedOutputTokens, 8);
  assert.deepEqual(a.frontierReportedModels, {'claude-opus-5-5': metrics(46, 6, 14, 22, .03, 2), 'claude-haiku-5-5': metrics(18, 2, 6, 8, .01, 2)});
  assert.equal(a.frontierReportedInputTokens, 100);
  assert.equal(a.frontierReportedApiCostUsd, .04);
  assert.equal(a.frontierInputTokens, null);
  assert.equal(a.costUsd, null);
  assert.equal(a.complete, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.resultFile)).accounting, a);
});

test('model totals include caches once and omit capacities and cache subcategories', async () => {
  const {accounting: a} = await report({primary, auxiliary});
  assert.deepEqual(a.frontierReportedModels.primary, metrics(23, 3, 7, 11, .015));
  assert.equal(a.frontierModelReportedInputTokens, 32);
  assert.equal(a.frontierModelReportedOutputTokens, 4);
});

test('changing reported model sets retain per-model call coverage without inventing absent-model zeroes', async () => {
  const total = emptyAccounting();
  addAccounting(total, (await report({primary, auxiliary})).accounting);
  addAccounting(total, (await report({primary})).accounting);
  assert.equal(total.frontierCalls, 2);
  assert.equal(total.frontierModelReportedInputTokens, 55);
  assert.deepEqual(total.frontierReportedModels.primary, metrics(46, 6, 14, 22, .03, 2));
  assert.deepEqual(total.frontierReportedModels.auxiliary, metrics(9, 1, 3, 4, .005));
});

test('missing, empty, malformed and failed model reports poison combined totals but retain labelled partial rows', async () => {
  for (const frontier of [async () => ({pick: 'c0'}), ...[{}, [], 'bad', null].map(reportedModelUsage => async () => ({pick: 'none', reportedModelUsage})), async () => { throw Error('DEADLINE'); }]) {
    const known = (await report({primary})).accounting, total = emptyAccounting();
    addAccounting(total, known);
    let unknown; try { unknown = (await decide(frontier)).accounting; } catch (e) { unknown = e.decisionAccounting; }
    addAccounting(total, unknown); addAccounting(total, known);
    assert.equal(total.frontierModelReportedInputTokens, null);
    assert.equal(total.frontierModelReportedOutputTokens, null);
    assert.equal(total.frontierCalls, 3);
    assert.deepEqual(total.frontierReportedModels.primary, metrics(46, 6, 14, 22, .03, 2));
    assert.deepEqual(known.frontierReportedModels.primary, metrics(23, 3, 7, 11, .015));
  }
});

test('partial or invalid model components remain independently unknown across aggregation', async () => {
  for (const missing of ['inputTokens', 'cacheCreationInputTokens', 'cacheReadInputTokens']) {
    const partial = {...primary}; delete partial[missing];
    const total = emptyAccounting();
    addAccounting(total, (await report({primary: partial})).accounting);
    addAccounting(total, (await report({primary})).accounting);
    assert.equal(total.frontierReportedModels.primary.inputTokens, null);
    assert.equal(total.frontierModelReportedInputTokens, null);
    assert.equal(total.frontierModelReportedOutputTokens, 6);
  }
  const {accounting: a} = await report({primary: {...primary, costUSD: -1, outputTokens: Infinity}, malformed: null});
  assert.equal(a.frontierReportedModels.primary.apiCostUsd, null);
  assert.equal(a.frontierReportedModels.primary.outputTokens, null);
  assert.equal(a.frontierReportedModels.primary.inputTokens, 23);
  assert.deepEqual(a.frontierReportedModels.malformed, metrics(null, null, null, null, null));
  assert.equal(a.frontierModelReportedInputTokens, null);
});

test('no-call and explicitly reported zero usage remain zero; overflowing model counters remain unknown', async () => {
  const empty = emptyAccounting();
  assert.deepEqual(empty.frontierReportedModels, {});
  assert.equal(empty.frontierModelReportedInputTokens, 0);
  const zero = Object.fromEntries(Object.keys(auxiliary).map(k => [k, 0]));
  assert.deepEqual((await report({zero})).accounting.frontierReportedModels.zero, metrics(0, 0, 0, 0, 0));
  const {accounting: a} = await report({large: {...primary, inputTokens: Number.MAX_VALUE, cacheCreationInputTokens: Number.MAX_VALUE}});
  assert.equal(a.frontierModelReportedInputTokens, null);
});

test('provider model identifiers are inert own keys, including prototype names', async () => {
  const models = Object.fromEntries(['__proto__', 'constructor'].map(k => [k, primary]));
  const total = emptyAccounting();
  addAccounting(total, (await report(models)).accounting);
  addAccounting(total, (await report(models)).accounting);
  assert.equal(Object.getPrototypeOf(total.frontierReportedModels), Object.prototype);
  assert.equal(Object.hasOwn(total.frontierReportedModels, '__proto__'), true);
  assert.deepEqual(total.frontierReportedModels.__proto__, metrics(46, 6, 14, 22, .03, 2));
  assert.deepEqual(JSON.parse(JSON.stringify(total)).frontierReportedModels, total.frontierReportedModels);
});
