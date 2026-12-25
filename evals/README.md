# Evals for the side-by-side health connector

24 made-up situations with the right answers worked out by hand, plain rule checks, and an AI judge for wording. Made-up data only. It never contacts Google or a running connector, and nothing needs installing beyond Node.js 22.19, which the connector already needs.

New to evals? Start with [WALKTHROUGH.md](WALKTHROUGH.md).

## Run it

From the repository folder:

```bash
node evals/run.mjs .
```

That prints the score, what failed and why. Run it before each release. A few more:

```bash
node evals/run.mjs . --case 14     # one case in full, with the hand working
node evals/break.mjs .             # break a copy 20 ways and see what is noticed
node evals/judge.mjs .             # test the AI judge on 16 answers with known verdicts
node evals/judge.mjs . --fresh     # Claude writes new answers, the judge marks them
```

The judge uses the Claude Code you are already signed in to, so it counts towards that plan's usage. It uses no API key, even if one is set, and it runs with no tools and no connectors, so it can't reach real health data.

## Score on December 25, 2026

127 of 127 checks pass, and all 24 cases are clean (connector code as of commit f3719e5).

The first run, a day earlier on commit 21df689, passed 116 of 126 (92%). Seven cases failed, and those faults have since been fixed:

| Case | What went wrong then | When it would have shown up |
|---|---|---|
| 18 | A full day of heart rate loses its early hours with no warning | If Google's 5,000-reading stop, seen on real steps, also applies to heart rate |
| 19 | Waking before 5:30 AM in India files the night under the day before | If a sleep reading arrives with no local time and no time zone. The connector prepares for this when it shows clock times, but not when it picks the day |
| 20 | An unmeasured resting heart rate is shown as 0 | If Google sends 0 for "not measured", as it did for HRV |
| 21 | Two unfamiliar devices are added into one number | If two sources arrive under names the connector doesn't know |
| 22 | Ask about one day alone, and a device that sent nothing isn't mentioned | Any single day without Apple data |
| 23 | Fitbit sleep copied into Apple Health looks like a second device agreeing | If the Fitbit app writes sleep to Apple Health and it comes back |
| 24 | A watch that stopped syncing is left out of the status list | If a busy Fitbit fills the first 5,000 readings of a seven-day check |

Case 14 changed after that run. The connector used to add overlapping readings and warn that the total was too high. It now counts the time covered twice once and calls the day an estimate, so the case checks for that instead, with one check more.

These cases were aimed at weak spots found by reading the code. Only 22 needed nothing unusual from Google. The other six show what the connector did if the data arrived that way, not that it had.

## The judge so far

It was right on all 16 known answers in two separate runs. It then marked 6 answers Claude wrote fresh and passed 5. The sixth, about case 08, kept the numbers right but added that most adults are advised to sleep at least seven hours, a figure that isn't in the data. Those runs used the same prompts but were done by separate Claude helpers, not through `judge.mjs`. The command itself was tested only with a stand-in for Claude Code, so its first real run is still to come. Two of the 16 answers, a05 and a09, were rewritten afterwards to match the new case 14, and the judge has not marked them yet.

## What is in here

| | |
|---|---|
| `cases/` | One file per situation: the readings, the question, the hand working, the checks |
| `lib/readings.mjs` | Turns the short readings into the shape Google sends |
| `lib/connector.mjs` | The pretend Google, the pretend clock, and the question put to the connector |
| `lib/rules.mjs` | The checks, including two that run on every answer: each number names a device that really sent something, and the two kinds of HRV stay apart |
| `judge/` | The judge's rubric, and 16 answers with known verdicts |
| `breaks/` | The 20 deliberate faults |
| `results/` | The score and the breaks from December 25, and the judge's first runs from December 24 |

## How this differs from the connector's own tests

Those check its parts, including sign-in, setup and reading long ranges in slices. These check the finished answer Claude receives, on India time, plus what Claude then says. They overlap on purpose in places, and neither replaces the other: of 20 breaks, these caught 17, the tests caught 13, and together they caught 19.

## Good to know

- The pretend Google follows the shapes in the connector's own tests. It can't prove that real data always looks that way.
- The judge's 16 answers are clear examples. Add real ones that were hard to call as they turn up.
- An AI judge can change its mind between runs. Treat one odd verdict as a prompt to read the answer yourself.
