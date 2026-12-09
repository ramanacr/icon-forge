# M2 moderated usability study kit

Closes the Phase 3 / M2 exit in `icon-platform-engineering/implementation/ROADMAP.md`: "usability scenario empty project → 5 icons → SVG/sprite export without docs (5 of 6 test participants)", together with the PRD §success-metric wording "median ≤ 15 min" (`PRD.md`, "New user can create/import 5 icons and export … without reading technical documentation (≥ 5 of 6 moderated test participants, median ≤ 15 min)").

Needs: one facilitator, one note-taker (can be the same person for a first pass, but then record the session), six participants, about 45 minutes per session. Total effort: about one working day for the sessions plus one hour to score.

## Pass criteria (both must hold)

| Criterion | Rule |
| --- | --- |
| Completion | At least **5 of 6** participants complete the scenario (T1 to T5 below) **without documentation and without a level 2 or 3 hint** |
| Time | The **median** time to complete T1 to T5 over all six participants is **at most 15 minutes**. A participant who does not complete is counted at the 20-minute cap |

A participant has "completed" only if the export verification in T5 passes. Participants may use whatever is on screen (tooltips, command palette, disabled-control reasons). They may not open `README.md`, `docs/`, the User Guide, or search the web for IconForge help.

## Before the first session (facilitator)

1. Build and serve the current release candidate. Use `localhost` or HTTPS (the service worker and storage need a secure context).
   ```bash
   pnpm install --frozen-lockfile
   pnpm --filter @iconforge/cli build && pnpm --filter @iconforge/web build
   node deploy/web/serve.mjs dist/web/browser 4200      # http://127.0.0.1:4200
   ```
   Or run the container: `docker build -f deploy/web/Dockerfile -t iconforge-web . && docker run --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -p 8080:8080 iconforge-web`.
2. Write down the commit (`git rev-parse HEAD`) and the browser and OS used. Use a desktop or laptop with a mouse or trackpad and a keyboard. Chrome, Edge or Firefox is fine; use the same one for every participant.
3. Give each participant a **fresh browser profile or a private window** with no stored IconForge projects, and an empty Downloads folder. Close README, docs and any dev tools tabs.
4. Prepare the screen and audio recording (with consent) and a visible clock or stopwatch.
5. Make sure the participants are not on the project team and have not seen IconForge before. Aim for the intended users: product or UI designers and front-end developers who maintain an icon set. Record role and experience, not names (use P1 to P6).

## Consent text (read aloud, then ask for a signature or a recorded "yes")

> Thank you for helping. We are testing a web tool called IconForge, not you. There are no wrong answers; if something is confusing, that is a problem with the tool and it is useful for us to know.
> The session takes about 45 minutes. I will give you one task and ask you to think aloud as you work. I will not be able to help you with how to use the tool, but I may ask what you are thinking.
> With your permission, we will record your screen and voice. The recording is used only by the project team to improve the tool, is stored without your name (you are identified as P1 to P6), and is deleted after the study report is written. IconForge itself sends nothing from your computer; everything you make stays in your browser until you download it.
> You can stop at any time, for any reason, without giving a reason and without any consequence. You can ask us to delete your recording and notes afterwards.
> Do you agree to take part? Do you agree to be recorded?

If your organisation requires a formal consent form or ethics review, use it in place of this text and keep the same content.

## Participant script

Opening (3 min): welcome, consent, ask the background questions (role, how often they work with SVG icons, tools used today). Do not demo IconForge.

Hand over the scenario card (read it aloud too):

> You maintain the icons for a small web app and have to start a new set from scratch. In IconForge, create a new project, make **five icons** (they can be simple: for example a home, a gear, a heart, a star and a bell, built from shapes or taken from the starter library and modified), and then **export them as SVG files and as one SVG sprite**. Tell me when you believe you are finished.

Start the clock when the participant first sees the home screen and has read the card. Stop it when they say they are finished, or at the 20-minute cap. Ask them to think aloud. Stay quiet; if they are silent for 20 seconds ask "what are you looking for?".

### Tasks and success definitions

