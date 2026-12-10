# Screen-state map, windowed context and repeatable runs

Status: proposal, with the owner's decisions recorded at the end (2026-12-09). Nothing here changes the 1,500 estimated-token ceiling, the 0.819 acceptance margin or the character estimator, and nothing claims that native local decisions are validated. This note extends [native local-choice context](native-local-context.md). Its options A–D remain the decision framework for what the local model may receive.

## Summary

Native driving pays for the whole repository graph on almost every decision.

- **Cost today.** A recorded native frontier request is about 84,000–87,000 estimated tokens. For one such request the provider reported 109,452 input tokens for the decision model, plus an auxiliary call of similar size.
- **Why.** Traverse rarely knows the current screen. Without a task `screenMap`, conservative retrieval found no seed on any of the 98 recorded observations, so the complete graph was used. Even when a screen window is matched, frontier requests expand back to the complete graph.

This note proposes four parts:

1. **A screen-state map.** Observed markers and control→destination links, keyed by graph node IDs and written only by explicit commands.
2. **One windowed context for both policies.** The matched screen's window, a trimmed UI, the goal and recent history. The complete graph stays available on request.
3. **Routines.** Verified runs that replay by selector, re-verify every observation and hand back to the policy on drift.
4. **Declarative setup steps.** Relaunch, clear app data and open a URL from the task file, instead of harness shell scripts.

Measured offline, a matched frontier request falls from about 85,000–86,500 to about 3,000–3,200 estimated tokens (medians: 3,009 iOS, 3,224 Android), roughly 96% less. The local model still does not fit under the unchanged ceiling with lossless changes alone (2,074 on iOS, 2,287 on Android). The local-model question returns to the owner with measured components.

## Evidence

These numbers come from offline replays. Each recorded native observation is passed through this repository's own `decisionContext`, `observedContext`, `actionOptions` and `decideAction`. "Today" rows use `a4cfa51`; trimmed-UI and `window` rows use the slice-1 head `c887b6f` on top of it.

The input is a private QA bundle with 98 normalized observations (39 iOS, 59 Android) and a 138-node graph. Fifty-eight of those observations (19 iOS, 39 Android) match the bundle's one-route screen map. Raw observations and graph facts are private, and the replay scripts are not tracked in this repository (measurement script sha256 prefix `7f9d474df672`, request replay `a448c2045e7a`), so the figures cannot be reproduced from it. Slice 1 commits synthetic reductions with the same shapes. Estimates use the existing `ceil(characters / 3)` estimator.

The replay reproduces the recorded receipt exactly: 2,803 estimated tokens, 963 reserved, a 537-token graph allowance, and 134 of 138 nodes omitted.

| Matched observations (iOS n=19, Android n=39) | iOS median (range) | Android median (range) |
| --- | ---: | ---: |
| Frontier request today, whole request through `decideAction` (complete graph) | 84,941 (84,728–84,941) | 86,527 (86,107–87,326) |
| Frontier request with `--frontier-context window` (slice 1), whole request | 3,009 (2,758–3,009) | 3,224 (2,888–4,325) |
| Local window today | 2,803 (2,590–2,803) | 4,388 (3,968–5,187) |
| Reserved today: UI, goal, options, history | 963 (750–963) | 2,548 (2,128–3,347) |
| Reserved with trimmed UI | 924 (673–924) | 1,138 (803–2,240) |
| Local window with trimmed UI | 2,764 (2,513–2,764) | 2,978 (2,643–4,080) |
| Plus lossless dedupe | 2,188 (1,936–2,188) | 2,401 (2,066–3,503) |
| Plus declared-default omission | 2,074 (1,822–2,074) | 2,287 (1,952–3,389) |
| Graph part: today / dedupe / plus defaults | 1,841 / 1,264 / 1,150 | 1,841 / 1,264 / 1,150 |

Frontier rows replay each observation that offers controls through `decideAction` with a capturing frontier, and count the whole request body except the response schema. On the 36 unmatched observations that offer controls, the frontier request is 84,518–85,634 estimated tokens with slice 1, the same in both modes.

How the transforms were measured:

