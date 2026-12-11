# Traverse

Give UI agents a navigation map and a small local model for routine decisions. Traverse extracts reviewed source graphs, uses **tev1** for local choices, and escalates uncertain decisions to **Codex or Claude**. Its built-in UI runner uses **agent-device**.

**Experimental:** Expo Router, bounded Next App Router and bounded React Router declarative extraction are supported. Packaged live browser/native driving still needs end-to-end validation.

![Conceptual Traverse flow: reviewed source graph and fresh UI feed tev1; uncertain choices escalate to Codex or Claude, actions use agent-device and the UI is observed again.](docs/assets/traverse-overview.png)

## Install

Requires Node **22.11+**. The npm registry package is not published yet. Download a reviewed TGZ and its checksum from the selected website preview or GitHub release when available, or build from this repository:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm pack
npm install --global ./mistermunchkin-traverse-0.12.0.tgz
```

For a project dev dependency, verify the downloaded checksum, then run:

```sh
shasum -a 256 --check SHA256SUMS &&
npm install --save-dev ./mistermunchkin-traverse-0.12.0.tgz &&
npx --no-install traverse --version
```

Use `npx --no-install traverse` in place of `traverse` below for a local dev dependency.
See [experimental release notes](docs/releases/0.12.0.md) and the
[release/download workflow](docs/releasing.md).

Optionally install the local model once per machine:

```sh
traverse setup
```

Managed model setup currently supports macOS arm64 and downloads several GB. Graph extraction needs no model.

## Set up a project

Inside a supported Expo project:

```sh
traverse init
traverse doctor
traverse graph watch
```

The interactive wizard selects provider, model, effort and run limits. It can also install a shared agent skill. Settings and the graph live in `.wayfinder/`; watch refreshes the graph as source changes.

The graph describes declared navigation. It does not prove which controls are visible or whether an action changed app data.

For a ready-made project, try the [Expo example](examples/expo/README.md).

## Results

A browser-fixture study compared the **same Sol 6.1 model at medium effort**, alone and with tev1. Twelve tasks ran twice per arm: **48 attempts**, including failures.

![Browser fixture results: Sol alone versus Sol with tev1. Matched driving: 567.64 versus 318.43 seconds; frontier input tokens: 1,206,982 versus 143,528; frontier requests: 84 versus 10. Completed attempts: 23/24 versus 24/24.](docs/assets/browser-results.png)

Assistance used **43.9% less matched driving time** and **88.1% fewer frontier input tokens**. Driving time excludes startup/preparation. The control's startup timeout stays counted; it does not establish a reliability advantage. Dollar charges and local compute costs were not measured, and large frontier context contributed to token savings.

Earlier experiments also found failures: assistance sometimes lost to the control, high confidence did not guarantee safe choices, and extra graph structure did not consistently help. These are small fixture studies, not production or native-app guarantees.

[Methods, negative results and limitations](docs/research.md) · [Aggregate results](docs/research/results.json)

## Guides

- [Installation, graph format and compatibility](docs/adoption.md)
- [Project settings and agent integration](docs/project-setup.md)
- [Routing adapters](docs/adapters.md)
- [UI driving and recordings](docs/driving.md)

For development, follow [CONTRIBUTING.md](CONTRIBUTING.md) and run `npm run check`. The [maintainer handbook](docs/maintaining.md) covers architecture, updates and releases from this repository alone. See `traverse --help` for commands.

## License

[MIT](LICENSE), copyright 2026 Traverse contributors. [Third-party components](docs/third-party.md) retain their own terms.

## Security guidelines

Use Traverse with trusted local projects on a trusted personal computer, and
start UI trials with synthetic accounts and test data. Local Ollama access is
unauthenticated, and browser driving does not enforce a website/frame boundary.
Read the [security guidelines](docs/security.md) for these limits, provider data
sharing and handling private session evidence.
