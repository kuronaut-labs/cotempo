# Wave plan: build the redesign from the mockups

The source is the canvas https://claude.ai/artifact/A5Ps3VRsWWnrdWwCzxW6dm, with five artboards: `Main` (Today, desktop), `TodayPhone`, `Week`, `Approvals` and `Reports`. It was made on 2026-11-12 against `9f53d30`. Line numbers below are from `9f53d30`, so treat them as hints and re-check before acting.

**Already done in the code, so not planned again:**
- Smart start time: `src/lib/entryDefaults.ts` `defaultStart`, fed by `lastEndByWorker` in `today.tsx`.
- Drag across the strip to pre-fill an entry: `MiniStrip` `onRangeSelect`, wired up around `today.tsx:264`.
- Searchable job picker: `src/components/jobPicker.tsx`.
- Phone layout floor: commit `48ba9b8`.
- Bulk approve service and fn: `approveWeeksBulk` in `approvals.ts:350` and `approveWeeksBulkFn`.
- Flag count per waiting week: `PendingWeek.flagCount` in `approvals.ts:75`.
- Recent jobs: `getRecentJobs` in `intervals.ts:438`.
- Weekly target: `orgSettings.defaultWeeklyTargetHours`.
- Previous-period totals for the "up $1,210" line: `prevRecon` in the reports loader.
- Own-week data: `getWeekForApproval` already lets workers view weeks in their own scope through `assertCanViewWorker`.
- "Effort" is already a user-facing word in `entityList.tsx` and `reconTable.tsx`, so it needs no vocabulary change.

## 1. Decisions, mockup source and tested helpers (S) [done 2026-11-26]

Every screen wave depends on the labels and on a few pure helpers. Settling the labels and testing the helpers first means the UI waves are mostly layout work and can be checked against known numbers.

