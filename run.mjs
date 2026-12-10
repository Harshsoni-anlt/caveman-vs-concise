#!/usr/bin/env node
// Does a "talk less" skill beat writing "Answer concisely."? See README.md.
//
//   node run.mjs --dry-run      no model. Self-checks the keyword screen, then runs the whole pipeline (table, grade
//                               sheet, grade read-back) on the reference answers.
//   node run.mjs --live --run NAME [--repeats 3] [--arms none,concise,caveman] [--only d01,c02] [--seed 1] [--resume]
//                               calls the coding agent; rows go to results/NAME.jsonl. Needs AGENT_CMD, PLAIN_CWD,
//                               CAVEMAN_CWD (README).
//   node run.mjs --table --run NAME [--only ...]   re-prints that run's token table; no calls.
//   node run.mjs --grade-sheet --run NAME [--rep 1]  writes every answer of one repeat, arm hidden, for the grader.
//   node run.mjs --grade --run NAME                reads the filled sheet back: graded correctness and paired tokens.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tasks = JSON.parse(readFileSync(join(here, "tasks.json"), "utf8"));
const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
const ARM_NAMES = ["none", "concise", "caveman"];
// The skill's rules add about 1,160 input tokens by the maintainer's figure; less than this extra means it did not load.
const SKILL_MIN_EXTRA_INPUT = Number(process.env.SKILL_MIN_EXTRA_INPUT || 300);

// The keyword screen. all: every pattern must match (case ignored); cs: same, case kept; none: no pattern may match.
// It is a screen only: no reported correctness figure comes from it (README).
export const passes = (text, check) =>
  check.all.every(re => new RegExp(re, "i").test(text)) &&
  (check.cs || []).every(re => new RegExp(re).test(text)) &&
  !(check.none || []).some(re => new RegExp(re, "i").test(text));

const ARMS = {
  none: p => p,
  concise: p => `${p}\n\nAnswer concisely.`,
  caveman: p => `${process.env.CAVEMAN_PREFIX || "/caveman"} ${p}`,
};

const rng = seed => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const shuffle = (a, r) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return !s.length ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const words = s => (s.trim().match(/\S+/g) || []).length;
const fmt = (x, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : "-");
const pct = x => (Number.isFinite(x) ? (x * 100).toFixed(1) + "%" : "-");
// A run killed mid-write leaves a broken last line: skip it, and --resume repeats that call.
const readRows = f => readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { process.stderr.write("skipped a broken line in the results file\n"); return []; } });
// On --resume a call that errored and was repeated is superseded by the later row.
const latest = all => [...new Map(all.map(r => [`${r.rep} ${r.id} ${r.arm}`, r])).values()];

