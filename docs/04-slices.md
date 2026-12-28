# End-to-end slices and acceptance

Each slice delivers behavior through a normal command or interface. Start with the first slice and keep the demo working after each subsequent change.

## 1. Evidence map without a model

The catalog demonstrates `AGENTS.md` and one `SKILL.md`. Four scenario records for one variant give the test-before-production-edit requirement one instance of each assessment state. A scenario can confirm skill activation and a missed requirement inside the skill. Include a section without a detector and a rule with no applicable runs. The summary and HTML distinguish these cases.

**Acceptance.** From a clean state, `demo --out out/demo` creates SQLite and a navigable HTML report. Selecting a line reveals its source, counts, and evidence of the miss. Reimporting a record leaves statistics unchanged. `init` drafts a catalog from selected files with line ranges and sections without detectors.

## 2. Compare revisions on a scenario suite

Use one built-in suite with two versions of a rule or skill and a meaningful behavior difference. Replay and live Codex run through the same CLI. In CI or without a provider, use a controlled child process that checks arguments and the working directory and emits realistic JSONL. Record actual model calls as a separate check when feasible.

**Acceptance.** Comparisons pair the same cases across distinct variants. A corrupt trace or failed process exit remains separate from a rule violation. Unmeasured token usage appears as unknown. Each fixture copy is isolated from edits made in another variant. The suite checks resulting artifacts independently of rule adherence.

## 3. Live Codex collection and skill activation

Generate the hook configuration and send representative `PostToolUse` and `Stop` inputs through the same CLI Codex will invoke. Run the local OTLP receiver and send explicit and implicit activations, a duplicate, and an unrelated log. Verify concurrent reading and writing and regenerate HTML after new events. Show a short example for connecting a selected project to hooks and local OTLP.

**Acceptance.** Hooks write to the selected local database and return a neutral acknowledgement in observation mode. Live events appear in project mode. An OTLP retry preserves the run count, and late evidence can resolve an unknown outcome. Partial evidence stays visible as unknown. Tool output and user prompts are absent from SQLite and HTML. Record synthetic protocol checks and live client checks separately.

## 4. MCP and distribution

Run MCP against a generated local database. A client lists tools, queries the map and its evidence, and compares two variants. Test the packaged launcher and demo after installing or extracting into a temporary directory. Give a client configuration example.

**Acceptance.** MCP, HTML, and CLI agree. Stdout carries only protocol messages. The package includes a launcher, demo, and report assets. The portable archive creates a map on a compatible machine using its bundled runtime.

## Completion

- Provide working commands for setup, tests, live connection, and refreshing the report. Exercise every required scenario through its normal entry point.
- Run the full suite. Record RED, GREEN, and broader checks under the repository's TDD and review rules.
- Open the final HTML in a browser. Verify document selection, filters, opening and closing evidence, Back/Forward, keyboard selection and focus restoration, and a narrow viewport. When browser validation is blocked, verify what is accessible and record the missing visual checks.
- Generate `out/demo/report.html` and `out/demo/events.sqlite` with the standard command after the final edits. Keep both in the workspace and link to the report in the final response.