- **Settle the new labels (owner's decision).** The labels are "Send back", "Sent back" (for Rejected) and "Worth a look". `DESIGN.md` principle 7 and ticket #29 lock the UI vocabulary, so either update #29 or keep "Reject" and "Rejected". ⚠ Risk: visible copy.
  - **Decided 2026-11-26:** keep "Reject" and "Rejected", and #29 stays unchanged. "Worth a look" isn't adopted, so later waves keep the current flag heading. The mockups' "Send back" copy is not to be built.
- **Move the mockups into the repo (added by the planner).** Copy the five `.dc.html` files from the canvas into the repo, for example `design/mockups/`, so later waves can diff against them. `docs/` is protected, so it needs another folder.
- **`dayLanes` helper (new `src/lib/dayLanes.ts`).** It returns one row per worker plus the overlap bands where two or more entries run at once, built on `stripWindow`, `assignRows` and `hourTicks` from `src/lib/stripLayout.ts`. Unit tests cover the mockup's case (9:30–12:00 and 13:30–16:30) and a DST day.
- **`weekGrid` helper (new `src/lib/weekGrid.ts`).** It turns intervals into minutes per job per day, plus per-day On the clock, using `src/lib/week.ts` and `dayMath.ts` with `tz`. It never uses `Date` local-time methods (rule 6). Minutes are never rounded.
- **`flagSentence` helper (new `src/lib/flagSentence.ts`).** It turns a `Flag` plus its interval into a plain sentence, such as "Wednesday: API migration runs 17:10–21:40". The `src/lib/redFlags.ts` strings stay as they are because a contract test locks them. This also closes the review's open item "Red-flag details show raw ids" (`review-2026-10-25.md:73`).
- **New tokens.** Add the overlap card tint (`#fffaf2` on `#f3d9b8`) and the floating-button shadow to `src/styles/tokens.css`. Every other colour in the mockups is an existing token.

**Exit criterion:** `npm run check` is green with the three helpers unit-tested, the label decision is recorded, and the mockups are in the repo.

## 2. App shell: four-item nav and phone tabs (S) [done 2026-11-26]

Every later screen sits inside this shell, and the My week link needs to exist before its page does.

- **Top nav.** `src/routes/_app/route.tsx:22-46` has 8 links. It becomes Today, My week, Approvals and Reports. Clients, Projects, Team, Leave and Admin move into the account menu (`route.tsx:51`, the `<summary>` menu that already exists). ⚠ Risk: four destinations leave the top level, so people have to find them in the account menu.
- **Approvals is role-gated.** Approvals shows only for billing and admin, with the waiting count from `listPendingWeeksFn` as a badge. Operators submit their weeks from My week (wave 4).
- **`/week` route stub.** For now it redirects to `approvals?tab=mine`, so the link works before wave 4 builds the page.
- **Phone bottom tabs.** The mockup has Today, My week, Approvals and More, at 84px with 44px touch targets. More opens the same menu as the account menu.

**Exit criterion:** green gate. In the dev server as operator, billing and admin, at 1440px and 390px, every old destination can be reached in two clicks or fewer.

## 3. Today: totals, one timeline, entry list (L)

This is the screen people use every day, and wave 1's helpers make it verifiable.

- **Totals cards above the lanes.** On the clock, Effort, Overlap and This week against the target. Day totals come from `day.trioByWorker`, summed across the lanes the viewer can see. ⚠ Money (#5): operators get no Billable card, and their data never carries `cents`.
- **One timeline grid.** It replaces the per-worker `today-lane` panels (`today.tsx:216-290`) with a single grid: one row per worker from `dayLanes`, an overlap band at the top, a "now" line on today, and the hour axis. Dragging to select (`onRangeSelect`) must keep working on each row. ⚠ Risk: the collapsed "nothing logged" lanes go away and are replaced by a "For" option in the entry form.
- **One entry list.** `IntervalList` becomes a single list across workers, with a For chip ("You", "Scout · agent"), a Show filter (Everyone, Only me, Agents) and icon-only Edit and More actions with `aria-label`s. Keep the "Overlap" action that's there now.
- **One-row entry form.** Restyle `EntryForm` as Job, Start, End, For, Note, then Add entry. Keep the shared Zod schema and `applyServerError` (rule 8), and keep the existing More disclosure for duration.
- **Phone Today.** Totals in three cards, a mini timeline, "Continue from HH:MM" buttons built from `getRecentJobs` plus `lastEndByWorker`, entries as cards, and a floating Add entry button that opens the form as a sheet. ⚠ Risk: a new interaction pattern on phones.

**Exit criterion:** green gate, plus a browser check that matches `Main` and `TodayPhone` using the seed data. Add an entry, edit one, drag to pre-fill, and get a `SAME_JOB_OVERLAP` error shown on the field, all working at 1440px and 390px.

## 4. My week: grid and checks before submitting (M)

It needs wave 2's route and wave 1's `weekGrid`, and it has to land before wave 5 removes the My weeks tab from Approvals.

- **The page.** Build `/week` (replacing the stub) as a job × day grid from `weekGrid`, using intervals loaded through the existing `getWeekForApproval` for the signed-in worker. A checkbox adds the agents' rows. Clicking a cell opens Today on that date.
- **Checks.** Show the total against `defaultWeeklyTargetHours`, the week's flags as sentences from `flagSentence`, and a day under the usual length as an information note. These are hints and never block Submit.
- **Submit.** Submit week calls `submitWeekFn`. Show the status chip, and show `WEEK_LOCKED` and `INVALID_TRANSITION` errors as messages.
- **Earlier weeks.** List them from `listMyWeeksFn` with the status chip and `rejectedReason` plus the approver's name. This replaces the Approvals My weeks tab (`approvals.tsx:64-66`, `:194`).
- **"Copy last week's jobs" needs a decision.** No service backs it, and copying entries would create time nobody logged. The planner's view is to drop it, or to have it only pre-select those jobs in the Today job picker. ⚠ Risk if kept.

**Exit criterion:** green gate. A browser check shows that an operator can review and submit a seeded week, and the week then shows as Submitted in Approvals for billing.

## 5. Approvals in two panes (M)

It depends on wave 4 so operators no longer need this page, and on `flagSentence`.

- **Layout.** The waiting list sits on the left (restyled `ApprovalsQueue`), each item showing name, week, effort and either a "N to check" or a "No flags" chip from `flagCount`. The selected week shows on the right (restyled `ApproverView`). On phones the panes stack.
- **Week detail.** Billable, On the clock and Overlap, a bar per day split by job colour, the flags as sentences with an "Open entry" link, then the comment box with Send back and Approve week. A comment is required to send a week back, as now.
- **Bulk approve.** "Approve N weeks with no flags" sends only the weeks where `flagCount === 0` to `approveWeeksBulkFn`. Keep the existing message listing the weeks that failed (`approvals.tsx:154-162`). ⚠ Risk: approving several weeks in one click is a bigger visible action than now, and it should ask for confirmation.
- **Remove the My weeks tab.** ⚠ Risk: this removes a page; check that nothing still links to `approvals?tab=mine`.

**Exit criterion:** green gate. A browser check as billing covers approving one week, sending one back, and bulk-approving the unflagged ones. Operators can't reach the page.

## 6. Reports overview (M)

It's the least used screen and depends on nothing after wave 2, so it goes last among the screens.

- **Overview tab, the default for billing.** A one-sentence summary of the period, built from `reconciliation`, `prevRecon` and the pending count. Then four totals (Billable, On the clock, Effort with Overlap underneath, Weeks approved), bars by client, and a table by person. ⚠ Money (#5, #18): every amount comes from `moneyCents` over its whole grouping, rounded once, and billing and admin only.
- **Period buttons.** This week, Last week, This month, Last month and Custom, using the existing `PeriodSelector` (`src/components/periodSelector.tsx`) restyled as buttons.
- **Tabs.** Overview, By job, Allocations and Leave. The current sub-tabs are Totals, Daily, Trends, Leave and Allocations (`reports.tsx:45`, `:357-360`). Daily and Trends need a place, and the planner's suggestion is a section under Overview. That's a decision. ⚠ Risk: moved views.
- **Operator and Admin tabs.** "My time" and "Admin" keep their content and pick up the new card and table styles only.

**Exit criterion:** green gate. A browser check as billing matches the `Reports` artboard's structure using the seed data, and an operator's page has no money keys (`deepHasKey` style check in an integration test on the loader's fns, if one exists).

## 7. Cleanup and describing the result (S)

You only know what's dead once waves 3 to 6 stop using it.

- **Delete dead code** once nothing imports it: `DayMathChip` per lane, the collapsed-lane CSS, the My weeks tab code and the unused rules in `src/styles/global.css` (2,292 lines at `9f53d30`). ⚠ Risk: deletions, so check with grep that nothing still uses each one.
- **Update `/dev/components`** with the new pieces: totals card, timeline grid, floating button, bottom tabs and the two-pane layout.
- **Update `docs/DESIGN.md`** for the new primitives and tokens. `docs/**` is protected, so this needs the owner's OK, or the owner writes it.
- **Close the review's open item** "Red-flag details show raw ids" in `review-2026-10-25.md`.

**Exit criterion:** green gate, no unused exports or CSS selectors from the removed components, and DESIGN.md matches what the code ships.

**Dropped from the mockups:** the header search box. No cross-entity search service exists (`src/lib/search.ts` only filters the client and project lists), so it's a feature of its own.

**Not covered:** Clients, Projects, Team, Leave and Admin aren't in the mockups. They only move in the nav and keep their current design.

## Why this order

The label decision and the helpers come first because every screen wave depends on them. The helpers also carry the tricky time and overlap logic, which is easier to test in isolation than through the UI. The shell comes next because every screen sits inside it. Today is the most-used screen, so it comes early, while My week has to land before Approvals can drop its My weeks tab. Reports depends on nothing after the shell, which is why it can go last. Cleanup and DESIGN.md wait until the old code is really unused.

## What can slip

Waves 1 to 3 are the core. They give the new look, the simpler nav and the screen people use most. Wave 4 is close behind, because the nav promises a My week page. Wave 5 can wait, since the current approvals page works. Wave 6 can wait the longest. Wave 7 can't be skipped for good, or `global.css` keeps growing with dead rules.

Multi-tenancy phase 6 also touches the nav (organisation name) and the Settings page. If both run, do wave 2 first, then multi-tenancy can add the organisation name to the new shell.
