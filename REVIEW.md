# REVIEW.md — the review checklist

The checklist every review of a PR to this repo runs — the automated Claude review
(`.github/workflows/claude-code-review.yml` grounds its prompt here) and human
reviewers alike. It **orchestrates** the standing documents rather than duplicating
them: [`SECURITY-INVARIANTS.md`](SECURITY-INVARIANTS.md) holds the six load-bearing
controls, [`docs/reference/architecture-principles.md`](docs/reference/architecture-principles.md)
holds the DX rubric, [`CONTRIBUTING.md`](CONTRIBUTING.md) holds the contributor bar.
A reviewer — human or agent — should be able to run this list with zero additional
context.

## 0. Mechanical checks come first (don't re-review what the machine checks)

CI runs `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` — a red
check is request-changes with no further analysis needed. The lint layer already
enforces mechanically:

- a ceremony rail may not import `completion.js` — completion goes through the
  injected `ctx.completion` seam (invariant 1);
- no module-level `let`/`var`/`new Map()`/`new Set()` in package `src` — per-order
  state lives behind `VerificationStore` (invariant 4);
- no `Math.random()` in the gate package — randomness in the security surface comes
  from `node:crypto` (invariant 6-adjacent);
- no `JSON.stringify(…)` anywhere inside a template-literal expression in ceremony
  code (non-test files under `ceremony/`, `script-json.ts` excepted), wrapped or not —
  values inside a page's `<script>` go through `scriptJson()` (page integrity,
  invariant 6-adjacent; #330, #343). It covers every template there, page or not, so a
  legitimate non-script use needs an `eslint-disable` with a one-line reason. It does
  not see a precomputed or aliased `JSON.stringify` (assigned to a variable, then
  interpolated; `JSON['stringify']`; `globalThis.JSON.stringify`), a raw value in a
  script, or an unencoded `cart` join, so review those by hand.

Spend zero review attention re-checking those. **Do** review any new
`eslint-disable` in the diff: it must carry a one-line justification, and the
justification must hold.

## 1. Security invariants (blocking — even in demo code)

Read [`SECURITY-INVARIANTS.md`](SECURITY-INVARIANTS.md), then map the diff:

| If the diff touches… | Check invariant |
| :-- | :-- |
| a completion path — MCP tool, `place-order`, a rail's `/verify` handler | **1** — gates enforced server-side on *every* completion path; hiding a button is not enforcement |
| a price, total, `minimumAge`, or anything read from an order token | **2** — re-derive from the catalog server-side; the token is unsigned and hand-editable |
| a discount or authorized amount | **3** — line sum, order total, and signed payment amount agree across *all* payment paths |
| new state (caches, maps, stores) | **4** — keyed by order/session id, never process-global |
| a credential claim check | **5** — explicit positive claim at the exact threshold (`age_over_21 === true`; an 18+ proof never satisfies a 21+ gate) |
| WebAuthn, OpenID4VP, mdoc, nonces, or origins | **6** — origin/RP-ID binding and nonce/replay protection intact; decryption alone is not authorization |

A broken invariant is **request-changes, full stop**.

## 2. The bypass-test rule (blocking)

Every new or changed security control must name a test that **goes red if the
control is deleted**. The reviewer's question for each control in the diff:

> *Which test fails if this line is reverted?*

