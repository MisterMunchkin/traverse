# Driving checkpoint

Traverse owns graph context, current choices, tev1/frontier policy and verification. The built-in runner uses agent-device for live UI and device commands. Its small internal contract is `open`, `observe`, `act`, recording/screenshot and `close`; it is not a public plugin API. Alternative runners would need the same observation, stale-target, uncertainty, deadline and ownership behaviour.

This guide describes the packaged runner and driving contracts. Help/version and graph extraction do not need agent-device or a model; validation coverage is recorded below.

## Device lifecycle

```sh
traverse device capabilities --json
traverse device list --platform ios --json
traverse device boot --platform ios --device ACTUAL_UDID
traverse device shutdown --platform ios --device ACTUAL_UDID
```

Use a discovered iOS UDID or Android serial, never an invented ID. These commands invoke agent-device directly; boot/shutdown require explicit selection. Create/delete capabilities are false because the inspected CLI provides no documented command for them. No simulator-control fallback is bundled. Automatic run cleanup closes its own app/session and preserves the device. Explicit shutdown is a separate targeted operation.

`--agent-device /absolute/executable` overrides PATH lookup. A session records the resolved executable, launcher hash and reported version, plus a unique underlying session and explicit target. Observe, act and close resolve the current explicit selection or PATH again and require it to match the recorded path and launcher hash; saved metadata does not select an executable. Repeat `--agent-device` for a custom runner outside PATH. Full session authority (target, underlying runner session and lifecycle state) lives in private user state outside the canonical project, under `$XDG_STATE_HOME/traverse/driving-sessions` or `~/.local/state/traverse/driving-sessions`. Repository `session.json` files are diagnostics only. Copied, legacy or moved sessions require a fresh `session open` with a new name; existing repository metadata is never imported as authority. Removing repository diagnostics does not free a private session name. Keep private state available until targeted cleanup completes. The launcher hash is not a transitive dependency or installed-app build attestation, and an operator-controlled PATH remains trusted input.

## Inspect and act

From an initialized supported repository with a current graph:

```sh
traverse session open --session checkout-1 --platform web --app http://127.0.0.1:8081 --json
traverse session observe --session checkout-1 --json
traverse session act --session checkout-1 --action /absolute/action.json --json
traverse session close --session checkout-1 --json
```

Native open additionally requires `--platform ios|android --device ACTUAL_ID --app ACTUAL_BUNDLE_OR_PACKAGE`. Choose a fresh session name for each open. State/evidence is automatically created beneath `.wayfinder/local/sessions/NAME`, which init ignores. Sessions operate serially under an exclusive lock. A failed/closed name is retained as evidence rather than overwritten.

Native semantic types are normalized independently of native class roles, with explicit supported Android widget mappings. Generic views are not assumed to be buttons; conflicting native semantics fail closed. Password fields, `visibleToUser: false`, and covered ancestors retain their restrictions.

A labelled generic native view can be offered as a **tappable element**, without changing its native role, only when the snapshot explicitly reports `enabled: true` and positive tappability. Supported generic types are Android `View`, `ViewGroup`, `FrameLayout`, `LinearLayout`, `RelativeLayout` (with their full platform class names), and iOS `Other` / `RCTViewComponentView`; both reported role and type must be generic. Text/image decoration, blank labels, editable or secure fields, and conflicting semantics are not promoted. Existing visibility, ancestor, current-ref and innermost-modal checks still apply.

Android requires `hittable: true` or `clickable: true` with neither field explicitly false. iOS requires the snapshot's own `hittable: true`; missing or null hittability is unknown. Regular iOS snapshots can omit unverified hittability, so otherwise tappable generic controls remain unavailable in that case. Labels, geometry and class names alone do not establish tappability. This change therefore does not guarantee that every iOS custom control becomes available.

