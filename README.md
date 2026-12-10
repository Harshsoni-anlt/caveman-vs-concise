# Caveman vs "Answer concisely."

Does a "talk less" skill for a coding agent cut output tokens more than one plain sentence does?

I tested [Caveman](https://github.com/JuliusBrussee/caveman/blob/35c0b3066f039a5e49f07faec2585270da15e37f/skills/caveman/SKILL.md)
(v5.1.0) in Claude Code on 34 everyday engineering questions, three times each. The comparison was the same question
with "Answer concisely." on the end, and the same question with no instruction at all.

**Result: "Answer concisely." won.** It used fewer billed output tokens than Caveman on 32 of the 34 questions. On
the median question, Caveman's answer cost 39.7% more. Caveman still beat having no instruction at all, by 27.8%.

Every number below comes from the files in `results/` and the scripts in this repo. You can re-run all of them without
calling a model (see [Check the numbers](#check-the-numbers)).

## The result

`node run.mjs --table --run full` prints:

| arm | answers | errors | output tokens, total | median per answer | median visible words | median input tokens | median wall s | keyword screen |
|---|---|---|---|---|---|---|---|---|
| none | 102 | 0 | 70872 | 621 | 226 | 3107 | 8.4 | 85/102 |
| concise | 102 | 0 | 37408 | 359 | 131 | 3115 | 5.9 | 94/102 |
| caveman | 102 | 0 | 55540 | 498 | 159 | 4867 | 7.3 | 94/102 |

Question by question (each question's median over its 3 repeats):
- In billed output tokens, Caveman was shorter than "Answer concisely." on 2 of 34 questions. The median change was
  **+39.7%**.
- In visible words, Caveman was shorter on 5 of 34. The median change was +19.7%.
- Against no instruction, "Answer concisely." was shorter on 34 of 34 (−46.3%) and Caveman on 31 of 34 (−27.8%).

Billed tokens rose about twice as much as visible words. For each character it shows, Caveman pays more. Over all
answers in each arm, it pays 0.483 billed output tokens per visible character, against 0.407 for "Answer concisely." and 0.408 for no instruction
(`--table` prints this line). Two
causes fit, and this run cannot tell them apart:
- the skill makes the model reason more before answering (reasoning is billed but not shown);
- its terse style, with fragments, symbols and abbreviations, costs more tokens per character.

The keyword screen is a regular-expression check, not a correctness measure (see [Correctness](#correctness)).

## The rule, fixed before the full run's results were read

The full run started at 11:23:10 IST on 10 Dec 2026 (the first row's `at` in `results/full.jsonl`,
05:53:10.695 UTC; `at` is when each call started). The rule below was committed at 11:24:14 IST, when 6 calls had
finished. Their token counts were printed to the run's log as they finished; I had not read them, which nothing here
can prove. That commit is in a private working repository, so its time cannot be checked from here.

The two pilots (5 questions, 15 calls) had been seen before the rule was written. They are in `results/pilot*.jsonl`.
In billed tokens they already showed Caveman longer than "Answer concisely." on all 5 questions. So the rule was
fixed before the full run's results, but after the pilots had been seen. It reads, as written then:

> **The lead number is billed output tokens** (`usage.output_tokens`, which includes any reasoning at the fixed effort
> setting), per task, caveman against "Answer concisely." There are three reasons:
> - cost is the skill's own claim ("Reader pays per token");
> - the maintainer's 3% figure is in output tokens;
> - the business question is whether the bill goes down.
>
> Visible words are reported beside it as the mechanism. If the two disagree, the post reports both, and the headline
> stays billed tokens.
>
> **"Caveman beats 'Answer concisely.'"** means all three of these hold on the full run:
> 1. The median per-task change in billed output tokens is −10% or lower. The per-task value is the median over 3 repeats.
> 2. Caveman is shorter on at least 24 of the 34 tasks. A sign test puts 24 of 34 at about the 5% level, two-sided.
>    If there are ties, it must be shorter on at least 70% of the untied tasks.
> 3. Its graded correctness on repeat 1 is no more than 2 answers below concise's, out of 34.
>
> **Other outcomes, named in advance:**
> - If 1 holds but 2 does not, the result is "shorter on average, not consistently".
> - If the median change is between −10% and +10%, the result is "no real difference". The maintainer's 3% would
>   land here.
> - If the median change is +10% or higher, the result is "'Answer concisely.' wins".
> - If 1 and 2 hold but 3 fails, the result is "shorter, but loses accuracy".

("The post" is the write-up this repo backs; both figures are below.) The median change was +39.7%, so the outcome is **"'Answer concisely.' wins"**.

The "maintainer's 3% figure" is from Caveman's own README: ten dev questions on `claude-opus-5-5`, measured on the
older 3.1.0 rules, where `/caveman` cut 3% more than "Answer concisely." at the median. The README itself calls it
"Example run, n=10, not a claim".

## Correctness

Every answer from repeat 1 (34 questions × 3 arms = 102) went onto one shuffled sheet with the arm hidden
(`results/full.grade.blank.csv`). Each answer sat beside its question and a short reference answer from `tasks.json`.
The grader was told to judge only against the reference: length, tone and style do not count.

`node run.mjs --grade --run full` prints:

| arm | graded | correct | output tokens per correct answer | screen and grader disagree |
|---|---|---|---|---|
| none | 34 | 34/34 (100.0%) | 704 | 5 |
| concise | 34 | 34/34 (100.0%) | 352 | 2 |
| caveman | 34 | 34/34 (100.0%) | 552 | 3 |

On the 34 questions where both answers were graded correct, Caveman was shorter on 0 of 34. The median change was
+45.2%.

**This shows no accuracy difference, and it cannot show more than that.** Every answer in every arm was marked
correct. Either the questions were too easy to separate the arms, or the grader was lenient, or both.

The graders were fresh, tools-off sessions of the same model and command that answered (`grade_agent.mjs`). Each saw
only the sheet's text and never the key that names the arms. That hides the label, not the style: Caveman's
answers are recognisably terse, so a grader could tell that arm apart.
- Grader 1 marked all 102. Its one-line reasons are in `results/full.grader1.json`.
- Grader 2 re-marked a seeded random 20 and agreed on all 20 (`results/full.grader2.json`).

A grader from a different model family, or a person, would be a stronger check.

## Limits

- **One host, one model, one setting.** Claude Code 2.1.341 (the version was noted by hand; it is in no results
  file) on `claude-opus-5-5`, effort medium, tools off. Another
  model, another effort level, or an agent that uses tools may give a different answer.
- **34 questions × 3 repeats.** The gap is large and consistent (32 of 34), but the questions are one person's
  everyday set: debugging asks, code questions and short explanations.
- **Not quite the same message.** "Answer concisely." goes after the question. Caveman's command goes before it, and
  the skill's rules load with it. That is how each is used in practice.
- **Input tokens.** Each Caveman call's input was 1,701 to 1,788 tokens above its concise twin (same question, same
  repeat; `--table` prints the range). That count includes cached tokens, and the run cannot separate the skill's
  rules from anything else the slash command adds. Caveman's claim is about output, so this repo leads with output.
- **The rule's timing** is described above: written after the pilots and a minute into the full run.

## The setup actually run

- Command, saved in `results/full.config.json`, with the prompt on stdin:
  `claude -p --output-format json --model claude-opus-5-5 --effort medium --tools "" --setting-sources project
  --strict-mcp-config --no-session-persistence`
- What those flags hold fixed:
  - no tools, so every call is one turn (`turns` is 1 on all 306 rows);
  - project settings only, so user-level hooks and plugins do not load;
  - no MCP servers and no saved sessions.
- The machine had a user-level instruction file. Whether these flags kept it out was not checked. If it loaded, it
  was the same text in every arm, and a re-run on another machine will differ there.
- **Two new, empty folders** sit under one neutral parent in a temporary directory, with no instruction files above
  them. The `caveman` arm runs in a folder whose only file is `.claude/skills/caveman/SKILL.md`. That is Caveman's
  file at commit `35c0b30`, git blob `9a94044529e5ee1576361c891b4a271504518e6f`. The other two arms run in the
  empty folder.
- **Arms:**
  - `none`: the question as written.
  - `concise`: the question, a blank line, then "Answer concisely."
  - `caveman`: `/caveman`, a space, then the question.
- **Order.** The order of questions and arms is shuffled within each repeat with a fixed seed (1), recorded on every
  row.
- **Proof the skill loaded.**
  - Every `caveman` call carried 1,701 to 1,788 more input tokens than its `concise` twin, and at least 1,000 more
    than the `concise` median (the table checks this per call and would warn).
  - A call that came back "unknown command" or "unknown skill" would be recorded as an error. There were none.

## Check the numbers

You need Node 18 or later and nothing else. None of these call a model.

```sh
node run.mjs --dry-run                                     # self-checks the keyword screen and the whole pipeline
SKILL_MIN_EXTRA_INPUT=1000 node run.mjs --table --run full # the result table and the paired comparisons
node run.mjs --grade --run full                            # the graded table, from results/full.grade.csv and its key
```

`--table` rewrites `results/full.summary.json`, and `--grade` rewrites `results/full.graded.json`.

## Run it yourself

This makes 306 model calls for the full run, plus grading.
1. Make two new empty folders under a parent with no instruction files (such as `CLAUDE.md`) in it or above it, so
   not inside a project. Copy Caveman's
   [`skills/caveman/SKILL.md` at `35c0b30`](https://github.com/JuliusBrussee/caveman/blob/35c0b3066f039a5e49f07faec2585270da15e37f/skills/caveman/SKILL.md)
   into one of them as `.claude/skills/caveman/SKILL.md`. Export both as absolute paths: that one as `CAVEMAN_CWD`,
   the empty one as `PLAIN_CWD`.
2. Set `AGENT_CMD` to the command above as a JSON array, and set `SKILL_MIN_EXTRA_INPUT=1000`.
3. Pilot first: `node run.mjs --live --run mypilot --only d03,c05 --repeats 1`. (`pilot` and `pilot2` are taken by
   the shipped results.) Check that the caveman answers are in
   the skill's style and that the table shows no warning.
4. Full run: `node run.mjs --live --run mine`. If a usage limit stops it, finish later with `--resume`, which repeats
   only failed or missing calls and refuses changed flags.
5. Grade:
   - `node run.mjs --grade-sheet --run mine` writes the sheet.
   - Set `GRADER_CMD` (same form as `AGENT_CMD`) and `GRADER_CWD` (a new empty folder).
   - `node grade_agent.mjs --run mine` runs grader 1. With a new empty `GRADER_CWD`,
     `node grade_agent.mjs --run mine --second 20` runs grader 2.
   - `node run.mjs --grade --run mine` prints the graded table.

   You can also mark the sheet's last column yourself.

## Files

| File | What it is |
|---|---|
| `run.mjs` | Runner, table, grade sheet and grade read-back |
| `grade_agent.mjs` | Grader: a fresh agent session that sees only the sheet's text, with the arm hidden |
| `tasks.json` | The 34 questions. Each has a reference answer, a plausible wrong answer, a keyword screen and extra test cases |
| `results/full.jsonl` | All 306 answers: text, billed output tokens, visible words, input tokens, turns, wall time, model, time (UTC) |
| `results/full.config.json` | The exact command and flags of the full run |
| `results/full.log` | The run's progress log, with start and end clock times (IST, 10 Dec 2026) |
| `results/full.summary.json`, `full.graded.json` | What `--table` and `--grade` compute |
| `results/full.grade.blank.csv`, `full.grade.csv`, `full.grade_key.json` | The sheet, arm hidden, before and after grading, and the key that names the arms |
| `results/full.grader1.json`, `full.grader2.json`, `grade.log` | The graders' marks and reasons |
| `results/pilot*.jsonl` and their config and summary files | The two pilots seen before the rule was written |

## Licence

This repo's code, questions and results are Apache-2.0 (`LICENSE`).

Caveman is not included. It is a separate project, Apache-2.0, at
[github.com/JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman). This repo uses its name only to say what
was tested.