No answer → request changes. A happy-path test that would still pass with the
control removed is not a useful test. (Writing one: the
`write-bypass-test` skill in `.claude/skills/` encodes the discipline with this
repo's exemplar tests.)

## 3. DX rubric (blocking — same tier as the invariants)

The rubric is [`docs/reference/architecture-principles.md`](docs/reference/architecture-principles.md);
a regressed principle is request-changes. The one rule that catches most
regressions:

- **The example IS the DX test.** If the caller-side example for a new/changed
  public API needs a plumbing block — assembling stores, a context, calling a
  low-level primitive by hand — the API failed; fix the API, never dress up the
  example.
- **The sample app is the measurement.** The code a sample app needs in order to
  use a new/changed feature is the code every developer will have to write. Count
  the lines a developer writes for that one feature — not imports, server boot, or
  the rest of an example file. Aim for one screen, about 30 lines, readable top to
  bottom as what the developer is trying to do: no setup block before the point, no
  type they must look up to follow it, names that state what they do. About 30 is a
  prompt to look, not a pass/fail line: it is request-changes when the extra lines
  are plumbing the library should own, or the code can't be followed without
  opening the source. A screen or flow every app would have to hand-build belongs
  in the library, with an override for an app that wants its own (Principle 12).

Quick gate: configure once then declarative calls; result is typed plain data
(`{ ok, reason, … }`); consistent with sibling shapes/verbs; names state the
important thing they do; every value's origin visible; additive change with safe
defaults.

## 4. Honesty fencing (blocking)

`trust_level` stays **`presence-only-demo`** for the OpenID4VP rails until
issuer-trust verification lands (the v0.2 line). No doc, README, comment, or UI
copy in the diff may imply issuer-verified trust exists, and a presence-only gate
is never presented as a real safety control. Check trust wording against the
**Trust and honesty** terms in [`GLOSSARY.md`](GLOSSARY.md): a word it lists under
_Avoid_ for a trust level, used as a claim about trust (e.g. calling a presence-only
proof "verified", "secure" or "trusted"), is request-changes. Saying a check ran
("the age claim was checked") is not a trust claim, and neither is an existing exported
name or wire field (`verified`); shipped UI copy that reads as a trust claim (e.g. "✓ Age
verified" on a presence-only rail) is flagged for an issue, not blocking on an unrelated
diff.

**A consent screen shows what is signed and enforced.** Where a person approves
something that is then signed or enforced, a diff that adds or changes that screen is
request-changes unless: every term the approval covers is visible before it is given;
each value the other side enforces (an id, an amount, a date, a key) is shown, and not
only its friendly name; and a value that cannot be parsed or displayed is a refusal,
never an omission (Principle 10).

## 5. Conventions (expected; flag, don't block alone)

- Every commit carries a DCO `Signed-off-by:` line (the committed
  `prepare-commit-msg` hook automates this; the DCO check enforces it).
- Small, well-bounded modules; a new ceremony rail **mirrors** the
  `dcql`/`request`/`verify`/`page`/`routes` split (the `add-ceremony-rail` skill
  scaffolds it) rather than bolting onto an existing rail.
- The two package READMEs stay in sync with any API surface the diff changes.
- **Domain terms match [`GLOSSARY.md`](GLOSSARY.md).** New docs and copy use its terms;
  flag prose that uses a word an entry lists under _Avoid_ (e.g. "kill-switch" for
  **Revoke**, "handshake" for **Ceremony**). An entry ending in _(proposed)_ isn't settled
  yet, so don't flag its words; and exported API names keep their names.
- **Readable to someone who didn't write it.** The PR description opens with **Before and after**
  (what a developer or user sees on `main` and with the change: a few lines of real code and what
  each version prints, or a screenshot of each — or one line saying nothing visible changes), then a
  plain-language summary a non-specialist follows — clear and concrete, not clever. Don't flag the
  Before-and-after section for coming first; do flag one that isn't real or wouldn't print what it shows.
  Every term is defined on first use; no bare cross-reference (`#85`, `invariant 4`, a rail
  name) is left unexplained; use everyday examples; an abstract idea gets at most one universal
  analogy (a prepaid card, a key), and the technical detail sits below a divider. Template:
  `.github/pull_request_template.md`.
- **Fix it or flag it:** anything broken the PR author must have seen is either
  fixed inline (small and safe) or filed as an issue — never silently ignored.

## 6. Scope: review what ships, not just the diff

The diff is where a review starts, not where it ends.

- **Release / version-bump PRs** ship every change since the previous tag to npm.
  Review `git diff <previous tag>..HEAD` (`git tag --sort=-v:refname`), and check
  the release notes (often drafted as a PR comment) against that code: every
  feature they name exists and works as described, the `trust_level` fencing is
  intact, and the known-issues list is complete. A bump-only diff is never
  "nothing to review".
- **A changed public API, README, or dependency range** puts its callers,
  `examples/`, and docs in scope. Grep for them; stale ones are findings.
- **A changed control** puts its other completion paths in scope (invariant 1):
  find every path that reaches the same outcome and check that each one enforces it.

## 7. Rigor: how deep the review goes

A local review and the automated one must reach the same findings. Shallow
approvals are the failure mode this section exists to prevent.

- Read every changed file **in full**, plus the callers and callees a finding
  depends on, not just the hunks.
- Cover each dimension separately (security + bypass tests, correctness and edge
  cases, DX + docs truthfulness, honesty fencing + PR text). Parallel sub-agents
  are the expected way to do it.
- Verify before reporting, and label each finding **CONFIRMED** (traced end to end)
  or **PLAUSIBLE** (strong evidence, one named step unproven). Drop a finding
  only when you can disprove it, not because you're unsure. A labelled PLAUSIBLE
  finding costs the author a minute; a missed bug costs a release.
- State the coverage: the scope (`base..head` or `tag..HEAD`), the files read in
  full, and the dimensions checked. An approval without stated coverage is not an
  approval.

## 8. Size: one ticket per pull request (blocking)

A pull request past **400 changed lines or 15 files** (docs, `specs/` and lockfiles not counted) is
too big to review in one sitting unless the work was broken down first. The `pr-scope` check
(`ci/pr-scope/check.mjs`) enforces the size mechanically; the review checks that the breakdown is real:

- The PR delivers **one** ticket of a plan: a sub-issue of an `epic` issue that has several (the
  `to-tickets` skill's output, or the issue agent's split brief), or one task of a `specs/NNN-name/tasks.md`.
- The plan carries a design — what is stored and where, the interfaces between the tickets, each
  security control and its bypass test (the `to-spec` and `codebase-design` skills) — and the PR
  follows it. A decision the plan doesn't make, taken silently inside the PR, is a finding.
- The PR stays inside its ticket: work belonging to another ticket of the same plan is scope creep.
- **A second patch on one root cause needs a design first, at any size.** A fix PR that patches the
  same root cause as another open fix PR — the same missing piece behind a different symptom — with
  no design note or `epic` behind either, is **⛔ Needs changes**: ask for one design that covers both
  symptoms (an `epic` with its tickets, or a design note in `specs/`), then one PR per ticket.
  Name the other PR in the finding. The `scope:approved` label doesn't waive this.

A big PR with no plan, or one that bundles several tickets, is **⛔ Needs changes**: ask the author to
write the plan, split it, and resubmit one ticket per PR (CONTRIBUTING.md, "Big changes"). The
`scope:approved` label is a maintainer's call that it truly can't be split; don't flag size on a PR
that carries it, but do still flag a missing design.

## Output contract (automated review)

Rigor and readability are separate jobs: be as thorough as §7 asks, then write
the result so a busy person who did not write the code understands it in one
read. Long, jargon-heavy reviews get skimmed, and a skimmed review misses the one
finding that mattered.

**Visible part (what a person reads), at most ~200 words:**

1. `## Claude review`, then one of two verdicts in plain words: **✅ Ready to merge**
   or **⛔ Needs changes**. There is no third one: a PR with only notes is ✅.
2. One or two sentences: what the PR does and whether it is safe to merge.
3. **Fix before merging** (only for ⛔, at most 3 items), and only what blocks: §1–§4,
   §8, a correctness bug, or a release or README claim the code does not back (§6). For
   each: what is wrong, why it matters (an everyday example), and what to do, in one
   sentence each.
4. **Worth a look** (optional, **full review only**: the first one, or after the PR is
   marked ready again): at most 3 one-line notes. They are not tasks: the PR's owner (its
   author; for an agent PR, whoever added the `agent` label) decides, no fix is expected,
   and none asks for a re-review.
5. On a follow-up review, one line first: "Since the last review: N fixed, M still open".
   A follow-up checks only the earlier ⛔ items and blocking problems in the new commits;
   it adds no new notes.

**Summary only.** No inline comments: every finding is in the summary. On this repo a
thread on a line is mandatory work before merge, so a note there turns into a task.

**Maintainer-only items.** Something blocking that only a maintainer can do (a repo
setting, a secret, a release step, a bug outside this PR) is not put on the author: the
review files a `follow-up` issue for it (after searching for an open one on the same
thing) and links it in Details. The PR's verdict doesn't wait on it.

Above the details: no file paths, line numbers, invariant numbers, rubric codes or
bare issue numbers. Name the thing instead ("the payment page"). Don't list what
passed.

**Details (collapsed `<details>` block, for the author):** every finding with its
`file:line`, the invariant or principle it maps to, CONFIRMED or PLAUSIBLE, and the
evidence; then the coverage line from §7.

Findings that map to §1–§4 or §8, a correctness bug, or a release or README claim the code
does not back (§6) are ⛔ Needs changes. Everything else, §5 included, is at most a Worth a
look note on the first review, or left out.