Inferred nodes carry `candidateKind: "tappable element"` and `tappabilitySource: "hittable" | "clickable"`; offered press/longpress descriptions also identify them as tappable elements. Android clickable evidence and inferred metadata participate in the app semantic fingerprint. Fresh observation and ownership checks still run before dispatch; a real app-state or eligibility change invalidates the action. These rules have synthetic coverage; device validation is separate.

Android requires per-node `bundleId` ownership for the requested package; the snapshot's top-level `appBundleId` alone is not foreground evidence. Foreign or mixed app nodes, missing ownership, an absent requested app, and unrecognized system windows reject the observation. This is conservative accessibility-window evidence, not an independent OS resumed-activity attestation. Permission dialogs, keyboards, split-screen and OEM layouts outside the recognized set may therefore stop driving; no fallback guesses the foreground app.

Recognized Android SystemUI status roots (`clock`, `mobile_combo`, `battery`), noninteractive status images within their vertical band, and the `navigation_bar_frame` subtree are excluded from app controls, expectations and fingerprints. App-relative node identities survive chrome insertion/removal, so clock and signal changes do not stale an in-app action. App text, state, geometry, visibility and modal changes still invalidate the action. Raw command receipts retain the original full snapshot for diagnosis. This projection has synthetic coverage; device revalidation remains pending.

An observation includes `id`, capture time, explicit target, semantic fingerprint, normalized nodes, enabled/visible current controls and overlays. One unfiltered `snapshot --json` supplies both semantic verification and its own current refs; an interactive-only projection cannot prove text absence. It captures accessibility/DOM information now; it does not continuously watch the device. `graph watch` separately monitors repository sources. No route is inferred merely because it exists in source. Unrecognized/OS surfaces remain in raw receipts; unsupported Android surfaces fail closed.

Example action file, using IDs returned by the actual observation:

```json
{"observationId":"ACTUAL_OBSERVATION_ID","type":"press","target":"ACTUAL_CONTROL_ID"}
```

For a hold use `type: "longpress"`, the current `target`, and optional integer `durationMs` (1–10000; default 800). The command releases before the next observation: a post-action snapshot does not verify appearance during the hold. For text use `type: "fill"` and `value`; scrolling uses `type: "scroll", direction: "down"` (also up/top/bottom); navigation uses `type: "back"`. Unknown fields/actions are rejected. Secure fields are not offered for automated text entry. When a native target specifies a bundle identifier and the snapshot reports a different bundle identifier, the observation is rejected even if it contains a dialog. A dialog does not grant authority over another application; a system-owned permission surface reporting another bundle remains rejected. Only the unique innermost active dialog authorizes controls; independent modal scopes with no provable order offer none. Noninteractive containers do not inherit their own lack of hittability into actionable descendants.

Before dispatch, act takes another snapshot. Semantic change rejects the action with a new observation; unchanged semantics use newly captured opaque refs, including any snapshot pin. There remains a race between the final check and platform dispatch. No atomic UI guarantee is implied. A command acknowledgement and its subsequent observation are separate receipt fields. A timeout after dispatch leaves the effect uncertain and never automatically repeats the mutation.

