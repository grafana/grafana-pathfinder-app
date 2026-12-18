# Grafana Learn in Pathfinder

Design authority for the epic [#2518](https://github.com/grafana/grafana-pathfinder-app/issues/2518). It extends the existing docs-embedding pattern (fetch trusted Grafana docs through the `content.json` to `unstyled.html` ladder, parse the semantic HTML, route learning paths through the journey reader). It is not a new design and needs no RFC. Each implementation issue updates this note when reality changes.

Status: the classifier ([#2511](https://github.com/grafana/grafana-pathfinder-app/issues/2511)), journey resolution ([#2512](https://github.com/grafana/grafana-pathfinder-app/issues/2512)), completion identity ([#2513](https://github.com/grafana/grafana-pathfinder-app/issues/2513)), the presentation work in section 9 ([#2514](https://github.com/grafana/grafana-pathfinder-app/issues/2514)) and Mermaid diagrams ([#2515](https://github.com/grafana/grafana-pathfinder-app/issues/2515)) are implemented. The `pathfinder.learn-journey-mode` flag controls journey resolution and defaults to off. The remaining sections describe design intent. Verify them against the code before making changes.

## 1. Scope

Grafana Learn pages under `/docs/learning-hub/` open in Pathfinder as learning journeys: a cover with a table of contents, ordered steps, previous and next navigation, correct completion records, and deep links to a journey, section or step. Pathfinder consumes what the Grafana website already publishes.

Non-goals: a markdown transport, any website change, section-level completion, alias resolution, recommender changes, versioned docs, and in-tab navigation between steps of the same journey (a later add-on).

## 2. Terminology

Four words collide. Keep them apart in code, docs and analytics.

| Term                                 | Means                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Learn journey, section, module, step | The website's four levels below the Learn home. A module is a section by another name; a journey holds sections or modules, never both.                                                                                                                                                                                     |
| Learning journey (code)              | Pathfinder's flat list of milestones: `LearningJourneyMetadata`, `Milestone`, the `learning-journey` content type. It is what COMPLETION-MODEL calls a path.                                                                                                                                                                |
| Journey (COMPLETION-MODEL)           | A path of paths, from decision 5 of `docs/design/COMPLETION-MODEL.md`. Not built, and Learn does not build it.                                                                                                                                                                                                              |
| `learn` family                       | The URL family of Learn pages, in `src/lib/docs-url-family.ts`. Distinct from the existing launch source `learning-hub` (`src/recovery/launch-sources.ts`), which means "opened by the website's learning-hub recommender" and forces journey mode. Use `learn` in code and analytics; never `learning-hub` for the family. |

## 3. URL families and the classifier

`classifyDocsUrl` in `src/lib/docs-url-family.ts` is the one place that decides which family a URL belongs to. Before it, at least eight hand-copied predicates answered "is this a journey URL" and disagreed on `startsWith` versus `includes`, on query strings, and on whether `/tutorials/` counted. None of them knew Learn.

| Family                    | A URL belongs to it when                                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `learn`                   | On a Grafana docs host over https, under `/docs/learning-hub/`, at most three segments deep, and not under `/search/` |
| `learning-path`           | Its path starts with `/docs/learning-paths/` or `/learning-paths/`                                                    |
| `legacy-learning-journey` | Its path starts with `/docs/learning-journeys/` or `/learning-journeys/`                                              |
| `tutorial`                | Its path starts with `/tutorials/` or `/docs/tutorials/`                                                              |
| `interactive-learning`    | An https URL on an interactive-learning host                                                                          |
| `docs`                    | Any other Grafana docs URL (the trust gate's `isGrafanaDocsUrl`)                                                      |
| `other`                   | Everything else, including URLs that do not parse                                                                     |

`family` is the primary classification. The old predicates did not agree on one rule, so the classifier also reports the facts they read, and each call site keeps its own rule through a named predicate.

Rules the classifier follows:

- It reads the parsed pathname through `parseUrlSafely`, so a journey-looking path in a query string or fragment never counts.
- It strips `unstyled.html` and a `content[.<locale>].json` file first, and keeps the slash before the file, so a page and its published files classify alike.
- Learn is checked first. A Learn result carries no legacy facts, so a Learn slug named like a legacy family never leaks into a legacy predicate.
- Learn depth below `/docs/learning-hub/` gives the kind: 0 home, 1 journey, 2 section or module, 3 step. `/docs/learning-hub/search/` is `other`: the home index lists a `search` entry that is a page, not content. A path deeper than a step is `docs`.
- A Learn result carries `journeyBaseUrl` and `sectionUrl` without a trailing slash, built from the parsed origin and never from caller input. Below the home it also carries `journeySlug` and `relativePath`, the path below `/docs/learning-hub/` without slashes at either end. Completion identity reads these, so every spelling of a step URL gets one identity.
- For every other URL, `legacy` lists each `learning-journeys`, `learning-paths` and `tutorials` segment anywhere in the path, with whether it follows a `docs` segment, whether it is rooted (first, or right after a leading `/docs`), and whether it is bare (last, with no slash after it). It also records a `milestone-N` segment: `exact` for a whole segment, `prefix` for a segment that only starts with it. The legacy `family` is the first rooted, non-bare segment.
- Learn is host-gated; the legacy facts are not. The predicates they replace matched on the path alone, and private-guide eligibility relies on that. Classification is structural. It is never a trust decision, and every caller keeps its trust gate. Learn stays a flat document.

The predicates beside the classifier, one per old rule:

| Predicate                   | True when                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `isLegacyJourneyFamily`     | A non-bare `learning-journeys` or `learning-paths` segment anywhere: opens as a journey tab and publishes a `content.json`    |
| `isDocsRootedLegacyJourney` | The path starts with `/docs/learning-journeys/` or `/docs/learning-paths/` (the link handler)                                 |
| `isJourneyContent`          | A non-bare `learning-journeys` or `learning-paths` segment after `docs`, a non-bare `tutorials` segment, or any `milestone-N` |
| `hasJourneyFamilySegment`   | Any `learning-journeys`, `learning-paths` or `tutorials` segment, bare or not, or an exact `milestone-N` segment              |

Learn is in none of them. Learn journeys route through `isLearnJourneyModeUrl` in `src/utils/learn-journey-mode.ts`, which is true for a Learn journey, section or step only while the flag is on, and false for the Learn home. Every call site that routes legacy journeys also asks it, so with the flag off each Learn URL keeps today's flat-document route.

`src/validation/docs-url-family-literal.test.ts` fails on a new hand-written family literal outside the classifier. Its allowlist lists the literals that are not family decisions: the trust gate, URL builders, sample data, and the legacy `milestone-N` position fallback.

### Behavior preserved, site by site

Issue #2511 promises no behavior change. Every site keeps its old rule, now read from the parsed path. The only deltas are:

1. A journey-looking path in a query string or fragment no longer counts.
2. The journey base is built from the parsed origin: it drops a query or fragment, lowercases the host, strips userinfo, drops a default port and collapses `..` segments.
3. Under `/docs/learning-hub/` on a Grafana docs host, Learn wins and carries no legacy facts. A Learn URL with a `learning-paths`, `learning-journeys`, `tutorials` or `milestone-N` segment, for example `/docs/learning-hub/x/learning-paths/y`, used to be journey content, take the `content.json` rung, route as a journey and stay ineligible as a private guide. It now does none of these. No real Learn slug hits this, and `docs-url-family.test.ts` pins it so a future slug named like a legacy family changes routing on purpose.

Rows below that say "None" describe every URL except those Learn URLs; delta 3 is the exception.

| Site                                                                                | Old matching                                                                                              | New matching                                            | Real-world effect                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content type (`determineContentType`)                                               | Pathname contains `/docs/learning-journeys/`, `/docs/learning-paths/` or `/tutorials/`, or `/milestone-N` | `isJourneyContent`                                      | None.                                                                                                                                                                                                                                                         |
| `content.json` rung (`tryGrafanaDocsContentLadder`)                                 | Pathname contains `/learning-journeys/` or `/learning-paths/`, or an interactive-learning host            | `isLegacyJourneyFamily`; host check unchanged           | None.                                                                                                                                                                                                                                                         |
| Routing (`isLearningJourneyUrl`: auto-open, `prepareGuideLaunch`, deep-link typing) | Pathname contains `/learning-journeys/` or `/learning-paths/`                                             | `isLegacyJourneyFamily`, or `isLearnJourneyModeUrl`     | None with the flag off. With it on, a Learn journey, section or step routes as a journey.                                                                                                                                                                     |
| Link handler                                                                        | Pathname starts with `/docs/learning-journeys/` or `/docs/learning-paths/`                                | `isDocsRootedLegacyJourney`, or `isLearnJourneyModeUrl` | None with the flag off. With it on, a Learn journey, section or step link opens as a journey.                                                                                                                                                                 |
| Live-session auto-open                                                              | The whole URL string contains either segment, query included                                              | `isLearningJourneyUrl`                                  | A journey path echoed only in a query string or fragment stops matching.                                                                                                                                                                                      |
| URL tester (dev tool)                                                               | The whole string contains either segment, query included                                                  | `isLegacyJourneyFamily`, or `isLearnJourneyModeUrl`     | Same. With the flag on, a Learn journey, section or step URL also counts as a journey.                                                                                                                                                                        |
| Private-guide eligibility                                                           | http(s) pathname with any `learning-journeys`, `learning-paths`, `tutorials` or `milestone-N` segment     | `hasJourneyFamilySegment`                               | None.                                                                                                                                                                                                                                                         |
| Journey base (`getLearningJourneyBaseUrl`)                                          | Three regexes on the string, then a text fallback for `/milestone-N`                                      | Parsed path root, then the unchanged fallback           | Same base for every journey root. A query or fragment attached to the slug is dropped and the host is lowercased; userinfo, a default port and `..` segments also go, none reachable in normal use. The fallback still serves milestone and non-http(s) URLs. |

Known inconsistency: nested `/tutorials/` docs pages, such as the Alloy, Agent, k6 and alerting tutorials under `/docs/alloy/latest/tutorials/…`, are typed as journey content only because the old predicate matched the segment anywhere. Their `family` is `docs`, and they open as docs tabs. Narrowing that is a possible separate follow-up, not part of this change.

## 4. The website contract Pathfinder consumes

Observed in November 2026 and treated as a de facto contract, not a guarantee. Pathfinder adapts to it and asks the website for nothing.

- Every Learn page, from the home to a step, publishes a bare `unstyled.html`: no page shell or scripts, with Learn's own components as plain semantic markup. All 581 pages were available when checked.
- Journey and section pages publish an `index.json` whose entries carry `permalink`, `params.title`, optional `params.menutitle`, `params.layout` (`journey`, `section`, `module`, `step`), `params.weight`, `params.description` and `params.grafana.skip`. The home index lists the journeys and one `search` entry that must be ignored.
- The tree has fixed depth: home, journey, section or module, step. Every step URL has exactly three segments below the Learn root.
- Learn publishes no `content.json`, so the ladder's JSON rung does not apply.
- Markup shapes that Pathfinder adapts to are listed in section 9. Pin them with committed fixtures, never with a live-network test in CI.

## 5. Navigation model

The numbered rules below are implemented behind the flag by [#2512](https://github.com/grafana/grafana-pathfinder-app/issues/2512). The resolver is `src/docs-retrieval/content-fetcher/learn-journey.ts` and `fetchContent` calls it for every Learn URL while the flag is on. The flag gates the content type, `isLearningJourneyUrl` (auto-open, `prepareGuideLaunch`, live-session and restored tabs), the link handler, deep-link typing in `findDocPage`, the URL tester, and the placeholder tab title.

1. A Learn journey becomes a code-level learning journey. Steps flatten into milestones numbered 1 to N. Sections become display groups only; there is no section-level completion, which avoids building COMPLETION-MODEL decision 5.
2. Order follows the website's own navigation: stable-sort children by numeric `params.weight` ascending, with a missing weight last and array order kept for ties. The array order in `index.json` is not the journey order: in ten of the twenty-four journeys the weight-0 introduction section is listed last. Sort at both levels.
3. The cover is the journey URL and has position 0. A step URL has its milestone number. A section or module URL opens the journey at the section's first step, matching the website. A URL missing from the tree renders as a single document with no toolbar and logs a diagnostic. The tab's current URL is the milestone's own permalink, so a section opened at its first step and a step typed without the trailing slash both agree with the toolbar.
4. The tab title comes from `params.title` (then `params.menutitle`, then `Step N`) for a step, and from the page title without its ` | Grafana Labs` suffix for the cover. The slug-based placeholder a deep link opens with is replaced once the content loads; a title the reader already saw, such as link text, is kept.
5. A link to a step of the journey open in the active tab loads that step in the active tab, matched by the journey base URL both sides classify to. Any other Learn link opens a new tab, which becomes a journey tab once Learn is classified.
6. A step page and the section indexes carry no journey title, so the title comes from the Learn home `index.json`, one request for every journey, cached like a resolved journey (ten minutes, thirty seconds after a failure). It is a cosmetic extra with its own three-second request timeout, and the request carries no guide-load context because it is shared by every journey under the home. `planLearnJourney` asks for it beside the journey tree but waits at most 400 ms, opens the step without a title when the directory is late, and the answer, once it arrives, serves later steps from the cache. It goes on `learningJourney.title`; the full-screen breadcrumb reads `Learn › <journey title> › <step title>` from it. When the directory is unavailable the breadcrumb falls back to the generic path title. My learning reads the same lookup to name a finished journey.
7. A Learn journey is read inside the product. Its More actions menu has no Open, which would send the learner to the website, and no Open in interactive window, because Learn steps have no Show me or Do it for a second window to drive. In full screen, Dock reads Continue in sidebar. The step-level reset reads Reset step, and the cover offers Restart journey, with a confirmation (in the More actions menu in the sidebar, a header button in full screen). Restart is not offered while a section of the journey is unavailable, or when a step URL is long enough for its progress key to be cut, because clearing either could leave steps behind or clear another URL's progress.
8. Next and Previous move keyboard focus to the new step's heading once it is on screen (`src/lib/step-focus.ts`), so the learner keeps their place. A Learn navigation asks for it, naming the step and the tab; the renderer answers only when that step is ready, and the request is dropped when the load fails, a newer navigation replaces it, another tab becomes active, or fifteen seconds pass. Other readers keep the focus behavior they had.

## 6. Cache and partial failure

A journey needs one `index.json` request plus one per section: up to nine. The journey title adds one request for the Learn home directory, shared by every journey. The table of contents and every step load need the journey tree; they do not wait for the title.

- Cache the resolved journey in a module-level map keyed by journey base URL, with in-flight deduplication and a ten-minute lifetime. It holds anonymous public data only, so it respects the rule that per-user data never enters a shared cache. Persist nothing. The map is pruned of expired entries and holds at most 64 journeys.
- Cache a failure, and a partial tree, for at most thirty seconds, so a recovered website is picked up quickly.
- If the journey index fails, there are no milestones and the page renders as a single document, which is today's behavior.
- If one section fails, its steps are missing, so the journey sets `hasUnavailableMilestones` and completion is not granted from a partial tree. An index cut off at 200 entries counts the same way. A journey whose sections all fail has no milestones and renders as a single document.
- Fetch every index through the same trust and HTTPS gates as content, with the content timeout (the title directory has its own three seconds), so guide-load telemetry sees them. They go through `fetchGuideResource` with the `index` request role, and a redirect off the trusted hosts discards the index.
- Hugo alias pages are meta-refresh documents, not redirects, so an old Learn URL does not resolve. That matches how docs behave today and is out of scope.

## 7. Completion identity

This is the one-way door, and it lands before the flag can be turned on ([#2513](https://github.com/grafana/grafana-pathfinder-app/issues/2513)).

Today a milestone's progress is keyed by the last URL segment, and its durable record is written as `guideSource: 'bundled'`. Twenty-nine Learn step slugs repeat across journeys (`01-course-overview` alone appears in twelve), so classifying Learn as a journey on today's keying would credit a step in one journey as done in another and write misattributed durable records. The per-URL progress key is unique per URL, so progress rings would be right while durable records and badges would not.

Decision: Learn records use a new `guideSource: 'grafana-learn'`. The completion record's `guideSource` is documented as free-form, so no schema bump is needed. Implemented in `src/completion-records/completion-identity.ts` and `completeLearnMilestone` in `src/docs-retrieval/learning-journey-helpers.ts`.

- A step's `guideId` is its path below `/docs/learning-hub/`: `<journey>/<section>/<step>`, with `guideCategory: 'learning-journey'` and `pathId` set to the journey slug. Both come from the classifier's `relativePath` and `journeySlug`, never from a hand-parsed path.
- Journey completion has its own record, with `guideId` set to the journey slug. It is written once every step of the resolved tree is complete, and never when the tree has `hasUnavailableMilestones` set.
- Learn never writes a bare slug into the shared completed-guides list, so it stays clear of curated paths and badges until product asks for Learn badges.
- Progress stays on the per-URL key, and a step matches its milestone by path, so two steps with one slug in the same journey stay apart.
- A renamed or moved step loses its completion, because the permalink is the only stable identifier the index offers. That is the same as legacy docs paths.
- A local marker in its own store, `learnJourneyRecordStorage[<journey URL>] = 100`, is written only once the recorder confirms the journey record was accepted or already exists. My learning counts and lists the journeys with that marker, never from `journeyCompletionStorage`, which ordinary progress also writes at 100 for the same URL with no record behind it. So a journey with finished steps and no record, such as a partial tree, is never counted as complete. A journey finished before the marker existed gets its record and marker the next time its whole tree loads with every step done (`backfillLearnJourneyRecord`), and another tab's marker change refreshes My learning through the storage event. Resetting any step of a finished journey clears the marker, so the journey is listed again only once that step is finished again. The listing is titles only; artwork and progress cards for Learn journeys need their own design.
- Restart journey clears the local progress of every step and the marker, announces one scoped clear per key instead of a reset of every reader, and lifts the write-side guard for each identity, so finishing again starts a new attempt and writes a new journey record. Durable records already sent are history and stay. See section 8 of `docs/developer/COMPLETION_RECORDING.md`.

Decision 11 of `docs/design/COMPLETION-MODEL.md` and section 3 of `docs/developer/COMPLETION_RECORDING.md` describe the identity and its trade-off.

## 8. Security boundaries

- No allowlist change. Learn is under `/docs/` on an allowed host, so `isAllowedContentUrl`, `isGrafanaDocsUrl` and `isTrustedFinalUrl` already cover it. They stay authoritative; the classifier sits beside them and replaces none of them.
- `index.json` is network input. Fetch it through the existing gates, re-validate every `permalink` with `isGrafanaDocsUrl` before it becomes a milestone URL, and build absolute URLs against `https://grafana.com`, never a caller-supplied base. The resolver then accepts a permalink only when `classifyDocsUrl` reads it as the expected kind of child of the page whose index listed it: a section of this journey, or a step of this section. A permalink on another host, outside Learn, or in another journey or section is dropped. The query and fragment of a permalink are discarded.
- Parse URLs, never match them as strings (frontend-security F3). That is why the classifier uses the parsed pathname and why the literal ratchet exists.
- The new family is host-gated, so a look-alike host such as `grafana.com.evil.com` never classifies as `learn`.
- Mermaid turns remote text into SVG and needs its own security review. Section 9 describes the boundary under review.

## 9. Rendering adaptations

Most Learn markup already renders. All adaptations are tolerant: when a shape is not recognized the content renders plain.

| Shape in the published markup                                                          | Adaptation                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blockquote whose first paragraph holds only a bold label (Note, Tip, Caution, Warning) | Render as an `Alert` titled with the label. Detect by structure, not by English text, except to choose the color. Other blockquotes, such as prompt examples and bold lead-ins, stay plain.                     |
| Journey cover `<dl>` with duration and level                                           | Style as a compact metadata row. Drop the duplicate title once the cover shows the table of contents.                                                                                                           |
| Section and module pages that hold only a heading                                      | Open at the first step ([#2512](https://github.com/grafana/grafana-pathfinder-app/issues/2512)).                                                                                                                |
| Home page that holds only a heading and a tagline                                      | Append a journey directory built from the home index. The home stays a single document.                                                                                                                         |
| `pre` with `language-mermaid`                                                          | Render a diagram through a lazy-loaded Mermaid library only on pages that contain one, with strict security level, sanitized output, collapsed source, and a code-block fallback if loading or rendering fails. |
| Learning-path and interactive-guide links, tables, code, images                        | Already work through the existing link handler and parser.                                                                                                                                                      |

### Presentation as built ([#2514](https://github.com/grafana/grafana-pathfinder-app/issues/2514))

All of it applies to Learn URLs only, decided from `classifyDocsUrl`, so a docs or legacy learning-path page renders as before. It needs no flag: it works on the flat document that Learn pages open as today, and on a journey cover once [#2512](https://github.com/grafana/grafana-pathfinder-app/issues/2512) opens one.

- Callouts: `detectLearnCallout` in `src/docs-retrieval/learn-presentation.ts`, called from `html-parser.ts`. A blockquote is a callout when its first child is a paragraph holding nothing but one bold label of at most four words, with no sentence punctuation, and at least one element follows. The label text only picks the color, among `note`, `tip`, `warning` and `caution`; any other label, including a localized one, renders as a neutral callout titled with that label. The output is a `learn-callout` element that the content renderer draws as an `Alert`: note is `info`, tip is `success`, warning and caution are `warning`, and any other label is `info`. The label is the title, the body stays rich content, and the role is `note` so a warning does not announce itself. The shared blockquote and `admonition` styles still serve ordinary docs. A bold lead-in sharing its paragraph with prose, a label with no body, and a plain quotation stay blockquotes.
- Cover metadata: the cover's `<dl>` gets the `learn-cover-meta` class, styled in `content-html.styles.ts` as one row of label and value pairs. A cover without a `<dl>` renders as is.
- Duplicate title: when the table of contents hero shows the cover title, `ContentProcessor` drops the cover's first `h1` through `omitLearnCoverTitle`. Without a hero, such as an empty journey, the heading stays. The table of contents component is untouched.
- Home directory: `appendLearnHomeDirectory` in `src/docs-retrieval/content-fetcher/learn-home.ts` fetches the home `index.json` through the same gates and timeout as content and appends an ordered list of journeys to the home document. On the Learn home the parser turns that list into `learn-directory` and `learn-directory-item` elements, which the content renderer draws as an ordered list of `Card`s that link to the journey; any item without a usable docs link leaves the list as plain HTML. Entries sort by numeric `params.weight`, a missing weight last, array order for ties. An entry is dropped when its layout is not `journey`, it is marked `grafana.skip`, or its permalink is not a Learn journey URL on a Grafana docs host, which also removes `search`. Permalinks resolve against `https://grafana.com`. A failed, untrusted or empty index leaves the home document as published. The home keeps the `single-doc` type; it is a directory, not a journey.
- Fixtures: published pages live under `src/docs-retrieval/__fixtures__/learn-presentation/`, and `SOURCES.json` there names each URL.

### Mermaid as built ([#2515](https://github.com/grafana/grafana-pathfinder-app/issues/2515))

Mermaid renders on Grafana Learn pages only, decided on 2026-12-01. Ordinary published docs keep today's code-block rendering.

- Trigger: `parseHTMLToComponents` emits a `mermaid-diagram` element only when `classifyDocsUrl` reads the page as Learn (any kind, home included) and the block declares the `language-mermaid` class as a whole token, with non-empty source. A language class on the `code` element takes precedence over one on its `pre`, and a token that only contains the marker, such as `x-language-mermaid`, declares nothing. Ordinary docs, legacy learning paths, look-alike hosts, pages with no URL, inline code and other languages keep the code block they had. `src/docs-retrieval/html-parser.learn-mermaid.test.ts` and `src/components/content-renderer/content-renderer.mermaid-scope.test.tsx` prove it.
- Source eligibility is rechecked at the renderer using the final page URL. It must be an HTTPS Learn page on `grafana.com` or a subdomain admitted by the existing docs allowlist. The fetch and redirect policies still apply.
- The first eligible diagram loads the self-contained Mermaid browser distribution in a separate webpack chunk. The browser caches the chunk. Each draw gets a fresh sandboxed iframe with only `allow-scripts`. The frame receives diagram text over a message channel after its CSP is active. Its policy denies network resources, permits inline layout styles and authorizes only the build-hashed bootstrap script. The frame is removed on success, error, timeout or cancellation.
- Configuration: `securityLevel: 'strict'`, `htmlLabels: false`, `startOnLoad: false`, `suppressErrorRendering: true`, `maxTextSize` 20,000 and `maxEdges` 200. The `secure` list locks those keys and the CSS, font, theme and DOMPurify options, so a diagram's front matter or `%%{init}%%` directive cannot change them. The theme follows Grafana's light or dark theme. The `sandbox` level is not used: it returns an iframe that the page sanitizer would strip and that cannot follow the panel's width or theme.
- Sanitization boundary: Mermaid's output is untrusted too. In strict mode it still emits `<a xlink:href>` for a `click ... href` line. `sanitizeDiagramSvg` in `src/security/svg-sanitizer.ts` passes the SVG through a private DOMPurify instance with the SVG profile, so hooks registered on the shared instance never apply. It removes links, `foreignObject`, images, `use`, animation, `set`, script and filter images, keeps an `href` only when it is exactly a `#fragment`, and drops any `style` element or CSS-bearing attribute that can load a resource: a `url()` that is not a `#fragment` padded only by CSS whitespace (a no-break space or other JavaScript-only whitespace makes CSS read the value as a relative URL), `@import`, `@font-face`, a CSS escape, `image-set()` and similar functions. It rejects output that is not a single SVG root or is over 1,000,000 characters. The sanitized element is cloned into a shadow root, so the diagram's CSS cannot reach the page.
- Fallback: while the diagram loads, and whenever loading, parsing, rendering or sanitizing fails, the source renders as the regular code block (`code-block.tsx`). A host CSP that blocks the renderer also leaves the source readable. A rendered diagram keeps its source in a collapsed "Diagram source" section with the same copy control.
- Dependency: `mermaid` is pinned to exactly `12.3.0`, which no published advisory affects. An `overrides` entry keeps `d3-color` at `3.1.0`: `3.1.1` changes only packaging, to an ESM-only build that breaks Jest for every suite that loads `@grafana/data`.
- Fixtures: `src/security/__fixtures__/mermaid-svg/` holds SVG that the real library produced for the published step and for hostile sources; `SOURCES.json` there says how to regenerate them when the version or the configuration changes.

## 10. Rollout and deferred work

The issues, in order:

1. [#2511](https://github.com/grafana/grafana-pathfinder-app/issues/2511): the classifier, its ratchet, and this note. No behavior change beyond the two deltas in section 3.
2. [#2512](https://github.com/grafana/grafana-pathfinder-app/issues/2512): journey resolution behind `pathfinder.learn-journey-mode`, which defaults to off, per `docs/developer/FEATURE_FLAGS.md`. Merged with the flag off.
3. [#2513](https://github.com/grafana/grafana-pathfinder-app/issues/2513): completion identity (done).
4. [#2514](https://github.com/grafana/grafana-pathfinder-app/issues/2514) and [#2515](https://github.com/grafana/grafana-pathfinder-app/issues/2515): presentation and Mermaid (done). Neither gates journey correctness. Mermaid must merge, after its security review, before the manual launch pass.
5. After the main line, [#2516](https://github.com/grafana/grafana-pathfinder-app/issues/2516) fetches Learn's `unstyled.html` directly, skipping the canonical page download (about 136 KB per step), with a fallback to the canonical-first path on a 404 or a browser network error (done). [#2517](https://github.com/grafana/grafana-pathfinder-app/issues/2517) adds same-journey navigation in the active tab (done).

Turning the flag on is the launch. The flag stays off until the manual launch pass over every journey, [#2598](https://github.com/grafana/grafana-pathfinder-app/issues/2598), is done, as `docs/developer/FEATURE_FLAGS.md` says.
