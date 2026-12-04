# Grafana Pathfinder agent guide

Pathfinder is the Grafana app behind **Interactive learning**. Its sidebar recommends guides and lets learners use “Show me” and “Do it” inside Grafana. When a product decision depends on the audience, favor someone learning Grafana. See `.cursor/rules/projectbrief.mdc` for the product goals.

## Find context for the task

Start with the matching route below. For other subsystems, consult the [developer context index](docs/developer/CONTEXT_INDEX.md) and open the entry for your task. Cursor can load rules from their file globs. When using another client, open the matching rule yourself.

- **Backend routes and resources.** Before changing `pkg/`, a route in `kinds/manifest.cue`, `src/lib/backend-routes.ts`, or a `backendRoute(` call site, read `docs/design/BACKEND_PROXY_PATTERN.md`. Use its worked route to check caller identity, transport and cache ownership. Process-wide caches are reserved for anonymous public content.
- **Frontend changes.** For TypeScript or JavaScript, read `.cursor/rules/frontend-security.mdc`. For React state, effects or rendering, use `.cursor/rules/react-antipatterns.mdc` to find the relevant rule. For imports across subsystems or logic shared with the Node CLI, start at `.cursor/rules/systemPatterns.mdc`.
- **Guide behavior.** For requirements and objectives, use `.cursor/rules/interactiveRequirements.mdc`. For completion, reset or step identity, read `docs/developer/STEP_MODEL.md`. For changes to a persisted guide format, read `.cursor/rules/schema-coupling.mdc`.
- **Telemetry and integrations.** Read `docs/developer/TELEMETRY.md` before adding events or changing their payloads. Use `.cursor/rules/coda.mdc` for sandbox VM or terminal changes that cross into the Coda plugin.
- **Verification.** Choose unit, integration or browser coverage with `.cursor/rules/testingStrategy.mdc`. Use `npm run test:ci` for focused tests and `npm run check -- --list` to inspect the local pre-merge gate. See `docs/developer/COMMANDS.md` for commands and `docs/developer/KNOWN_GOTCHAS.md` when diagnosing a red check.
- **Writing and filing.** Use `docs/developer/WRITING_AND_FILING_CONVENTIONS.md` for UI copy, issue reports and experiments. Keep comments that explain a hidden invariant, workaround or correctness risk. The `comment-hygiene` skill covers comment cleanup in code you touch.

## Skills and review

For a named workflow, read its `.cursor/skills/<name>/SKILL.md` before running it. Claude’s skill entries point to those same files. For a PR description use `/pr-summary`. For a PR review use `/review` and its concern router in `docs/design/CONCERNS.md`. If the author is outside the internal handles in `.github/community-pr-gate.json`, run `/community-pr` first.
