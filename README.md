# Agent Rules Heatmap

Agent Rules Heatmap maps reported actions and observed tool events to sections of `AGENTS.md` and `SKILL.md`. It keeps Markdown snapshots and evidence in a local SQLite database. View a live project map, export a standalone HTML report, or compare rule revisions with the built-in replay demo.

![Demo report showing a selected rule and its run evidence](docs/assets/report-demo.png)

## Install

Use an archive that matches your operating system and CPU. Windows uses ZIP. macOS and Linux use `.tar.gz`. Each platform has x64 and arm64 builds. The archives include Node.js 24.24.0 and run without a separate Node.js installation.

Use the archive supplied with the build, or download it from [Releases](https://github.com/LissDev/agent-rules-heatmap/releases) when available.

Windows PowerShell

```powershell
Expand-Archive .\agent-rules-heatmap-1.0.0-windows-x64.zip -DestinationPath "$HOME\agent-rules-heatmap"
```

macOS or Linux

```sh
mkdir -p "$HOME/agent-rules-heatmap" && tar -xzf ./agent-rules-heatmap-1.0.0-linux-x64.tar.gz -C "$HOME/agent-rules-heatmap"
```

Substitute your downloaded filename. Move the entire extracted directory if needed. Run the launcher by full path, or add its directory to `PATH` and use the commands below.

```powershell
& "$HOME\agent-rules-heatmap\agent-rules-heatmap.ps1" --version
```

```sh
"$HOME/agent-rules-heatmap/agent-rules-heatmap" --version
```

Windows also includes `agent-rules-heatmap.cmd` for Command Prompt. Use the `.ps1` launcher in PowerShell to preserve quotes in action descriptions.

If PowerShell script execution is restricted, call the bundled runtime directly.

```powershell
& "$HOME\agent-rules-heatmap\runtime\node.exe" "$HOME\agent-rules-heatmap\src\cli.mjs" --version
```

## Connect a project

Run the commands from the project directory or pass `--project <dir>`.

### Manual mode

Start a report when you need one. Run `usage start` in the terminal or invoke the project skill with `$heatmap-report` in Codex or `/skill:heatmap-report` in Pi.

```sh
agent-rules-heatmap connect --mode manual
```

### Automatic mode

Codex and Pi can start reports automatically. Select one with `--client codex` or `--client pi`, or repeat `--client` to connect both. Review and approve the project integration in the client before starting a session.

```sh
agent-rules-heatmap connect --mode auto --client codex
```

**Token usage.** In two Codex experiments with three pairs each (`gpt-6.2-sol`, low effort), automatic reporting increased total tokens by 63.5% on a documentation task and 107.7% on the Decompose Android Bench case. Total tokens include cached input. On Decompose, uncached input rose 36.4% and output rose 22.0%.

Reserve `auto` for focused audits and run `agent-rules-heatmap disconnect` when the audit ends. Use `manual` for occasional reports.

> *NOTE: After upgrading, run `connect` again for each automatically connected project. This replaces Agent Rules Heatmap's hooks and preserves other project hooks. Start a new client session to load the updated integration.*

### Additional files

Both modes include the project's `AGENTS.md` and `.agents/skills/**/SKILL.md` by default. Use `--file` to add a Markdown file, including a file outside the project. Repeat it for each additional file.

```sh
agent-rules-heatmap connect --mode manual --file ../shared/AGENTS.md --file ../shared/review/SKILL.md
```

## Record actions from the CLI

Copy the `reportToken` returned by `usage start`. For each reference, combine the section `path` and `id` from `usage sections` as `path#id`.

```sh
agent-rules-heatmap usage start
agent-rules-heatmap usage sections --token TOKEN
agent-rules-heatmap usage add --token TOKEN --action "Ran the focused test" --artifact "test/project.test.mjs" --ref 'AGENTS.md#SECTION_ID'
agent-rules-heatmap usage close --token TOKEN
```

Repeat `usage add` for each action and `--ref` for multiple sections. Close the report even if it has no entries.

## View and export

```sh
agent-rules-heatmap view
agent-rules-heatmap report --out report.html
```

`view` serves the map on loopback and refreshes it as events arrive. Use `view --no-open` to print the local URL. Run `report` again after new events to update an export. The report opens in English and offers Russian through its Language control.

`agent-rules-heatmap demo --out out/demo` replays bundled sample runs with synthetic rules and skills. Open `out/demo/report.html` to explore the map and its evidence.

An MCP client can launch the CLI over stdio with the arguments `mcp --db /absolute/path/to/project/.agent-rules-heatmap/events.sqlite`. This read-only mode provides `map_summary`, `rule_evidence`, and `compare_runs`. Point the client at the installed CLI command. On Windows, use `runtime/node.exe` as the executable and pass the full path to `src/cli.mjs` as the first argument.

When finished collecting, run `agent-rules-heatmap disconnect` to remove owned registrations and retain the recorded history. Reconnect any projects after moving an installation so their registrations use the new path.
