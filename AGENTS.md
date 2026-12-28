# Working on this project

- The [concept](docs/01-concept.md) and [specification](docs/02-specification.md) define the first implementation. Complete every mandatory slice in the [acceptance plan](docs/04-slices.md) in one task. The [technical plan](docs/03-integration.md) specifies the stack and commands.
- Follow the active global TDD and review rules. Start each slice with an observable RED. Use the scenarios and state ownership in the specification for the report. Resolve engineering details during implementation.
- Make routine decisions independently. If network access, a live agent harness, or a browser check fails, complete the available local scenarios and identify the specific path that remains unverified.
- The tool operates on the selected project and explicitly supplied traces. Installing extensions, changing user configuration, publishing, and sending telemetry outside the machine require a separate request. Use temporary directories and loopback for smoke tests.
- Before the final response, generate the demo report with the standard command and verify it. Give the report path, the command for updating it after new events, and the verification results.
