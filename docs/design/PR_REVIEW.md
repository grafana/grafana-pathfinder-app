# PR review pattern catalog

This is the canonical catalog of code patterns that a PR review checks: React reliability, security, and quality (R1-R21, F1-F6, QC1-QC8) and Go backend checks (G1-G7). The `/review` process lives in `.cursor/skills/review/SKILL.md`, which loads these sections by changed file type, and its result schema lives in `.cursor/skills/review/references/result-format.md`; routing lives in `docs/design/CONCERNS.md`; concern details are loaded with `concern-context.mjs`.

## React reliability, security, and quality checks

Apply security rules F1–F6 to frontend changes. For a React hit, use `.cursor/rules/react-antipatterns.mdc` to load the matching themed rule. A severity describes the pattern; the review's round rules decide whether a hit is a blocker, a suggestion, or separate work.

| What to look for                                             | ID  | Sev      |
| ------------------------------------------------------------ | --- | -------- |
| Effect resource without cleanup                              | R1  | Critical |
| Stale state read in a callback                               | R2  | High     |
| Object or array literal in effect dependencies               | R3  | Critical |
| Async effect without cancellation or mounted guard           | R4  | High     |
| Direct state mutation                                        | R5  | Critical |
| Risky tree without an error boundary                         | R6  | High     |
| Search or filter effect without cancellation                 | R7  | High     |
| Conditional hook call                                        | R8  | Critical |
| Index key in a dynamic list                                  | R9  | Medium   |
| Promise chain without error handling                         | R10 | High     |
| Frequently changing context value                            | R11 | Medium   |
| Inline value passed to a memoized child                      | R12 | Medium   |
| Effect without a dependency array                            | R13 | Critical |
| State and effect used for a derived value                    | R14 | Medium   |
| DOM listener without cleanup                                 | R15 | High     |
| Heavy synchronous render work                                | R16 | High     |
| Nested mount-time fetch waterfall                            | R17 | High     |
| Storage access in a render path or loop                      | R18 | Medium   |
| Spinner as initial primary content                           | R19 | Medium   |
| Image without dimensions or async content without a skeleton | R20 | Medium   |
| External script without `defer` or `async`                   | R21 | Medium   |
| Untrusted dynamic SVG without sanitization                   | F1  | Critical |
| Raw HTML where React escaping is sufficient                  | F2  | High     |
| URL string concatenation instead of `URL` APIs               | F3  | High     |
| Raw HTML without Grafana sanitization                        | F4  | Critical |
| Raw DOM or script sink                                       | F5  | Critical |
| Unvalidated URL in `href` or `src`                           | F6  | High     |
| New component over 400 lines or five responsibilities        | QC1 | Medium   |
| State bag with more than ten unrelated properties            | QC2 | Medium   |
| Duplicated logic across files                                | QC3 | Medium   |
| Existing utility ignored for a reimplementation              | QC4 | Medium   |
| `any` or missing contract types                              | QC5 | Medium   |
| Missing tests for changed semantics                          | QC6 | High     |
| Missing accessible name or keyboard interaction              | QC7 | Medium   |
| Decorative, stale, or restating comments on touched code     | QC8 | Medium   |

For QC8, use the keep-list in `AGENTS.md`. Load `.cursor/skills/comment-hygiene/SKILL.md` only for a borderline call or to cite a shape number. Flag changed lines and stale adjacent comments inside a changed function, not untouched cleanup.

## Go backend checks

For `pkg/**/*.go` changes, also check:

| What to look for               | ID  | Sev      |
| ------------------------------ | --- | -------- |
| Unchecked error                | G1  | High     |
| Resource leak                  | G2  | Critical |
| Goroutine without cancellation | G3  | High     |
| Unsynchronized shared state    | G4  | Critical |
| Unsafe input handling          | G5  | High     |
| Missing context propagation    | G6  | Medium   |
| Hardcoded secret or credential | G7  | Critical |

A change that adds or alters a route (`pkg/provider`, `kinds/manifest.cue`, or `src/lib/backend-routes.ts`) must also keep every invariant in `docs/design/BACKEND_PROXY_PATTERN.md#route-invariants`.

Verify `npm run lint:go`, `npm run test:go`, and `go build ./...`.
