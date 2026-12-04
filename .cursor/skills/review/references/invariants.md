# Review invariants

These are the properties that `/review`, its helper (`scripts/review.mjs`), and its harness are meant to keep. Each invariant states its status: **Enforced** names the deterministic node test that `npm run test:review` runs to pin it, and **Planned** means no test enforces it yet. A3 is measured by model runs, not by a test.

Where a planned invariant and the current skill text or helper differ, the skill text and helper govern until that invariant's test lands.

## Threat model

The reviewer is an agent with shell access that runs as the same OS user as the harness. The review defends against shortcuts, accidental bypasses (a pipe, a heredoc, a direct `gh` call), and direct edits to harness records. Each such bypass must either fail or be detected before publication. It does not defend against an agent that deliberately reimplements the hook and its integrity scheme. Any published proof of these invariants states this limit.

## Owner invariants

### O1 Convergence

**Status:** Planned.

Round 1 reviews the full change. In round 2 and later, a blocker must be one of the following:

- (a) located in this round's incremental patch;
- (b) located in a direct consumer of an export that this round changed, with a `causal_link` that cites the changed export line in the incremental patch, cites the consumer line that uses it, and states the failure mechanism;
- (c) an unresolved prior blocker, reopened with the same ID.

The helper makes sure that the export citation is in the incremental patch, that the consumer file imports the changed module, and that both lines are in recorded reads. Every other new defect in code that an earlier round reviewed becomes `separate_work`, with basis `pre_existing` or `late_round_convergence`. Hunters follow the same rule. A finding in a direct consumer must explain how this round's export change causes the failure.

**Test:** a consumer blocker without `causal_link`, with an export citation outside the incremental patch, or in a file that does not import the module, is rejected. A round-2 finding in unchanged code becomes `separate_work`.

### O2 Strong verdict

**Status:** Planned.

A run has exactly one of three outcomes:

1. `Approve`.
2. `Changes requested`, which needs at least one supported blocker that the PR owns: a defect, or a missing verification that the PR must supply, such as a test.
3. Harness failure: a missing receipt, an unavailable hook, a broken record chain, a SHA mismatch, or a tool error. A harness failure is never published, never becomes author homework, and is reported to the operator.

`COMMENT` is never published. The destinations stay `blocker`, `suggestion`, and `separate_work`, as defined in `result-format.md`.

**Test:** the post script publishes only APPROVE or REQUEST_CHANGES. It refuses when any harness record is missing or invalid. A harness failure cannot render as `Changes requested`.

### O3 Round state

**Status:** Planned.

The round comes from GitHub: the number of published reviews that carry the review marker and were written by an account in `internal_handles` (`.github/community-pr-gate.json`), plus one. Count published reviews, not runs. GitHub is authoritative; local `state.json` is a cache. The prior state for `--prior` comes from the newest trusted marker.

**Test**, with recorded GitHub fixtures:

1. A retry against the same head before publication gets the same round. After a published review for that head and round, a second post for the same round is refused.
2. Two runs prepared from the same prior marker: the first post succeeds. The second is refused, because `post` makes sure that the newest trusted marker still equals the one that `prepare` used.
3. A force-push that breaks ancestry, so the prior reviewed head is not an ancestor of the new head: the manifest records `ancestry_broken`, the incremental patch is the tree diff from the prior reviewed head to the new head, the round still increments, and O1 uses that tree diff.
4. A marker from an untrusted author is ignored.
5. A cache mismatch is reported, and GitHub wins.

## Evidence control

### E1 No self-attested proof

**Status:** Planned.

The reviewer writes no field that the gate trusts as proof of its own work. The helper derives `tests[].read`, `tests[].scope`, `assessment`, and the verdict. If `result.json` contains these fields, `finish` rejects it.

**Test.**

### E2 Harness records

**Status:** Planned.

`prepare` writes pinned head and base files and a run manifest. The manifest has a run ID, the base and head SHAs, and a hash of each pinned file. A committed PostToolUse hook on the Read tool appends a record for each successful Read of a pinned file: the run ID, the path, the file hash, and the line range that the tool actually returned. A failed or truncated Read records only what it returned. The records go to a harness-owned ledger outside the run directory, and each record is chained to the hash of the previous one. A PreToolUse hook denies Write and Edit on the ledger, on the pinned files, and on `report.md` after `finish`. It also denies Bash commands that name those paths. The helper's stdout `read` command writes no receipts.

**Test:** the bypass suite. A hook-scope test: Reads outside a run directory are not recorded.

### E3 Citation gate

**Status:** Planned.

Each evidence string in `coverage`, `checks`, `clearances`, and `findings` cites at least one `path:line`. Each cited line is inside a ledger range for that run, or inside a hunk of `changes.patch` for that file.

**Test.**

### E4 Named assertions

**Status:** Planned.

`tests[].assertions_checked` names test functions. `finish` makes sure that each name exists inside a ledger range of that file.

**Test.**

### E5 False keyword matches only

**Status:** Planned.

`irrelevant` on a generated risk obligation is allowed only as a false keyword match. It carries `matched_line` (a quote of the head line that matched) and a reason. The helper compares the quote with the pinned file. Every other case is `checked` with a verification record.

**Test.**

### E6 Evidence artifacts

**Status:** Planned.