After an acknowledged action, `drive` re-observes until two consecutive snapshots have the same semantic fingerprint, at most 4 snapshots or 6000 ms, before matching the screen and deciding again. This lets a navigation transition finish, so the outgoing and incoming screens are not both matched and the next action is not refused as stale. Each wait is recorded as a `settled` event with its snapshot count and whether the UI settled. Settling never acts and does not count as a step. With a task `screenMap`, a snapshot whose match is ambiguous (markers of more than one mapped screen are visible, or one screen's marker matches several nodes) never counts as settled, even when it repeats, because an outgoing screen can linger unchanged before it leaves. A screen that is ambiguous by design therefore never settles: every action on it waits the full bound and records `settled: false` with `reason: "screen-ambiguous"`. Keep each screen's selectors unique. Only an ambiguous match blocks settling; an unknown screen (no mapped markers) settles as soon as it is stable. A screen still changing or still ambiguous at the bound proceeds with its latest snapshot; look for `settled: false` and its `reason` (`changing` or `screen-ambiguous`) in `events.jsonl`. The comparison is the same semantic fingerprint the pre-dispatch check uses, so geometry changes such as a spinner keep the screen unsettled. Each action therefore costs 1–4 extra snapshots and up to about 6 s, checked between snapshots and counted toward the driving timeout. Expectations are evaluated on the settled snapshot, so a state that disappears within the wait, such as a short toast, can be missed. The action receipt keeps the immediate post-action observation, and the `settled` event links it (`fromObservationId`) to the one used next. The limits are recorded as `settle` in `inputs.json`; they are not a CLI option.

Existing session observe/act/close do not require a healthy/current source graph or parser; this allows inspection and cleanup after editing the app. New session and autonomous drive preflight require the initialized supported source profile and validated current graph. Runtime UI presence does not attest that the installed app was built from that source revision.

Session cleanup requires the same resolved runner path and executable hash recorded at open. If PATH selects a different runner (for example under `npx`), close fails with exit 1 and prints a literal recovery command selecting the recorded runner and project. That command uses the current Node and Traverse package paths, so it does not depend on a global `traverse` command. Observe/act mismatches show the same explicitly session-ending cleanup option, not a retry of the original operation. The command does not shut down a device, even if the rejected close included `--shutdown`; add that option only if shutdown is still intended. Run it only after inspecting the mismatch; the recorded hash is still checked. Changed bytes must be restored before cleanup. No saved executable is automatically selected or run, and the session remains open until cleanup succeeds.

Graph validation retains its five-second deadline. A deadline expiry reports `VALIDATION_TIMEOUT` in graph-check JSON and a timeout in human output and new-session/drive preflight, rather than claiming that the graph is stale. Readiness is still false and the exit code remains 1; no runner starts and the saved graph is unchanged. Retry `traverse graph check` after the transient condition clears. Genuine source staleness and invalid inventory retain their existing refresh guidance. Initialization's validator deadline remains a `DEADLINE` failure.

## Bounded goal execution

An explicit task file supplies an observable stop condition:

```json
{
  "goal": "Change the profile name and save it",
  "inputs": {"Name": "Updated name"},
  "expect": {
    "visible": [{"label": "Saved"}],
    "fields": [{"label": "Name", "value": "Updated name"}]
  }
}
```

Task `actionTypes` optionally selects a nonempty unique list of `press`, `fill`, and `longpress`; the default is `["press", "fill"]`. For a hold journey, use `"actionTypes": ["longpress"]` (or include press/fill for a mixed journey). Autonomous holds use 800 ms; manual action files can choose a bounded duration. The model receives explicit hold choices rather than inferring gestures from prose.

Selectors match exact label/role/identifier/value. All expectations must hold; fields must resolve uniquely. `absent` is also available. Expectations describe only the visible UI supplied by the snapshot; verifying durable database state requires a separately specified observable workflow. Inputs map exact field identifiers or labels to text; ambiguous/unmatched fields are not filled.

```sh
traverse drive --task /absolute/task.json --session profile-1 \
  --platform web --app http://127.0.0.1:8081 --record --json
```

Local-first requires an already verified `traverse setup` cache (`--cache-dir` overrides). It uses an owned pinned Ollama process bound to loopback, with an unauthenticated local API, and stops that owned process group. There is no implicit model download or attachment to a shared daemon. Each decision includes one shared graph projection, current UI and the last eight actions. Each recorded action keeps its receipt fields and adds the offered choice's `description` (for example `Press "Create account".`) and, when a task screen map uniquely matched the observation it was chosen on, that `matchedRoute`: a task-declared association like the current screen's, not a runtime-verified route. Control IDs are scoped to their own observation, so without these a later decision cannot tell which screens a multi-step goal has already visited. Descriptions repeat control labels and fill values (including a field's previous non-secure value) from earlier screens for up to eight actions; they count toward the local 1,500-token estimate, so long labels or values can escalate with `CONTEXT_LIMIT` sooner. Source provenance stays in the full graph saved in `inputs.json`; decision receipts bind the projection to its SHA-256. The policy first removes provenance without dropping semantic facts. Without a screen map, if still oversized, it retrieves all exact control-label or explicit goal-route/title matches, their owner facts, referenced nodes, guards, registrations, unresolved facts and automatic redirects. Retrieved context records omitted counts and never claims an observed current route. No reliable seed, or relevant facts that still exceed the budget, causes escalation. It does not silently remove controls, shorten the goal, or infer that omitted routes are irrelevant. The local policy uses the researched 0.819 margin, confidence floor 0, 1500 estimated token ceiling and 23-option limit. One control also gets an abstention option. Too many controls/context, model outage or uncertain choice escalates without silently truncating the choices.

### Moving screen windows

An optional task `screenMap` anchors each decision to freshly observed UI. Keys are exact **graph node IDs**, including route groups; they are not inferred URLs or a declaration that navigation succeeded. Values are conjunctions of exact visible selectors:

```json
{
  "goal": "Dismiss the notice, then open the profile",
  "screenMap": {
    "/": [{"identifier": "welcome-screen"}],
    "/profile": [{"role": "heading", "label": "Profile"}]
  },
  "expect": {"visible": [{"role": "heading", "label": "Profile"}]}
}
```

Replace these example routes and markers with those from your graph and current snapshots. Prefer stable accessibility identifiers (`testID` when exposed as an identifier); distinct headings can also work. No app instrumentation is installed automatically. A map is a task author's declared association, **not runtime router attestation**. Receipts record `visible-selector-match`, the observation and matching node IDs, map/graph hashes, and `runtimeRouteVerified: false`.

A map supports 1–256 routes with 1–8 selectors each. Every selector needs a nonempty label or identifier; role/value may narrow it. Fields match exactly and are bounded to 1000 characters. All route IDs must exist uniquely in the graph before a session opens. Every selector for a route must match a visible node, and only one route may be plausible. Duplicate markers remain ambiguous even when another route has unique markers. Hidden ancestors count as hidden; a dialog can sit above a still-visible underlying screen marker.

For a unique match, the window includes that route's outgoing edges (and those of any graph node the goal names explicitly by ID, URL or title), immediate destination nodes, their guards/registrations, unresolved alternatives and automatic redirect closure. Source sites are included only at the precise locations of retained edges/unresolved facts. Global visible banners and dialogs remain in UI context even when their buttons have no navigation edge. Window metadata records omitted counts; it does not assert that omitted routes cannot matter to the wider goal.

The full goal, all offered choices, visible UI facts, modal scope and up to eight recent actions reserve space first; the graph uses the remaining estimated 1500-token budget. `--local-token-limit N` (local-first only, per run, default 1500, at most 4000) replaces that budget for tev1 in one run. 1500 is the research setting; any other value is an experiment whose decisions have not been validated, and the 0.819 margin, calibrated at 1500, still applies. The pinned model's parameters set an 8192-token context; the 4000 maximum keeps the estimator's observed undercount (about 1.3x, on one sample) well inside it. The limit changes only what tev1 sees: the frontier brief is always built at 1500. The limit used is recorded as `localTokenLimit` in `inputs.json` and the result of any run that reached the driving loop, and in each decision's local budget (`localEvidence.context.budget` when tev1 was asked, otherwise the escalation's `localContext.budget`). Model UI rows omit refs, geometry, the always-true visibility flag, and null parent/identifier/value fields; absent parent means a root and absent identifier/value means unavailable. Labels, non-null values, hierarchy, enabled state and false/unknown hittability remain. Android rows also omit `bundleId`, which ownership checks already require to be the requested app. Rows that are neither offered controls nor overlays and carry no label, identifier, value or disabled state are omitted, as are text rows repeating the label of the offered control containing them; `parent` then names the nearest kept ancestor. Expectations, screen matching, stale-target checks and fingerprints still use the full observation. Full observations and the complete graph stay in local evidence.

The window is rebuilt after every observation; a previous match is never reused. Missing or competing evidence produces `SCREEN_UNKNOWN` or `SCREEN_AMBIGUOUS` and bypasses local inference even for a small graph. An essential window that still cannot fit produces `CONTEXT_LIMIT`. `--frontier-context` (per run; there is no saved default) chooses what frontier requests and saved handoffs receive:

- `window` (default): a uniquely matched screen sends the window itself, with `context.scope: "screen-window"`, omitted counts and the screen receipt (`runtimeRouteVerified: false`); there is no `context.window`. An unknown or ambiguous screen still sends the complete graph.
- `complete`: a screen window is expanded back to the complete semantic graph, retaining the identity uncertainty and the original window receipt under `context.window` (including its budget and omissions).

The chosen value is recorded as `frontierContext` in the run's `inputs.json` and result; `inputs.json` always keeps the complete graph. The 1500-token budget gates only local inference; a frontier brief may exceed it and records its own estimate. Receipts also record `ui.rows` and `ui.omittedRows` for the model UI projection and, when the goal names other graph nodes, the window's `namedOwners`. Expectations still determine completion independently; an action acknowledgement does not establish a new screen. Without `screenMap`, conservative label/goal retrieval continues as before.

Without a configured frontier provider or command, escalation returns exit2 and a saved self-contained brief. By default the brief carries only a matched screen's window, with omitted counts; see `--frontier-context` above. The run closes its session; this is a decision report, not a resumable paused execution. Use a newly observed session for subsequent manual actions, or run `traverse init` before running. No task is declared complete without the explicit expected UI state.

Run [guided project setup](project-setup.md) to select Codex/Claude, model/effort and defaults. The control is `--policy frontier`, using the saved provider (or an explicit `--frontier-config /absolute/frontier.json`); it makes no local model calls. Saved defaults apply unless overridden by run flags, without rewriting settings. Without project settings, default limits are20 dispatched actions and120000ms for the driving phase. `--max-steps` accepts1..100 and `--timeout-ms`1..1800000. Cancellation interrupts owned commands; cleanup has its own bounded command allowance.

## Frontier command boundary

The built-in boundary accepts an explicitly selected executable, not a shell string or a command silently read from repo configuration:

```json
{"schema":"wayfinder-frontier-command/1","command":"/absolute/executable","args":["/absolute/choice-wrapper.mjs"]}
```

The wrapper receives one JSON `wayfinder-frontier-choice-request/1` on stdin: goal, inputs, observation ID, shared state, offered `{id,description}` options, optional local escalation and a constrained response schema. It must choose an offered ID or `none`. It outputs one JSON object:

```json
{"pick":"c0","usage":{"inputTokens":123,"outputTokens":4},"costUsd":0.001}
```

Usage and cost are optional and retained as unknown when absent. Only `pick` is required for a decision; token/cost claims are provider-reported, not independently billed amounts. Local decision events retain the exact question and answer/error. A caller embedding the internal loop may instead supply its existing frontier callback. Built-in subscription Codex/Claude clients are also available through project setup; see its guide for exact model/effort, usage and validation limits. No public adapter registry is installed. Historical experiment harnesses are not required by the packaged clients.

## Results and evidence

`--json` emits one result on stdout. Human diagnostics/results go to stderr. The run directory contains graph identity, task/policy inputs, ordered events, model/frontier/device receipts, snapshots/actions, outcome and optional recording. It may contain real UI text and entered values; it stays under ignored local state.

`status: verified` requires all live UI expectations and successful cleanup. Timeouts/failures remain failed attempts. Acknowledged but unobserved actions remain uncertain. Model-server teardown or recording/close failure cannot leave a successful final report. Recording success requires a nonempty saved artifact; `playbackVerified: false` distinguishes saved bytes from verified playable video. Offline tests use fixture media, not real recordings.

`elapsedMs` is the driving phase including app/session cleanup; `timings` also records preflight and total wall time including model startup/teardown. Accounting records local/frontier call counts, reported tokens and cost. Missing usage/cost is null with incomplete accounting. `costUsd` retains the existing callback-reported cost contract; built-in subscription clients leave it null and do not infer subscription charges. Local compute cost is not priced. Standard exit codes:0 verified/success,1 failed/timeout,2 frontier handoff,130 cancellation (SIGTERM launcher exits143).

Doctor checks configuration readiness. Native UI validation status belongs in the run evidence and this coverage record; it is not an installation failure or a doctor gate. Installing a new archive is an explicit package update; it does not silently replace an existing global installation.

## Validation coverage

Managed official model acquisition and actual constrained-choice inference have been exercised on macOS arm64. Runner transport, stale targets, modal/field guards, bounded loop behavior and cleanup are verified with isolated fixtures. The actual packaged local-first model smoke returned LOW_MARGIN and took no UI actions; it was not a successful task. Live browser/native integration, durable business effects and recording playback still require their own observed runs. These limits do not make a correctly configured installation unhealthy.

## Security guidelines

Use a disposable development session with synthetic inputs. Read the
[security guidelines](security.md) for local model peer access, browser
navigation/frame limits, provider data sharing and private evidence handling.

### Provider-reported accounting

Claude's result-message counters are also retained separately in drive accounting: `frontierReportedInputTokens` sums `input_tokens`, `cache_creation_input_tokens` and `cache_read_input_tokens` exactly once; `frontierReportedOutputTokens` retains `output_tokens`. `frontierReportedCacheCreationInputTokens` and `frontierReportedCacheReadInputTokens` expose the cache subtotals already included in that input total. `frontierReportedApiCostUsd` sums the reported `total_cost_usd` API-equivalent cost, **not subscription charges**. These fields describe provider result reports, not independently verified usage, decision-model attribution or an all-model total. The result token counters can cover only the primary model while the reported API cost includes auxiliary models: these are different reporting scopes, not a common token/cost denominator. Per-model breakdowns are never added to overlapping result counters.

No frontier calls means zero. Once a call is attempted, each absent or invalid metric is null; any incomplete call makes that aggregate metric null, even if other calls supplied it. An input total requires all three input components, including explicit cache zeros. Failed requests remain unknown. Clients or callbacks without these reports leave the new fields null after a call. The existing `complete` flag describes the original attributed usage/cost fields; a populated provider report does not make unknown attribution complete.

`frontierReportedModels` separately summarizes Claude's `modelUsage` reports by the exact reported model ID. Each row contains `inputTokens` (uncached + cache creation + cache read, once each), `outputTokens`, the included `cacheCreationInputTokens` and `cacheReadInputTokens` subtotals, `apiCostUsd` (reported `costUSD`, never subscription charges), and `reportedCalls` (calls whose report included that model key). Rows cover only those reported calls; compare `reportedCalls` with `frontierCalls`. An absent model entry is not proof of zero use on other calls. Model IDs are report labels, not independently verified model identities. Raw per-request maps remain available for reconstruction; capacities and cache TTL subcategories are not summed.

`frontierModelReportedInputTokens` and `frontierModelReportedOutputTokens` separately total only the model reports. They do not include the overlapping result-level counters and do not attest that the provider reported every model. Missing, empty or malformed model maps and failed calls make these combined totals null across aggregation; a missing or invalid component makes that metric unknown. Known per-model rows from other calls remain visible with their limited call counts; unknown components stay null when later reports are added. No frontier calls means zero combined usage and no model rows. These extra reports do not change existing `complete`, decision-model attribution, or subscription-cost uncertainty.