- **Lossless dedupe** runs on the raw graph before windowing. It drops a node's nested registrations only when each one equals a top-level registration, which the window always carries. It drops a source site only when the site has at least one target and every target is an edge at the same file and line whose other fields all equal the site's. Disabled, target-less or unmatched sites stay. An adopted rule must also require the matching edge to be inside the window; on this bundle that changes nothing, because every dropped window site is covered by a window edge.
- **Declared-default omission** keeps edge IDs and every non-default value. It removes only fields equal to a declared default, such as empty conditions or a null label. It is a size probe, not an adopted encoding. An option-B encoding would also need a versioned schema, a decoder with round-trip tests on synthetic graphs (redirects, disabled and target-less sites, unresolved facts) and a binding to the full graph hash.

The replay also measured a compact index of all 138 node IDs. It costs about 1,800 tokens, as much as the window itself, so it is not proposed.

Calibration limits:

- **Estimator vs provider counts.** On one recorded request, the provider counted 109,452 input tokens where the estimator gave 84,511, about 1.3× more. That is one sample. The ceiling gate stays the estimator over the full local input. Provider counts, including the auxiliary call, are reported separately and never mixed with estimates.
- **One app, one screen map.** The bundle is one app, and the screen map covers one start route. Other screens and apps need their own replay.

## 1. Screen-state map

### Artifact

The map is a `traverse-screens` file (`schemaVersion: 1`), validated for schema and bounds on every load, like `screenMap`. It is written only by `traverse screens` commands, never by `drive`. It lives only under `.wayfinder/local/screens.json` (owner decision 4), because learned UI text may be private. Keys are sorted and entries are ordered by graph node ID, so diffs stay stable.