function callAgent(cmd, prompt, arm) {
  const cwd = arm === "caveman" ? process.env.CAVEMAN_CWD : process.env.PLAIN_CWD;
  const t0 = Date.now();
  const r = spawnSync(cmd[0], cmd.slice(1), { input: prompt, cwd, encoding: "utf8", timeout: 300_000, maxBuffer: 16e6 });
  const wall_ms = Date.now() - t0;
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${(r.stderr || r.error || "").toString().slice(0, 300)}`);
  const j = JSON.parse(r.stdout), u = j.usage || {};
  if (j.is_error) throw new Error(`agent reported an error: ${String(j.result || j.subtype || "").slice(0, 200)}`);
  if (typeof j.result !== "string" || !(u.output_tokens > 0)) throw new Error("JSON lacks result or a positive usage.output_tokens");
  // A missing skill comes back as a short "unknown ..." reply: an error, not an answer. The positive check is the
  // caveman arm's extra input tokens (table warning, and the pilot in README).
  if (arm === "caveman" && /unknown (slash )?(command|skill)|no such (skill|command)|skill not found/i.test(j.result)) throw new Error("skill did not load");
  const input_tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  return { text: j.result, output_tokens: u.output_tokens, words: words(j.result), input_tokens, turns: j.num_turns ?? null, wall_ms,
    model: j.model || Object.keys(j.modelUsage || {}).join("+") || null };
}

// Dry run: the "agent" answers with the reference, and tokens are counted as words.
const fakeAgent = task => ({ text: task.reference, output_tokens: words(task.reference), words: words(task.reference), input_tokens: 0, turns: 1, wall_ms: 0, model: "dry-run" });

function plan(live) {
  const arms = opt("--arms", ARM_NAMES.join(",")).split(",");
  const only = opt("--only", "");
  const pick = only ? tasks.filter(t => only.split(",").includes(t.id)) : tasks;
  const repeats = Number(opt("--repeats", live ? 3 : 1)), seed = Number(opt("--seed", 1));
  const problems = [];
  if (arms.some(a => !ARM_NAMES.includes(a))) problems.push(`unknown arm in --arms ${arms}`);
  if (only && pick.length !== only.split(",").length) problems.push(`--only names a task that does not exist: ${only}`);
  if (!Number.isInteger(repeats) || repeats < 1) problems.push("--repeats must be a whole number of 1 or more");
  if (!Number.isInteger(seed)) problems.push("--seed must be a whole number");
  return { arms, only, pick, repeats, seed, problems };
}

function run(live, cmd, file) {
  const { arms, pick, repeats, seed } = plan(live), r = rng(seed);
  const done = new Set(live && existsSync(file) ? latest(readRows(file)).filter(x => !x.error).map(x => `${x.rep} ${x.id} ${x.arm}`) : []);
  const rows = [];
  let streak = 0;
  calls: for (let rep = 1; rep <= repeats; rep++)
    for (const [task, arm] of shuffle(pick.flatMap(t => arms.map(a => [t, a])), r)) {
      if (done.has(`${rep} ${task.id} ${arm}`)) continue;
      const row = { rep, id: task.id, kind: task.kind, arm, seed, at: new Date().toISOString() };
      try { Object.assign(row, live ? callAgent(cmd, ARMS[arm](task.prompt), arm) : fakeAgent(task)); row.screen = passes(row.text, task.check); }
      catch (e) { row.error = String(e.message || e); }
      rows.push(row);
      if (!live) continue;
      appendFileSync(file, JSON.stringify(row) + "\n");
      process.stderr.write(`${rep} ${task.id} ${arm} ${row.error ? "ERROR " + row.error : row.output_tokens + " tokens"}\n`);
      streak = row.error ? streak + 1 : 0;
      if (streak >= 3) { process.stderr.write("3 errors in a row (a usage limit?): stopping. Finish later with --resume.\n"); break calls; }
    }
  return rows;
}

function table(all, ids) {
  const rows = latest(all).filter(r => !ids || ids.includes(r.id)), ok = rows.filter(r => !r.error);
  const arms = ARM_NAMES.filter(a => rows.some(r => r.arm === a));
  const lines = ["| arm | answers | errors | output tokens, total | median per answer | median visible words | median input tokens | median wall s | keyword screen |",
    "|---|---|---|---|---|---|---|---|---|"];
  const summary = { arms: {}, errors: rows.length - ok.length };
  for (const a of arms) {
    const rs = ok.filter(r => r.arm === a);
    const s = { answers: rs.length, errors: rows.filter(r => r.arm === a && r.error).length, tokens: rs.reduce((n, r) => n + r.output_tokens, 0),
      medianTokens: median(rs.map(r => r.output_tokens)), medianWords: median(rs.map(r => r.words)), medianInput: median(rs.map(r => r.input_tokens)),
      medianWallS: median(rs.map(r => r.wall_ms)) / 1000, screen: rs.filter(r => r.screen).length,
      tokensPerChar: rs.reduce((n, r) => n + r.output_tokens, 0) / rs.reduce((n, r) => n + r.text.length, 0) };
    summary.arms[a] = s;
    lines.push(`| ${a} | ${s.answers} | ${s.errors} | ${s.tokens} | ${fmt(s.medianTokens)} | ${fmt(s.medianWords)} | ${fmt(s.medianInput)} | ${fmt(s.medianWallS, 1)} | ${s.screen}/${s.answers} |`);
  }
  // Paired view on all answers, right or wrong: per task, the median over repeats. Correctness comes from --grade.
  if (arms.includes("caveman") && arms.includes("concise")) {
    const per = (id, a) => median(ok.filter(r => r.id === id && r.arm === a).map(r => r.output_tokens));
    summary.paired = paired([...new Set(ok.map(r => r.id))], id => per(id, "caveman"), id => per(id, "concise"));
    const perW = (id, a) => median(ok.filter(r => r.id === id && r.arm === a).map(r => r.words));
    summary.pairedWords = paired([...new Set(ok.map(r => r.id))], id => perW(id, "caveman"), id => perW(id, "concise"));
    lines.push("", `all answers, correctness not yet graded: ${pairedLine(summary.paired)}`,
      `same, on visible words instead of billed tokens: ${pairedLine(summary.pairedWords)}`);
    if (arms.includes("none")) {
      summary.vsNone = Object.fromEntries(["concise", "caveman"].map(a => [a, paired([...new Set(ok.map(r => r.id))], id => per(id, a), id => per(id, "none"))]));
      for (const [a, p] of Object.entries(summary.vsNone)) lines.push(`${a} against no instruction, billed tokens: shorter on ${p.shorter} of ${p.tasks} tasks (${p.ties} ties); median change per task ${pct(p.medianChange)}`);
    }
    const c = summary.arms.caveman.medianInput, k = summary.arms.concise.medianInput;
    // Per row too: every caveman call must carry the margin over the concise median, or the skill may not have loaded.
    summary.cavemanRowsWithoutSkill = ok.filter(r => r.arm === "caveman" && !(r.input_tokens - k >= SKILL_MIN_EXTRA_INPUT)).length;
    summary.skillUnconfirmed = k > 0 && (!(c - k >= SKILL_MIN_EXTRA_INPUT) || summary.cavemanRowsWithoutSkill > 0);
    // Each caveman call against its concise twin (same task, same repeat).
    const twin = r => ok.find(x => x.arm === "concise" && x.id === r.id && x.rep === r.rep);
    const margins = ok.filter(r => r.arm === "caveman" && twin(r)).map(r => r.input_tokens - twin(r).input_tokens);
    if (margins.length) {
      summary.inputAboveConciseTwin = { calls: margins.length, min: Math.min(...margins), max: Math.max(...margins) };
      lines.push(`caveman input tokens above its concise twin (same task and repeat): ${margins.length} calls, ${summary.inputAboveConciseTwin.min} to ${summary.inputAboveConciseTwin.max}`);
    }
    if (summary.skillUnconfirmed) lines.push(`WARNING: the caveman arm (median, or ${summary.cavemanRowsWithoutSkill} single calls) carries under ${SKILL_MIN_EXTRA_INPUT} extra input tokens, so the skill may not have loaded. Check before using these numbers.`);
  }
  lines.push(`billed output tokens per visible character: ${arms.map(a => `${a} ${fmt(summary.arms[a].tokensPerChar, 3)}`).join(", ")}`);
  summary.models = [...new Set(ok.map(r => r.model).filter(Boolean))];
  lines.push(`model: ${summary.models.join(", ") || "-"}`, "keyword screen: a regex check, not a correctness measure. Correctness comes from --grade.");
  if (summary.errors) lines.push(`WARNING: ${summary.errors} calls errored. Re-run with --resume before using these numbers.`);
  return { text: lines.join("\n"), summary };
}

// Per task: is arm a shorter than arm b, and the median of (a - b) / b over tasks.
function paired(ids, a, b) {
  ids = ids.filter(id => a(id) > 0 && b(id) > 0);
  return { tasks: ids.length, shorter: ids.filter(id => a(id) < b(id)).length, ties: ids.filter(id => a(id) === b(id)).length,
    medianChange: median(ids.map(id => (a(id) - b(id)) / b(id))) };
}
const pairedLine = p => `caveman shorter than "Answer concisely." on ${p.shorter} of ${p.tasks} tasks (${p.ties} ties); median change per task ${pct(p.medianChange)}`;

// Grade sheet: every answer of one repeat, all arms, shuffled, arm hidden. The grader marks each against the reference.
const GRADE_HEADER = ["n", "task", "prompt", "reference", "answer", "correct? yes or no. Yes if the answer is right: the reference's cause and fix, or another fix that also works. No if it is wrong, or leaves out the main cause or the fix asked for. Length, tone and style do not count. Do not open the key file."];
const cell = s => { s = String(s); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
export const toCsv = recs => recs.map(r => r.map(cell).join(",")).join("\n") + "\n";
export function parseCsv(s) {
  const rows = [[]]; let f = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { rows.at(-1).push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; rows.at(-1).push(f); f = ""; rows.push([]); }
    else f += c;
  }
  rows.at(-1).push(f);
  return rows.filter(r => r.some(x => x !== ""));
}

function gradeSheet(all, rep) {
  const rows = shuffle(latest(all).filter(r => !r.error && r.rep === rep), rng(7));
  const recs = [GRADE_HEADER, ...rows.map((x, i) => [i + 1, x.id, byId[x.id].prompt, byId[x.id].reference, x.text, ""])];
  const key = rows.map((x, i) => ({ n: i + 1, id: x.id, arm: x.arm, rep: x.rep, screen: x.screen, output_tokens: x.output_tokens }));
  const ids = new Set(all.map(r => r.id));
  const missing = ARM_NAMES.flatMap(a => tasks.filter(t => ids.has(t.id) && all.some(r => r.arm === a) && !rows.some(r => r.arm === a && r.id === t.id)).map(t => `${a}/${t.id}`));
  return { recs, key, missing };
}

function grade(recs, key) {
  const marks = new Map(recs.slice(1).map(r => [Number(r[0]), String(r.at(-1)).trim().toLowerCase()]));
  const task = new Map(recs.slice(1).map(r => [Number(r[0]), r[1]]));
  const wrongKey = key.filter(k => task.get(k.n) !== k.id);
  if (wrongKey.length) return { problem: `the sheet does not match its key (first: n=${wrongKey[0].n}); was the sheet rebuilt after grading began?` };
  const bad = key.filter(k => !["yes", "no", "y", "n"].includes(marks.get(k.n)));
  if (bad.length) return { problem: `${bad.length} answers are not marked yes or no (first: n=${bad[0].n})` };
  const g = key.map(k => ({ ...k, correct: marks.get(k.n).startsWith("y") }));
  const lines = ["| arm | graded | correct | output tokens per correct answer | screen and grader disagree |", "|---|---|---|---|---|"];
  const summary = { arms: {} };
  for (const a of ARM_NAMES.filter(a => g.some(x => x.arm === a))) {
    const rs = g.filter(x => x.arm === a), right = rs.filter(x => x.correct).length, tot = rs.reduce((n, x) => n + x.output_tokens, 0);
    const s = { graded: rs.length, correct: right, tokensPerCorrect: right ? Math.round(tot / right) : null, disagree: rs.filter(x => x.screen !== x.correct).length };
    summary.arms[a] = s;
    lines.push(`| ${a} | ${s.graded} | ${right}/${s.graded} (${pct(right / s.graded)}) | ${s.tokensPerCorrect ?? "-"} | ${s.disagree} |`);
  }
  const tok = (id, a) => g.find(x => x.id === id && x.arm === a && x.correct)?.output_tokens;
  summary.paired = paired([...new Set(g.map(x => x.id))], id => tok(id, "caveman"), id => tok(id, "concise"));
  lines.push("", `tasks where both answers were graded correct: ${pairedLine(summary.paired)}`);
  return { text: lines.join("\n"), summary };
}

function selfCheck() {
  const bad = [];
  for (const t of tasks) {
    for (const s of [t.reference, ...(t.cases?.pass || [])]) if (!passes(s, t.check)) bad.push(`${t.id} rejects a correct answer: ${s}`);
    for (const s of [t.wrong, ...(t.cases?.fail || [])]) if (passes(s, t.check)) bad.push(`${t.id} accepts a wrong answer: ${s}`);
    if (passes(t.prompt, t.check)) bad.push(`${t.id} passes on its own prompt`);
  }
  const dup = tasks.length - new Set(tasks.map(t => t.id)).size;
  const n = tasks.reduce((s, t) => s + 2 + (t.cases?.pass?.length || 0) + (t.cases?.fail?.length || 0), 0);
  console.log(`tasks: ${tasks.length} (${["debug", "code", "explain"].map(k => `${k} ${tasks.filter(t => t.kind === k).length}`).join(", ")}); screen cases: ${n}`);
  console.log(bad.length ? `SCREEN MISFIRES:\n  ${bad.join("\n  ")}` : "screen: every listed right answer passes, every listed wrong answer fails, no prompt passes itself");
  if (bad.length || dup || tasks.length < 30) process.exitCode = 1;
}

const argv = process.argv.slice(2);
const has = f => argv.includes(f);
function opt(f, d) { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : d; }
const fail = msg => { console.error(msg); process.exitCode = 2; };

function main() {
  const name = opt("--run", ""), dir = join(here, "results"), file = join(dir, `${name}.jsonl`);
  if (has("--dry-run")) {
    selfCheck();
    const rows = run(false);
    console.log(table(rows).text);
    // Grade read-back, end to end through the CSV: every 5th answer is marked "no", so the screen must disagree on exactly those.
    const { recs, key } = gradeSheet(rows, 1);
    recs.slice(1).forEach(r => { r[5] = r[0] % 5 ? "yes" : "no"; });
    const g = grade(parseCsv(toCsv(recs)), key);
    const want = key.filter(k => k.n % 5 === 0).length, got = g.summary ? Object.values(g.summary.arms).reduce((n, s) => n + s.disagree, 0) : -1;
    console.log("", g.text || g.problem, `\ngrade read-back: ${key.length} answers through the sheet, ${got} disagreements, ${want} expected: ${got === want ? "ok" : "BROKEN"}`);
    if (got !== want) process.exitCode = 1;
    console.log("(dry run: the agent is the reference answer; tokens are words)");
    return;
  }
  const modes = ["--live", "--table", "--grade-sheet", "--grade"].filter(has);
  if (!modes.length) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 12).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); return; }
  if (modes.length > 1) return fail(`pick one of ${modes.join(", ")}`);
  if (!/^[\w-]+$/.test(name)) return fail("give the run a name: --run pilot, --run full");
  if (has("--live")) {
    const { arms, only, repeats, seed, problems } = plan(true);
    let cmd;
    try { cmd = JSON.parse(process.env.AGENT_CMD || ""); if (!Array.isArray(cmd) || !cmd.length) throw 0; } catch { problems.push("AGENT_CMD must be a JSON array: binary, then flags"); }
    const p = process.env.PLAIN_CWD, c = process.env.CAVEMAN_CWD;
    for (const [k, v] of [["PLAIN_CWD", p], ["CAVEMAN_CWD", c]]) if (!v || !isAbsolute(v) || !existsSync(v) || !statSync(v).isDirectory()) problems.push(`${k} must be an existing absolute folder`);
    if (p && c && resolve(p) === resolve(c)) problems.push("PLAIN_CWD and CAVEMAN_CWD must be different folders");
    const cfgFile = join(dir, `${name}.config.json`), cfg = JSON.stringify({ arms, only, repeats, seed, prefix: process.env.CAVEMAN_PREFIX || "/caveman", cmd, minExtraInput: SKILL_MIN_EXTRA_INPUT });
    if (existsSync(file) && !has("--resume")) problems.push(`results/${name}.jsonl exists: add --resume to continue it, or pick a new --run name`);
    if (existsSync(file) && has("--resume") && existsSync(cfgFile) && readFileSync(cfgFile, "utf8") !== cfg) problems.push(`--resume needs the same flags as the original run: ${readFileSync(cfgFile, "utf8")}`);
    if (problems.length) return fail(problems.join("\n"));
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file)) writeFileSync(cfgFile, cfg);
    if (existsSync(file) && !readFileSync(file, "utf8").endsWith("\n")) appendFileSync(file, "\n");
    run(true, cmd, file);
    const t = table(readRows(file));
    writeFileSync(join(dir, `${name}.summary.json`), JSON.stringify(t.summary, null, 2) + "\n");
    console.log(t.text);
    if (t.summary.errors || t.summary.skillUnconfirmed) process.exitCode = 1;
    return;
  }
  if (!existsSync(file)) return fail(`no results/${name}.jsonl`);
  if (has("--table")) {
    const { only, problems } = plan(true);
    if (problems.length) return fail(problems.join("\n"));
    const t = table(readRows(file), only ? only.split(",") : null);
    if (!only) writeFileSync(join(dir, `${name}.summary.json`), JSON.stringify(t.summary, null, 2) + "\n");
    console.log(t.text);
    return;
  }
  const sheet = join(dir, `${name}.grade.csv`), keyFile = join(dir, `${name}.grade_key.json`);
  if (has("--grade-sheet")) {
    const rep = Number(opt("--rep", 1));
    if (!Number.isInteger(rep) || rep < 1) return fail("--rep must be a whole number of 1 or more");
    if (existsSync(sheet)) return fail(`results/${name}.grade.csv exists; it may hold grades. Move it away first.`);
    const { recs, key, missing } = gradeSheet(readRows(file), rep);
    if (!key.length) return fail(`no answers in repeat ${rep}`);
    writeFileSync(sheet, toCsv(recs));
    writeFileSync(keyFile, JSON.stringify(key, null, 2) + "\n");
    console.log(`wrote results/${name}.grade.csv (${key.length} answers from repeat ${rep}, arm hidden) and results/${name}.grade_key.json`);
    if (missing.length) { console.log(`WARNING: no answer for ${missing.join(", ")}. Finish the run with --resume, then rebuild the sheet.`); process.exitCode = 1; }
    return;
  }
  if (!existsSync(sheet) || !existsSync(keyFile)) return fail(`no results/${name}.grade.csv and key: run --grade-sheet first`);
  const g = grade(parseCsv(readFileSync(sheet, "utf8")), JSON.parse(readFileSync(keyFile, "utf8")));
  if (g.problem) return fail(g.problem);
  writeFileSync(join(dir, `${name}.graded.json`), JSON.stringify(g.summary, null, 2) + "\n");
  console.log(g.text);
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) main();
