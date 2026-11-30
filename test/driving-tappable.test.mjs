import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {normalizeObservation} from '../src/driving/contract.mjs';
import {actionOptions} from '../src/driving/policy.mjs';
import {observedContext} from '../src/driving/context.mjs';
import {createAgentDeviceRunner} from '../src/driving/agent-device.mjs';

const target = platform => ({platform, app: 'com.example.fixture', device: 'fixture-device'});
const view = (platform, extra = {}) => ({type: platform === 'android' ? 'android.view.View' : 'Other',
  ...(platform === 'ios' ? {role: 'RCTViewComponentView'} : {}), bundleId: target(platform).app,
  label: 'Choice A', enabled: true, hittable: true, ref: 'e0', ...extra});
const snapshot = nodes => ({appBundleId: 'com.example.fixture', nodes});
const observe = (platform, nodes) => normalizeObservation(snapshot(nodes), {target: target(platform)});

test('explicit native tappability offers a labelled generic view distinctly to both policies', () => {
  for (const platform of ['android', 'ios']) {
    const o = observe(platform, [view(platform)]);
    assert.equal(o.controls.length, 1);
    assert.equal(o.controls[0].role, platform === 'android' ? 'android.view.view' : 'rctviewcomponentview');
    assert.equal(o.controls[0].candidateKind, 'tappable element');
    assert.equal(o.controls[0].tappabilitySource, 'hittable');
    assert.equal(observedContext(o)[0].candidateKind, 'tappable element');
    const options = actionOptions({actionTypes: ['press', 'longpress', 'fill']}, o);
    assert.deepEqual(options.map(n => n.action.type), ['press', 'longpress']);
    assert.ok(options.every(n => n.description.includes('tappable element')));
    assert.ok(options.every(n => !n.description.includes('button')));
  }
});

test('Android clickable is positive evidence only without contradictory negative evidence', () => {
  for (const hittable of [undefined, null]) {
    const o = observe('android', [view('android', {hittable, clickable: true})]);
    assert.equal(o.controls.length, 1);
    assert.equal(o.controls[0].tappabilitySource, 'clickable');
  }
  for (const evidence of [{hittable: false, clickable: true}, {hittable: true, clickable: false}])
    assert.equal(observe('android', [view('android', evidence)]).controls.length, 0);
});

test('generic nodes require positive platform evidence and exclude decoration, uncertain enabled state and secure fields', () => {
  for (const platform of ['android', 'ios']) {
    const excluded = [{hittable: null}, {hittable: undefined}, {hittable: false}, {hittable: 'true'},
      {enabled: undefined}, {enabled: null}, {enabled: false}, {disabled: true}, {label: '  '}, {label: ''}, {ref: null},
      {password: true, value: 'private-value'}, {editable: true}, {role: 'button', type: 'TextField'},
      {type: platform === 'android' ? 'android.widget.TextView' : 'StaticText', role: undefined},
      {type: platform === 'android' ? 'android.widget.ImageView' : 'Image', role: undefined},
      {role: 'heading'}, {role: 'textbox'}, {role: 'securetextbox'}];
    for (const extra of excluded) {
      const o = observe(platform, [view(platform, extra)]);
      // Semantic editable controls retain their existing handling, but are never inferred tap targets.
      assert.equal(o.controls.filter(n => n.candidateKind === 'tappable element').length, 0, JSON.stringify(extra));
      if (!['textbox'].includes(extra.role)) assert.equal(o.controls.length, 0, JSON.stringify(extra));
      assert.ok(!JSON.stringify(o).includes('private-value'));
    }
  }
  assert.equal(observe('ios', [view('ios', {hittable: null, clickable: true})]).controls.length, 0);
  const web = normalizeObservation(snapshot([view('ios')]), {target: {platform: 'web'}});
  assert.equal(web.controls.length, 0);
});

test('inferred controls preserve hidden and covered ancestry and innermost modal scope', () => {
  for (const platform of ['android', 'ios']) {
    for (const blocked of [{visible: false}, {hidden: true}, {visibleToUser: false}, {enabled: false}, {interactionBlocked: 'covered'}]) {
      const o = observe(platform, [view(platform, {index: 0, ref: null, ...blocked}), view(platform, {index: 1, parentIndex: 0, ref: 'e1'}), view(platform, {index: 2, ref: null, label: 'Heading', hittable: null})]);
      assert.equal(o.controls.length, 0);
    }
    const dialog = {index: 1, type: 'Alert', label: 'Dialog', bundleId: target(platform).app};
    const o = observe(platform, [view(platform, {index: 0}), dialog, view(platform, {index: 2, parentIndex: 1, ref: 'e2'})]);
    assert.deepEqual(o.controls.map(n => n.index), [2]);
    const ambiguous = observe(platform, [...snapshot([view(platform, {index: 0}), dialog]).nodes,
      {...dialog, index: 2}]);
    assert.equal(ambiguous.controls.length, 0);
  }
});

test('native inferred targets cannot bypass foreign or unknown Android ownership', () => {
  for (const bundleId of [undefined, null, '', 'com.example.foreign'])
    assert.throws(() => observe('android', [view('android', {bundleId})]), /ownership|another app/);
  assert.throws(() => normalizeObservation({appBundleId: 'com.example.foreign', nodes: [view('ios')]}, {target: target('ios')}), /another app/);
});

test('clickable SystemUI status content is not accepted as passive chrome', () => {
  assert.throws(() => observe('android', [view('android'), {index: 1, bundleId: 'com.android.systemui',
    identifier: 'com.android.systemui:id/clock', type: 'android.widget.TextView', clickable: true}]), /passive chrome/);
});

test('inferred target dispatch refreshes refs and rejects changed app state or evidence', async t => {
  for (const change of [null, {label: 'Choice B'}, {clickable: true}, {hittable: false}, {bundleId: 'com.example.foreign'}, {bundleId: undefined}]) {
    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'traverse-tappable-')));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const screens = [snapshot([view('android')]), snapshot([view('android', {ref: 'e0~s2', ...change})]), snapshot([view('android')])];
    const calls = [];
    const runner = createAgentDeviceRunner({executable: '/fixture/agent-device', session: 'tappable-test', directory, target: target('android'),
      execute: async (command, args) => {
        calls.push(args);
        return {command, args, code: 0, signal: null, stdout: JSON.stringify({success: true, data: args[0] === 'snapshot' ? screens.shift() : {message: 'acknowledged'}}), stderr: ''};
      }});
    const o = await runner.observe();
    assert.equal(o.controls.length, 1);
    const action = {observationId: o.id, type: 'press', target: o.controls[0].id};
    if (change) {
      await assert.rejects(runner.act(action), /UI changed|another app|ownership/);
      assert.equal(calls.filter(args => args[0] === 'press').length, 0);
    } else {
      assert.equal((await runner.act(action)).execution, 'acknowledged');
      assert.deepEqual(calls.find(args => args[0] === 'press').slice(0, 2), ['press', '@e0~s2']);
    }
  }
});