```json
{
  "schema": "traverse-screens",
  "schemaVersion": 1,
  "screens": {
    "/example-a": {
      "basis": "declared",
      "anchors": [{"identifier": "example-a-root"}],
      "fingerprint": "sha256-of-semantic-node-facts",
      "markers": [{"role": "heading", "label": "Example A", "seen": 4}],
      "links": [{"control": {"identifier": "go-example-b"}, "destination": "/example-b", "edgeHint": "nav-…", "outcome": "destination-matched", "seen": 2}]
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `anchors` | Decide matching, with exactly today's `screenMap` semantics: a conjunction of exact selectors, a unique match, and hidden ancestors respected. |
| `markers` | Learned stable selectors. Used only to detect drift, never to match. |
| `links` | Pressing a uniquely matched control on this screen was followed by an observation matching `destination`'s anchors. |
| `edgeHint` | An edge ID recorded with a link. Edge IDs derive from source lines, excerpts or site order, so they change on unrelated edits. A changed hint is rebound to the one edge with the same owner, destination, label, expression and conditions. No match, or more than one, marks the link stale. The hint never decides validity. |
| `fingerprint` | A hash of the node's semantic facts: guards, registrations and owned edges, excluding provenance, edge IDs and any other line- or index-derived value, plus each linked destination's guards. |

### Trust model

- **Basis.** `declared` entries come only from a human `traverse screens label` step or an imported task `screenMap`. Nothing learned becomes an anchor without that step. An app-exposed identifier convention is out of scope.
- **No route attestation.** Every match receipt keeps `method: "visible-selector-match"`, the basis and `runtimeRouteVerified: false`. A map never grants action authority. Models still choose only offered current controls.
- **Learned content is minimal.**
  - Learning reads only `status: verified` runs on a current graph.
  - Eligible markers are identifiers, plus labels of offered controls and of heading rows that contain no digits or `@`, are at most 60 characters long, and were seen on at least two verified runs.
  - Values, text fields, secure fields, entered inputs and other free text are never learned.
  - Each screen keeps at most 8 markers.
- **One owner per anchor.** The map holds project-level anchors. A task `screenMap` stays a per-task inline override for its own routes. When both define a route, the task wins, and the receipt records `anchorSource: "task"` and the disagreement.

### Staleness and graph freshness

The map references graph node IDs and records each entry's semantic fingerprint, not the whole-graph hash. Graph changes affect entries as follows:

| Graph change | Effect on the entry |
| --- | --- |
| Refresh leaves the node's facts unchanged | Usable |
| Node removed | Stale, ignored |
| Guards, registrations, owned edges or a linked destination's guards changed | Stale until relabelled or relearned |
| Only line positions moved (edge IDs change) | Links rebind; the entry stays usable |

`traverse screens check [--json]` reports stale entries against the current graph and writes nothing. Decision receipts record the map hash, the graph hash and each matched entry's binding.

Marker drift is a runtime signal. It is recorded when an observation matches an entry's anchors but fewer than half of its learned markers are present, or matches another entry's markers. The receipt records `drift` with the missing and unexpected selectors, as counts and selector text from the current observation. Matching and behaviour do not change.

## 2. Live and watched updates

- **During a run**, each observation is matched against the task `screenMap`, then the map. The match, basis and any drift go into the decision receipt. Candidate markers, links and drift are written to the run-local `screens-proposed.json`. The map itself is never written during a drive.
- **`traverse screens learn --run RUN_DIR`** previews the change to the map as a diff on stderr, with a JSON summary on stdout under `--json`. `--write` applies it atomically. It refuses runs that are unverified, that ran on a stale graph, or that contain uncertain actions. Re-applying the same run is idempotent.
- **`graph watch`** already refreshes the source graph. After a refresh it reports entries made stale, in the same way as `screens check`. It never edits the map.
- **Mismatch** is visible in the decision receipt, the run result and `screens check`. It leads to `SCREEN_UNKNOWN` only through the existing anchor rules. It never silently changes offered options, window selection or policy.

## 3. One windowed context for both policies

### Trimmed UI

The model-input projection (`observedContext`) keeps today's omissions: refs, geometry, the always-true visible flag and null optional fields. It also omits the per-row Android `bundleId`, which ownership checks already require to be the requested app, and drops two kinds of rows:

- **Empty structure.** A visible row that is not an offered control or overlay, has no label, identifier or value, and is not disabled. Its children are reparented to the nearest kept ancestor.
- **Repeated text.** A row inside an offered control whose label equals that control's label and which has no identifier, value or disabled state.

Offered controls, overlays, labels, values and modal scope are never dropped or shortened, and kept rows keep their enabled and hittability values. Dropped rows carried no label, identifier, value or disabled state; their position survives through reparenting. Nothing is truncated. Expectations, screen matching, stale-target checks and fingerprints keep using the full observation.

For the local model this is a representation change, not a harmless serializer change (decision 2). It is covered by semantic-preservation tests on synthetic fixtures:

- every offered control, overlay and modal scope survives;
- kept rows keep containment;
- disabled and unhittable rows keep their flags.

### Window selection

The anchored window keeps today's facts:

- the matched route's outgoing edges and immediate destinations, with their guards and registrations;
- unresolved alternatives;
- automatic redirect closure;
- source sites at retained locations.

It adds the owners of any graph node the goal names explicitly, so the named node's own guards, registrations and outgoing edges stay in the window. Edges reaching it through intermediate nodes outside the window are not added. The multi-step journey in the native comparison tests that gap. The bundle's goal names no node, so this change does not affect the measured figures. Omitted counts stay in the receipt. Dedupe and declared-default omission belong in this one `decisionContext` projection, not in a second compaction path, if decision 3 adopts them.

### Frontier context

When a screen is matched, the frontier request and saved handoffs carry the same window as the local input. The request context keeps `scope: "screen-window"`, the screen receipt, omitted counts, any goal-named owners and model-UI row counts. The run records `frontierContext` in `inputs.json` and the result. `traverse drive --frontier-context complete` restores the complete graph for that run. The complete graph always stays in `inputs.json`.

When the screen is unknown or ambiguous, the complete graph remains the frontier fallback. Better maps fix those cases; silently cutting context does not. The frontier remains limited to offered current controls, and UI text stays delimited data in the request, as today.

The owner made `window` the default on 2026-12-09, ahead of the full comparison. The first live evidence is one two-decision iOS journey, measured with the pending settle change (branch `fix/settle-after-action`). Both arms verified 3/3, but in those runs the second decision fell back to the complete graph because its screen marker matched twice. With a unique screen marker, the window arm verified 2 of 3 attempts, both decisions windowed, at about 10,790 provider-reported input tokens per run. The other attempt (the second) failed in preflight before any decision. For comparison, a complete-arm run of the same journey used about 219,855; the complete arm was not rerun with the unique marker. The pre-registered native comparison below still runs on the owner's Mac. A regression returns the default to `complete`:

- **Journeys.** The four recorded single-decision journeys: dismiss and tap on iOS, and dismiss and tap on Android, gesture and three-button navigation. Add one multi-step journey with a guarded destination.
- **Arms.** `--policy frontier` with `--frontier-context complete` against `window`. Same build, device, provider, model, effort and limits, 3 attempts per journey per arm, order alternated.
- **Primary outcome.** Verified outcome per attempt. Failures and timeouts stay in the denominators.
- **Regression rule.** On any journey, fewer verified window-arm attempts than verified complete-arm attempts returns the default to `complete`. Wrong-control actions are counted separately.
- **Also reported.** Provider-reported input tokens including the auxiliary call, estimates, frontier calls and wall time.

A frontier change does not touch the research's local settings.

### Local (tev1) window

The local input uses the same window and trimmed UI, gated by the unchanged ceiling and margin. Strict lossless dedupe plus declared-default omission (option B) reduces the graph part from 1,841 to 1,150, which is 38%. Fitting the iOS allowance needs about 69%. The best lossless totals, 2,074 on iOS and 2,287 on Android, still escalate `CONTEXT_LIMIT`. As [native local-choice context](native-local-context.md) requires, B is reported infeasible on its own for these screens.

Observed links make a narrower option-C experiment possible:

- each offered control is annotated with its observed destination and that destination's guards, `same-screen`, or `unlinked`;
- edges reachable only through other controls are omitted, with counts;
- unlinked controls keep the full window, and any ambiguity escalates.

This is a new local-choice contract. It follows the existing note's pre-registration, adversarial cases and native validation. No ceiling or margin change is proposed. A fitting request is not evidence of a correct decision.

The full goal, inputs and the last eight actions are unchanged.

## 4. Repeatable runs without shell scripts

### Setup steps

A task can declare `setup`, which runs after `open` and before the first observation:

```json
{"goal": "Open example B", "setup": [{"type": "relaunch"}, {"type": "clearAppData"}, {"type": "openUrl", "url": "example://b"}], "expect": {"visible": [{"identifier": "example-b-root"}]}}
```

- **Capabilities.** Each type must be listed in `traverse device capabilities --json` for the platform. Otherwise drive fails before any UI action. The error names the unsupported step and suggests `traverse device capabilities`. iOS has no per-app data clear without reinstalling, so `clearAppData` is expected to be Android-only.
- **Explicit opt-in.** Declaring a step in the task is the opt-in for that destructive step. It applies only to the session's explicit target app. The receipt records each step's command and result. Traverse cannot tell a production build from a test build. Use disposable development targets, as the [security guidelines](../security.md) require.
- **URL allowlist.** `openUrl` accepts only URL prefixes saved in project settings by `traverse init`/setup. It rejects userinfo. Query strings are redacted from human output and receipts.
- **Failure.** A failed step ends the run as `status: "setup-failed"`, exit 1, with receipts kept. Setup time is reported in `timings.setupMs` and does not count toward `maxSteps`.
- **Out of scope.** Reinstalls and server-side fixture switches stay outside Traverse.

### Routines

A routine is a verified prefix of actions saved from a run:

```sh
traverse routine save --run RUN_DIR --name example-open-b
```

This writes `.wayfinder/local/routines/example-open-b.json`. The owner decides whether routines can be tracked, under the same rule as the map. Each step records:

- the precondition: the screen-map entry and its fingerprint, or the observation's anchor selectors;
- the target selector, preferring an identifier, then role and label;
- the action type and duration;
- for fills, the task input key (`{"input": "Name"}`), never the literal value;
- the post-condition: the next screen's anchors.

The file also records the graph hash, map hash and source run ID.

Saving refuses unverified runs, uncertain actions, secure fields, and steps whose target does not resolve to exactly one offered control.

Routines are untrusted repository content. Running one requires an explicit opt-in on every run:

```sh
traverse drive --task FILE --routine NAME
```

There is no task field and no automatic selection. Loading validates schema and bounds, prints the step list to stderr, and records the routine's hash in `inputs.json`. Then each step:

1. observes and checks the precondition (a stale map entry counts as drift);
2. resolves the selector to exactly one current offered control;
3. acts through the existing offered-action validation and stale-target check;
4. observes again and checks the post-condition.

Each step is a decision with `via: "routine"` and zero model calls. Routine steps are never counted as local-decision evidence.

When a precondition, selector, post-condition or fill input does not hold, the run records `routineDrift` with the step and the evidence. By default the run then continues with the configured policy, the task goal and the remaining step budget. That handoff carries no extra authority, and later decisions show `via: "tev1"` or `via: "frontier"`. With `--on-drift stop`, drift ends the run as `failed`. A timeout or uncertain execution after dispatch is never repeated, in the routine or after the handoff. It ends the run as today. Completion is decided only by the task's `expect`.

### Command surface

| Command | Writes | stdout with `--json` | Exit |
| --- | --- | --- | --- |
| `traverse screens check` | nothing | `{schema, entries, stale[]}` | 0 current, 1 stale or invalid |
| `traverse screens label --observation FILE --node NODE [--write]` | the map, with `--write` | proposed entry | 0, 1 invalid |
| `traverse screens learn --run RUN_DIR [--write]` | the map, with `--write` | summary of changes | 0, 1 refused |
| `traverse routine save --run RUN_DIR --name NAME` | the routine file; refuses to overwrite | routine summary | 0, 1 refused |
| `traverse drive … [--routine NAME] [--on-drift handoff\|stop] [--frontier-context window\|complete]` | run evidence only | today's result plus `frontierContext`, `routine` and `setup` receipts | unchanged: 0, 1, 2, 130; `setup-failed` is 1 |

`screens label` reads a saved observation file from the session's evidence directory. Help lists only commands that are implemented. Each slice adds its own commands, and docs and help change with it.

## Implementation slices

Each slice is one PR with failing-then-passing behaviour tests on synthetic fixtures, offline-replay evidence for any token claim, and a council review. The contributor gate refuses non-macOS hosts. A Linux machine runs its stages individually, with the macOS-only package smoke and model-setup fixtures as known gaps, and the PR records which stages ran. Native validation happens on the owner's Mac.

1. **Trimmed UI, goal-named owners and the frontier window.** Tests cover:
   - semantic preservation;
   - frontier gets the window by default;
   - `--frontier-context complete` restores the complete graph;
   - unmatched screens still send the complete graph;
   - goal-named owners stay in the window;
   - receipts record `frontierContext`.

   This is the only slice with measured token evidence.
2. **Screen-state map.** Schema and bounds, `screens label|check|learn`, precedence, fingerprints, stale and drift receipts. Tests cover:
   - no write during drive;
   - learn refuses unverified runs;
   - stale entries are ignored with a report;
   - a guard or redirect change marks an entry stale;
   - a line-only move keeps it usable and rebinds its links;
   - an ambiguous rebind marks the link stale.

   Native: learn from two verified runs, then match with no task `screenMap`.
3. **Observed links.** Recorded and shown to the frontier. Local option C stays behind the owner's experiment decision.
4. **Setup steps and routines.** Tests cover:
   - an unsupported step fails before any action;
   - `setup-failed` exits 1;
   - selector drift hands back;
   - `--on-drift stop` ends the run as failed;
   - an uncertain step is never repeated;
   - a missing fill input counts as drift;
   - routine steps make no model calls.

   Native: replay a saved routine on the same build, then on a build with a moved control.

## Not validated

- No native decision by tev1. Frontier-window decision quality rests on one iOS journey with 2 fully windowed verified runs. The pre-registered comparison is still required.
- No map, link, drift or routine behaviour has run yet. Slices 2–4 are designs without token claims.
- The 1.3× estimator ratio comes from one request. The bundle is one app with a one-route screen map.

## Owner decisions (2026-12-09)

1. **Frontier context:** `window` is the default when a screen is matched, with `--frontier-context complete` as the per-run override. This was decided before the full comparison; a regression in that comparison returns the default to `complete`.
2. **Trimmed UI:** the local input (tev1) gets the trimmed UI, the same as the frontier.
3. **Local path:** keep escalation (option A) for now. No option-C or ceiling experiment is authorized, and the ceiling and margin stay unchanged.
4. **Map and routines:** local only, under `.wayfinder/local/`.
5. **Routine drift:** hand back to the policy by default, with no extra authority; `--on-drift stop` stays available.
6. **Public aggregates:** the aggregate figures in this note may be published. They include no UI text, route names or graph facts.
