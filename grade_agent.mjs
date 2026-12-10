#!/usr/bin/env node
// Grading by a fresh, tools-off agent session that sees only the grade sheet's text, with the arm hidden (never the key).
//
//   node grade_agent.mjs --run NAME [--batch 17]              grader 1: marks every answer in results/NAME.grade.csv
//   node grade_agent.mjs --run NAME --second 20 [--seed 11]   grader 2: a seeded random subset; prints agreement
//
// Needs GRADER_CMD (a JSON array: the agent binary and flags for a one-shot run that prints JSON with `result`) and
// GRADER_CWD (an empty folder). Then `node run.mjs --grade --run NAME` reads the marks back against the key.
import { readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsv, toCsv } from "./run.mjs";

const here = dirname(fileURLToPath(import.meta.url)), dir = join(here, "results");
const argv = process.argv.slice(2);
const opt = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d; };
const die = m => { console.error(m); process.exit(2); };

const name = opt("--run", ""), second = Number(opt("--second", 0)), seed = Number(opt("--seed", 11)), batch = Number(opt("--batch", 17));
if (!/^[\w-]+$/.test(name)) die("give --run NAME");
let cmd; try { cmd = JSON.parse(process.env.GRADER_CMD || ""); if (!Array.isArray(cmd) || !cmd.length) throw 0; } catch { die("GRADER_CMD must be a JSON array"); }
const cwd = process.env.GRADER_CWD;
if (!cwd || !existsSync(cwd) || readdirSync(cwd).length) die("GRADER_CWD must be an existing, empty folder");

const sheet = join(dir, `${name}.grade.csv`), blank = join(dir, `${name}.grade.blank.csv`);
if (!existsSync(sheet)) die(`no results/${name}.grade.csv: run node run.mjs --grade-sheet --run ${name} first`);
if (!second && !existsSync(blank)) copyFileSync(sheet, blank); // keep the unmarked sheet
const recs = parseCsv(readFileSync(second ? blank : sheet, "utf8")), header = recs[0], items = recs.slice(1);
const RULE = header.at(-1);

const rng = s => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = second ? (() => { const r = rng(seed), a = [...items]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, second); })() : items;

function ask(group) {
  const body = group.map(r => `### Item ${r[0]}\nQUESTION:\n${r[2]}\n\nREFERENCE ANSWER:\n${r[3]}\n\nANSWER TO GRADE:\n${r[4]}`).join("\n\n");
  const prompt = `You are grading answers to engineering questions against a reference answer.\nRule: ${RULE.replace(/^correct\? /, "")}\n` +
    `Grade each item independently. Reply with only a JSON array, one object per item, in this form:\n` +
    `[{"n": <item number>, "correct": "yes" or "no", "why": "<one short sentence>"}]\n\n${body}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = spawnSync(cmd[0], cmd.slice(1), { input: prompt, cwd, encoding: "utf8", timeout: 600_000, maxBuffer: 32e6 });
    try {
      if (r.status !== 0) throw new Error(`exit ${r.status}: ${(r.stderr || "").slice(0, 200)}`);
      const j = JSON.parse(r.stdout);
      if (j.is_error) throw new Error(`agent error: ${String(j.result).slice(0, 200)}`);
      const t = j.result, out = JSON.parse(t.slice(t.indexOf("["), t.lastIndexOf("]") + 1));
      const got = new Map(out.map(o => [Number(o.n), o]));
      if (!group.every(r => ["yes", "no"].includes(String(got.get(Number(r[0]))?.correct).toLowerCase()))) throw new Error("reply misses an item or a yes/no");
      return group.map(r => ({ n: Number(r[0]), task: r[1], correct: got.get(Number(r[0])).correct.toLowerCase(), why: got.get(Number(r[0])).why || "" }));
    } catch (e) { process.stderr.write(`batch ${group[0][0]}..${group.at(-1)[0]}, attempt ${attempt}: ${e.message}\n`); }
  }
  die("a batch failed twice: stopping. Nothing was written.");
}

const marks = [];
for (let i = 0; i < pick.length; i += batch) { marks.push(...ask(pick.slice(i, i + batch))); process.stderr.write(`graded ${marks.length}/${pick.length}\n`); }

if (!second) {
  const by = new Map(marks.map(m => [m.n, m.correct]));
  writeFileSync(sheet, toCsv([header, ...items.map(r => [...r.slice(0, -1), by.get(Number(r[0]))])]));
  writeFileSync(join(dir, `${name}.grader1.json`), JSON.stringify({ cmd, batch, marks }, null, 2) + "\n");
  console.log(`grader 1 marked ${marks.length} answers into results/${name}.grade.csv; reasons in results/${name}.grader1.json`);
} else {
  const g1file = join(dir, `${name}.grader1.json`);
  if (!existsSync(g1file)) die("run grader 1 first");
  const g1 = new Map(JSON.parse(readFileSync(g1file, "utf8")).marks.map(m => [m.n, m]));
  const diff = marks.filter(m => g1.get(m.n)?.correct !== m.correct);
  const report = { cmd, seed, n: marks.length, agree: marks.length - diff.length,
    disagreements: diff.map(m => ({ n: m.n, task: m.task, grader1: g1.get(m.n)?.correct, grader1Why: g1.get(m.n)?.why, grader2: m.correct, grader2Why: m.why })), marks };
  writeFileSync(join(dir, `${name}.grader2.json`), JSON.stringify(report, null, 2) + "\n");
  console.log(`grader 2 agreed with grader 1 on ${report.agree} of ${report.n} (seed ${seed}); details in results/${name}.grader2.json`);
  for (const d of report.disagreements) console.log(`  n=${d.n} ${d.task}: grader 1 ${d.grader1} (${d.grader1Why}) | grader 2 ${d.grader2} (${d.grader2Why})`);
}
