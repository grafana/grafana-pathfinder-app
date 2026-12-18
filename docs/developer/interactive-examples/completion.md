# Completion semantics

## What can complete

The guide counts `interactive`, `multistep`, `guided`, `quiz`, `terminal`,
`terminal-connect`, `code-block` and `challenge` as completable. A datasource
`input` also counts when it has a nonempty `dataCheckQuery` and
`dataCheckBlocking` is true.

The following action rules cover interactive, multistep and guided blocks.
For ordinary completion, all executable objectives retained after parsing must
pass. An unrecognized objective such as `visited-dashboards` is discarded, as
shown in [Compatibility and validation](json-guide-format.md#compatibility-and-validation).
If no objective survives parsing, the block follows the no-objectives behavior
below. If the learner uses **Skip** on a skippable step, the coordinator records it as skipped
even with unmet objectives or a failing verification check. Skipping an
individual action inside a guided block is different from skipping the block.

The observer checks
objectives when the guide opens and as relevant state changes, so an already
satisfied objective completes the block without another action. An unavailable
or unsatisfied objective keeps it incomplete.

Without objectives, a matching observed interaction or a successful **Do it**
can request completion. Outside a section and controller mode, an eligible `button` or `highlight` step with a readable, already satisfied
`targetstate` can also complete without a new click. For an ordinary request,
`verify` checks the result. A failed check holds the request until it passes.
A passing `verify` alone does not initiate the request. When objectives exist,
they take precedence. A command objective such as `coda-exit-zero:` requires
an explicit check.

Use requirements to decide when a step can run. Put the durable outcome in
`objectives` when a click alone cannot prove success.

## `completeEarly`

Use `completeEarly` on `interactive` or `guided` blocks. The guide parser
discards this field on `multistep` blocks. With `completeEarly`, an individual
**Do it** execution for a single `interactive` block requests completion before
its action runs.
If that action later fails and the block has no objectives, the early completion
remains. An early request bypasses `verify`. Objectives still gate it, so an unmet objective
shows a waiting state instead of marking the block complete.

**Do section** does not pass `completeEarly` to the section step registry. It
requests completion only after that step succeeds, so a failed section action
with `completeEarly` receives no credit.

Guided blocks are different. `completeEarly` never skips their internal
actions. It applies only to the final guided action. A final `button` or
`highlight` records its request during click capture. The application click
handler then runs. Other final action types request completion after their
result. Cancellation, timeout, and error do not request guided completion.

If navigation must succeed, use an objective for the destination or turn off
`completeEarly` and verify the result.

## Guide percentage and the final block

`build-stats` writes the counted `blockCount`, `completableBlockCount`, and
`finalCompletablePosition` to the package manifest. Sections, assistant wrappers and collapsible blocks contribute their children.
Each of `guided`, `multistep`, `conditional`, and `snippet-ref` counts once.

For a fresh linear guide without choices or conditional branches, before completion, the displayed percentage is the furthest evidenced
position divided by `blockCount`, rounded down to a whole percent and capped at 99. A guide with a completable block
reaches 100 when its evidence reaches `finalCompletablePosition`. Therefore,
trailing informational blocks do not prevent completion. A nonempty linear guide with no
completable blocks records 100% when its end is visible, but the reader hides the progress bar for that guide. The reader has no
**Mark complete** control.

For a saved guide, the completion store attempts to write the percentage before
emitting a guide progress event. A preview can emit that event without a write.
An event alone does not prove that the write succeeded.

## Tested outcomes

Assume a fresh guide and no earlier progress. A guided action is one part of a
block. Only the block earns a position in the guide.

| Scenario                                                                                                             | Step or block result                               | Guide result                                                  | Displayed percentage                    | Evidence                                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------- |
| Interactive block with no objectives, no interaction and no satisfied target state                                   | Incomplete                                         | Incomplete                                                    | 0                                       | `guideProgress(..., [])`                                                                    |
| Eligible standalone button or highlight with satisfied `targetstate`, no objectives and automatic completion enabled | Completed without a new click                      | Credited at that block                                        | Depends on its position                 | `interactive-step.test.tsx`                                                                 |
| Learner skips a skippable step with unmet objectives                                                                 | Recorded as skipped                                | Credited at that block                                        | Depends on its position                 | `CompletionCoordinator.arm` in `coordinator.ts`                                             |
| Successful ordinary **Do it** with failed `verify` and no objectives                                                 | Waiting for verification                           | No new credit                                                 | Unchanged                               | `coordinator.test.ts`                                                                       |
| Observed action with failed `verify`                                                                                 | Waiting for verification                           | No new credit                                                 | Unchanged                               | `coordinator.test.ts`                                                                       |
| Intermediate guided action                                                                                           | Action done, block still open                      | No new credit                                                 | Unchanged                               | `interactive-guided.test.tsx`                                                               |
| Objective already satisfied                                                                                          | Completed by observation                           | Credited at that block                                        | Depends on its position                 | `completion-observation-provider.test.tsx`                                                  |
| Successful ordinary **Do it** without objectives, with no `verify` or a passing check                                | Completed                                          | Credited at that block                                        | 100 at the final completable position   | `interactive-step.test.tsx`, `progress.test.ts`                                             |
| Failed ordinary **Do it**                                                                                            | Incomplete                                         | Incomplete                                                    | Unchanged                               | `interactive-step.test.tsx`                                                                 |
| Single `interactive` **Do it** with `completeEarly`                                                                  | Completion is requested before the action          | Credited, subject to objectives                               | Can reach 100 before the action returns | `interactive-step.test.tsx`                                                                 |
| **Do section** with `completeEarly` and a failed action                                                              | No completion request                              | Incomplete                                                    | Unchanged                               | `interactive-section.runner.tripwire.test.tsx`                                              |
| Guided block with `completeEarly`                                                                                    | Completion is requested only from its final action | Credited after the final-action signal, subject to objectives | Can reach 100 then                      | `interactive-guided.test.tsx`                                                               |
| Guided action cancelled, timed out, or errors                                                                        | Incomplete                                         | Incomplete                                                    | Unchanged                               | `interactive-guided.test.tsx`                                                               |
| Final completable block followed by prose                                                                            | Final block completes                              | Guide completes                                               | 100                                     | `progress.test.ts`                                                                          |
| Guide with no completable blocks                                                                                     | End becomes visible                                | Records 100%                                                  | No progress bar                         | `content-renderer.bottom-visible.test.tsx`, `GuideProgressBar.test.tsx`, `progress.test.ts` |

For storage and event details, see the [step model](../STEP_MODEL.md).
For the counting rules, see the [completion model](../../design/COMPLETION-MODEL.md).