| Task | What the participant must do | Observable success |
| --- | --- | --- |
| T1 Start | Start an empty project (Build from shapes, or Pick & modify) | An editor with a project is open |
| T2 Make icons | End with five icons in the set | Set overview or icon list shows five icons, each with at least one shape |
| T3 Edit | Make at least one change to an icon (move, resize, recolour, stroke, undo) | One undoable edit is visible. Not needed for the pass if all five icons come from the starter library unchanged, but record whether it was attempted |
| T4 Name | Optional: give an icon a meaningful name | Record only |
| T5 Export | Export SVG files and the SVG sprite (Export… wizard, or the sidebar Export SVG and Download sprite buttons) | Verified by the facilitator after the session (below) |

Verification of T5 (facilitator, after the participant stops): in the Downloads folder find the SVG ZIP and the sprite (or sprite ZIP). Unzip. Pass only if the SVG package has 5 `.svg` files (not counting `manifest.json` or usage page) and `sprite.svg` contains 5 `<symbol` elements. Record in the sheet if the participant believed they were finished but the export was wrong (that counts as not completed).

### Hint policy

Hints are rated; the highest level used is recorded. Do not offer hints unprompted.

| Level | Example | Counts as completion without help? |
| --- | --- | --- |
| 0 | none | yes |
| 1 | Restating the task, or "what do you see on screen that might help?" | yes |
| 2 | Pointing at an area ("look at the top bar") | no |
| 3 | Naming the control or doing it for them | no |

Opening documentation, or asking the facilitator how a control works, counts as level 2.

### Debrief (5 to 10 min, after the task)

1. Ask for a rating: "Overall, how easy was it?" 1 (very hard) to 5 (very easy).
2. What was most confusing? What worked well? What would you expect to find that you did not?
3. Did you understand the "Saved in browser only" chip and what protects your work? (Record the answer.)
4. Optional stretch (not part of the pass criteria): "Now export a PNG and an ICO", to learn whether the PRD's wider claim (SVG, ICO and font) holds. Record separately.

## Observer notes (one per participant)

```
Participant: P_    Date: ____    Commit: ________    Browser/OS: ____________    Facilitator/note-taker: ________
Background (role, SVG icon frequency, tools): _________________________________________
Consent given: [ ] participation  [ ] recording

Timeline (clock time since start, what they did, what they said):
mm:ss  Event / quote / error / hesitation
-----  --------------------------------------------------------
-----  --------------------------------------------------------

Where they first looked for "new project": ____    First wrong turn: ____
Errors or dead ends (screen, what happened, recovered? Y/N): ______________________
Moments of confusion over disabled controls, the save chip, export wizard wording: ____
Hints given (time, level, text): ____
Documentation opened? [ ] no  [ ] yes (time: ____)
Notable quotes: ____
Severity of each issue (1 cosmetic, 2 slows them, 3 blocks, 4 data loss risk): ____
```

## Scoring sheet

Copy this table into a results file. One row per participant. Time is from scenario start to "I'm done" (or 20:00 for did-not-complete).

| Participant | Role | T1 | T2 | T5 verified (5 SVG + 5 symbols) | Max hint level | Docs opened | Completed without help (T5 pass and hint ≤ 1 and no docs) | Time (mm:ss) | Ease 1 to 5 | Top issues |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | | | | | | | | | | |
| P2 | | | | | | | | | | |
| P3 | | | | | | | | | | |
| P4 | | | | | | | | | | |
| P5 | | | | | | | | | | |
| P6 | | | | | | | | | | |

Computation:

- Completed count = number of "Completed without help" = yes. **Pass if ≥ 5.**
- Median time = middle of the six times sorted ascending (average of the 3rd and 4th). Non-completers count as 20:00. **Pass if ≤ 15:00.**
- Overall verdict: **PASS** only if both pass. If either fails, M2 stays open: list severity 3 and 4 issues as work items, fix, and re-run with six fresh participants (reusing participants biases the result).

## Recording the result

1. Save the filled sheet, the observer notes with names removed, and the issue list under `docs/human-verification/results/usability-<date>.md`. Do not commit recordings.
2. In `docs/IMPLEMENTATION_STATUS.md`, add a dated section "M2 usability study (YYYY-MM-DD)" with: commit tested, browser and OS, participant count and roles, the completed count (x of 6), the median time, the verdict, the top five issues and the link to the results file.
3. On PASS: in the summary at the top of `IMPLEMENTATION_STATUS.md` remove "moderated usability study" from the remaining items and note the date. In `docs/BLOCKERS.md` add a resolved row for the study (see how B-04 is written) and tick the entry in `docs/REMAINING_WORK_PLAN.md` if listed. On FAIL: record the numbers and the issues, and leave the item open.
