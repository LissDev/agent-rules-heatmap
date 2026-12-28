# Technical guide

## Source checkout

The CLI uses Node.js 24+ with JavaScript ESM, `node:sqlite`, and `node:test`. The report is self-contained and opens from disk. CLI, HTML, and MCP share the same analysis of normalized events. SQLite uses versioned tables, uniqueness constraints, and short transactions. Catalogs and fixtures use JSON and Markdown.

From the repository root, run the tests and the offline demo.

```sh
node --test
node src/cli.mjs demo --out out/demo
node src/cli.mjs report --db out/demo/events.sqlite --out out/demo/report.html
```

Open `out/demo/report.html`. Run the last command again after new events and reload the page to update the export.

## Portable archives

Use Python 3.12 and an extracted official Node.js 24.24.0 runtime for the target system. Compare the downloaded Node archive's SHA-256 with the corresponding entry in the [Node.js release checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) before extraction. On Windows the extracted directory must contain `node.exe` and `LICENSE`. On macOS and Linux it must contain `bin/node` and `LICENSE`. The official macOS runtime archive names use `darwin`.

```sh
python -B release/package.py --runtime-dir out/node-v24.24.0-win-x64 --platform windows --arch x64 --out out/release
```

Build with `--platform windows`, `macos`, or `linux` and `--arch x64` or `arm64`. The application version comes from `package.json`. The output is `agent-rules-heatmap-<version>-<platform>-<arch>.zip` on Windows and `agent-rules-heatmap-<version>-<platform>-<arch>.tar.gz` on macOS and Linux. Each bundle contains the launcher, runtime and license, CLI, report files, and demo. Extract into a directory and invoke the launcher from any working directory.

[Verify](../.github/workflows/verify.yml) runs the Node.js tests and archive tests on Windows, Ubuntu, and macOS with Node.js 24.24.0 and Python 3.12. It runs on pushes, pull requests, and manual dispatch. The archive tests use runtime fixtures to check payloads, target names, executable permissions, and relocatable Unix launcher behavior. A native smoke test uses the real bundled runtime after extraction. See the [verification record](05-verification.md) for completed platform checks.

```sh
node --test
python -B -m unittest discover -s release -p test_package_release.py -v
```

## Scenario evaluation

```sh
node src/cli.mjs eval --suite demo/suite.json --executor replay --out out/replay
node src/cli.mjs compare --db out/replay/events.sqlite --left A --right B
node src/cli.mjs eval --suite demo/suite.json --executor codex --out out/codex
```

A suite defines scenario IDs, fixture roots, tasks, instruction variants, applicability, and verifiable outcomes. Replay feeds recorded events through the same analysis. The Codex executor runs `codex exec --json` with `workspace-write` and the user's access settings. It creates a separate project copy for each run, so edits stay isolated and the harness discovers the fixture's own `AGENTS.md`. A launch error, missing authorization, or truncated stream gets a run status. The report lists the variant, revision, model, and available context metadata. Global instruction coverage is marked unknown when unavailable. Artifact checks read only the copied fixture.

Live runs consume model tokens. The A/B comparison matches like cases and displays usage deltas with the number of completed pairs where the metric is available.

Add `--runtime-trace` to a Codex evaluation to capture a temporary runtime trace. The same installed Codex reduces it via `codex debug trace-reduce`. Reduced format version 4 identifies confirmed patches, command outcomes, event intervals, and linked child sessions. JSONL supplies status and usage. When reduction is unavailable, the adapter falls back to JSONL for actions and marks coverage partial. Raw capture data may include prompts, commands, and tool output. The temporary capture is removed after processing.

## Project connections