Each `evidence/` artifact cites at least one line inside a ledger range.

**Test.**

### E7 Delta table

**Status:** Planned.

Every review has one behavior-delta table with six rows: ordering, states, flag parity, defaults, lifecycle, coupling. Each row has a base `path:line` and a head `path:line`, or `not_applicable` with a reason.

**Test.**

### E8 Downgrade gate

**Status:** Planned.

A `suggestion` that describes a lost capability, a lost fallback, a changed default, a blank or error state, or an error status needs `why_not_blocker`: one of `accepted_scope` (with a link to the decision), `pre_existing` (with a base citation), or `round3_convergence`. Otherwise `finish` rejects it.

**Test:** a replayed dev-fallback downgrade fixture, a suggestion that drops a fallback without `why_not_blocker`, is rejected.

### E9 Lifecycle obligation

**Status:** Planned.

`prepare` derives a lifecycle obligation from the diff, separately from the reviewer's delta table. It fires on changed code that acquires or releases a lease or lock, replaces a host or owner, registers or removes a listener or controller, unmounts, or handles navigation. The patterns are fixed in the helper and tested. The obligation closes only in one of three ways:

- (a) a citation of a changed test line, in the ledger, that replaces, remounts, or unmounts that host;
- (b) a blocker that asks for that test;
- (c) a false keyword match under the E5 rule.

A `not_applicable` lifecycle row in the delta table does not close it.

**Test:** the obligation fires on fixture diffs, survives a `not_applicable` row, and blocks Approve while it is open.

### E10 Test-read rule

**Status:** Planned.

The reviewer reads every changed test hunk, plus every test function in changed test files that refers to a changed symbol. The helper computes that list. E4 then applies.

**Test.**

### E11 Contract anchors

**Status:** Planned.

Anchor drift: if the diff touches a file in an anchor's `code:` list in `docs/design/CONCERN_DETAILS.md` and that doc is unchanged, the helper creates a required doc-drift obligation.

Fix-heavy history: if a selected concern has fix-heavy history, the helper passes the diffs of the last two or three fix commits to a hunter on Approve. That history uses only commits that are ancestors of the reviewed base, so a later fix can never become hunter input.

**Test:** the anchor-drift obligation fires on a replayed contract-anchor fixture and points at the stale anchor line. A fixture with a later fix commit outside the ancestry excludes that commit.

## Approve and posting

### A1 Hunters

**Status:** Planned.

Hunters run only when the computed verdict is Approve. Each one is a fresh-context agent with the patch, the pinned files, and its defect class, and with no access to the reviewer's prose. The classes are lifecycle and ownership, changed defaults, ordering, lost capability or fallback, and coupling and docs, plus fix-heavy history when E11 nominates it. Each hunter's reads go to the same ledger under its own hunter ID. Its completion record (class, outcome, counterexample or bounded search, citations) is written by the harness, not by the reviewer. Whether a SubagentStop hook can write that record is unverified and is settled before the Approve path ships. A counterexample that holds up turns the verdict into `Changes requested`. Hunters follow O1.

**Test:** a forged or missing hunter completion record stops publication. A hunter counterexample blocks Approve. A round-2 hunter finding outside scope becomes `separate_work`.

### A2 Post authority

**Status:** Planned.

Publication happens only through `node scripts/review.mjs post`. The script makes sure that:

- the head SHA on GitHub equals the reviewed SHA;
- the ledger chain is intact and bound to the run ID and SHA;
- `finish` passed on an unmodified `report.md`;
- hunter records exist when the verdict is Approve;
- the newest trusted marker equals the one used at `prepare`.

The publisher is an adapter, and tests use a fake publisher. A PreToolUse hook denies a direct `gh pr review` and a direct `gh api` call to the reviews endpoint.

**Test:** an end-to-end permitted Approve with simulated tool events reaches the fake publisher with APPROVE and a body equal to `report.md`; the same run with one record removed reaches it with nothing. Each bypass in the bypass suite is rejected.

### A3 Blocker precision

**Status:** Planned. Measured by model runs.

At least 50% of blockers are supported by the ground truth, with at most one unsupported blocker for each PR. Measured by model runs, not by a test.

## Skill text and configuration

### S1 One skill name

**Status:** Enforced by `scripts/skill-names.test.mjs`.

No tracked file names the retired review skill, except `CHANGELOG.md` history. Replayed fixtures use the current paths.

**Test:** a ratchet over `git ls-files` (`scripts/skill-names.test.mjs`).

### S2 No discouraging wording

**Status:** Planned.

The skill text uses no wording that presents the skill as provisional, reduced, or experimental; the S2 test holds the banned word list. Lines that discourage work are replaced by limits in both directions.

**Test.**

### S3 Reviewer agent

**Status:** Planned.

`.claude/agents/review.md` runs the skill with `model: opus`. The `.claude/skills/review/SKILL.md` stub points to it.

**Test.**

### S4 Progress prompts

**Status:** Planned.

The skill tells the agent that a progress prompt is answered with one status line and is not a reason to finish.

**Test.**

### S5 Contributor gate

**Status:** Planned.

`/community-pr` is unchanged. No contributor code runs before its gate allows it. `review_skill` in `.github/community-pr-gate.json` keeps the path `.cursor/skills/review/SKILL.md`.

**Test.**