Use the [README commands](../README.md#connect-a-project) to connect manual or automatic reporting. Manual mode installs the shared skill. Select a client with `--client` when first enabling automatic mode. A project already in automatic mode reuses its client selection on reconnect. Reconnect after changing the source set, upgrading the tool, or relocating the bundle. This updates owned registrations and keeps other project hooks. Existing reports retain their original revision bindings.

### Codex tool events and OTLP

For tool-event detectors, draft a catalog and configure its production paths, test command patterns, applicability, and section detectors. The [demo catalog](../demo/catalog-a.json) gives an example. Detector and production path patterns are regular expressions. Production paths use `/` as the separator and are relative to the project root.

```powershell
$project = (Resolve-Path .\example-project).Path
$catalog = Join-Path $project 'rules-catalog.json'
$db = Join-Path $project 'rules-events.sqlite'
node src/cli.mjs init --project $project --out $catalog
node src/cli.mjs report --db $db --catalog $catalog --out out/project/report.html
node src/cli.mjs hook-config --project $project --catalog $catalog --db $db
node src/cli.mjs otlp --db $db --port 4318
```

Review the hook proposal and merge its entries into the project's `.codex/hooks.json`. Approve hook trust in Codex. The hook intake records metadata for relevant tool and turn events with session, turn, and tool call IDs where available. Sequence-sensitive detectors keep an unknown assessment when the source cannot establish order. The hook returns a neutral acknowledgement in observation mode and reports write errors locally.

To collect skill activations, configure the Codex OTLP exporter for the local receiver.

```toml
[otel]
log_user_prompt = false
log_agent_responses = false
exporter = { otlp-http = { endpoint = "http://127.0.0.1:4318/v1/logs", protocol = "json" } }
```

The loopback receiver accepts HTTP/JSON at `/v1/logs`. It stores `codex.skill_invocation` observations with minimal metadata for matching session, turn, and skill. Explicit and implicit activations are tracked and retries are deduplicated. Unmatched events can stay pending. Without an activation signal, the result stays unknown.

After collecting events, regenerate the export with `node src/cli.mjs report --db $db --out out/project/report.html`. To revise a custom catalog, draft it to a new path and transfer the stable section IDs and detectors. Update the hook proposal and trust when its command changes.

### Optional local Codex plugin

The standalone plugin builder uses an explicit project, configured catalog, and database.

```powershell
node src/codex-plugin.mjs --out out/codex-self-report --project $project --catalog $catalog --db $db
$marketplace = (Resolve-Path out/codex-self-report).Path
codex plugin marketplace add $marketplace
codex plugin add agent-rules-heatmap@heatmap-local
```

These installation commands affect the active Codex profile. Open a new session in the selected project and review hook trust. The plugin and its `rule-report` skill use token-scoped MCP. `UserPromptSubmit` and `SubagentStart` supply reporting instructions and a token tied to the turn, author, and selected catalog. `Stop` and `SubagentStop` each allow one request to close an open report. An interrupted or unclosed report keeps its saved entries and is marked incomplete.

## MCP

The standalone stdio server reads the specified SQLite file. The client can request a summary, evidence for a section, or comparison of two variants. Results are filtered and paginated. For sections with multiple bindings, use the `documentKey` from the summary. Use `selfReportsPage` to page through saved self-reports in `rule_evidence`. Stdout is reserved for the protocol and diagnostics go to stderr.

A Windows portable installation can use the bundled Node executable directly. Replace the example paths with the installed paths and selected database.

```toml
[mcp_servers.agent_rules_heatmap]
command = "C:/Tools/agent-rules-heatmap/runtime/node.exe"
args = ["C:/Tools/agent-rules-heatmap/src/cli.mjs", "mcp", "--db", "C:/Projects/example/.agent-rules-heatmap/events.sqlite"]
```

The optional `mcp --self-report` mode accepts `record_rule_usage`. The plugin adds `--reporting-only` to expose token-scoped `record_rule_usage` and `map_summary`. `finalize: false` appends actions to a draft and deduplicates entries with identical actions, artifacts, and references. `finalize: true` records remaining actions and closes the report. An empty `entries` array closes a report without adding any claims. The original form without `finalize` also closes it.

## References

- [Node.js SQLite API](https://nodejs.org/api/sqlite.html)
- [Evaluating skills with Codex](https://developers.openai.com/blog/eval-skills)
- [Codex hooks](https://learn.chatgpt.com/docs/hooks)
- [Building Codex plugins](https://developers.openai.com/plugins/build/plugins)
- [Codex skill activation events](https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/otel/README.md#skill-invocation-logs)
- [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
