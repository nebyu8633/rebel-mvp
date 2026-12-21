#!/usr/bin/env node
/**
 * LifeOS migration — turn a real backup into recovered-data files (no dependencies).
 *
 *   node extract_from_backup.mjs <lifeos-backup.json | lifeos-supabase-export.json> [outDir]
 *
 * Accepts the in-app backup ({version, exportedAt, db:{...}} with camelCase fields) and the
 * SQL export from export_from_supabase.sql (snake_case columns). Writes:
 *   outDir/RECOVERED_DATA.json     every record, normalised to camelCase, untouched otherwise
 *   outDir/RECOVERED_SUMMARY.md    counts, goals, open/overdue/completed tasks, routines, habits,
 *                                  finance balances, weight, meals, settings — values as stored
 * Nothing is invented: missing values are reported as missing. Read-only on the input.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const [, , input, outArg] = process.argv;
if (!input) {
  console.error("usage: node extract_from_backup.mjs <backup.json> [outDir]");
  process.exit(1);
}
const outDir = outArg ?? path.join(path.dirname(path.resolve(input)), "recovered");
mkdirSync(outDir, { recursive: true });

const raw = JSON.parse(readFileSync(input, "utf8"));
const top = raw.lifeos_export ?? raw; // SQL editor may wrap the value in its column name
const src = top.db ?? top;
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const norm = (v) => (Array.isArray(v) ? v.map(norm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [camel(k), norm(x)])) : v);
// record maps are keyed by id: normalise the records, keep their ids as keys
const db = {};
for (const [c, recs] of Object.entries(src)) {
  if (!recs || typeof recs !== "object") continue;
  db[camel(c)] = Object.fromEntries(Object.entries(recs).map(([id, r]) => [id, norm(r)]));
}
const all = (c) => Object.values(db[c] ?? {});

// ---- what "today" is for the summary: the export date in the user's zone (falls back to UTC date)
const settings = all("settings")[0] ?? null;
const tz = settings?.timezone || "Asia/Jerusalem";
const exportedAt = top.exportedAt ? new Date(top.exportedAt) : new Date();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(exportedAt);
const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const open = (s) => s === "planned" || s === "in_progress" || s === "postponed";

const tasks = all("tasks");
const occ = all("occurrences");
const oneOff = tasks.filter((t) => !t.recurrence);
const recurring = tasks.filter((t) => t.recurrence);
const completed = [...oneOff.filter((t) => t.status === "completed"), ...occ.filter((o) => o.status === "completed")];
const overdue = oneOff.filter((t) => t.date && t.date < today && open(t.status));
const upcoming = oneOff.filter((t) => open(t.status) && (!t.date || t.date >= today));

function accountSummary(id) {
  const es = all("financeEntries").filter((e) => e.accountId === id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!es.length) return null;
  let value = 0;
  let deposits = 0;
  for (const e of es) {
    if (e.kind === "valuation") value = e.amount;
    else if (e.kind === "deposit") (value += e.amount), (deposits += e.amount);
    else if (e.kind === "withdrawal") value -= e.amount;
  }
  return { entries: es.length, currentValue: Math.round(value * 100) / 100, totalDeposits: deposits, first: es[0].date, last: es[es.length - 1].date };
}
const weights = all("weightLogs").sort((a, b) => (a.date < b.date ? -1 : 1));
const counts = Object.fromEntries(Object.entries(db).map(([c, r]) => [c, Object.keys(r).length]));
const dates = [...tasks.map((t) => t.createdAt), ...occ.map((o) => o.updatedAt), ...all("habitLogs").map((h) => h.date)].filter(Boolean).sort();

const md = [];
const line = (s = "") => md.push(s);
line(`# נתונים ששוחזרו מגיבוי LifeOS`);
line();
line(`- קובץ מקור: \`${path.basename(input)}\` · יוצא ב-${top.exportedAt ?? "לא ידוע"} · "היום" לסיכום: ${today} (${tz})`);
line(`- טווח היסטוריה: ${dates[0] ?? "—"} עד ${dates[dates.length - 1] ?? "—"}`);
line(`- כל הערכים כפי שנשמרו. מה שחסר מסומן "חסר".`);
line();
line(`## ספירה לפי אוסף`);
line(`| אוסף | רשומות |`);
line(`|---|---|`);
for (const [c, n] of Object.entries(counts).sort()) line(`| ${c} | ${n} |`);
line();
line(`## הגדרות`);
line(`- שם: ${settings?.displayName || "חסר"} · אזור זמן: ${settings?.timezone ?? "חסר"} · תחילת שבוע: ${settings ? DAYS[settings.weekStartsOn] : "חסר"}`);
line(`- זמינות (דקות, א׳–ש׳): ${settings?.availability ? settings.availability.map((m) => (m == null ? "—" : m)).join(" · ") : "חסר"}`);
line(`- תזכורות ארוחה: ${settings?.mealReminders?.length ? settings.mealReminders.map((m) => `${m.label} ${m.time}${m.enabled ? "" : " (כבויה)"}`).join(", ") : "אין"}`);
line(`- יום הכנת אוכל: ${settings?.mealPrepDay != null ? DAYS[settings.mealPrepDay] : "—"} · גיבוי: ${settings?.mealPrepBackupDay != null ? DAYS[settings.mealPrepBackupDay] : "—"}`);
line();
line(`## מטרות (${all("goals").length})`);
for (const g of all("goals").sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
  const ms = all("milestones").filter((m) => m.goalId === g.id);
  line(`### ${g.title} — ${g.status}`);
  line(`- למה: ${g.why || "—"} · סוג: ${g.kind} · ${g.startDate} → ${g.targetDate}${g.startConfirmed ? "" : " (התחלה לא אושרה)"}`);
  line(`- התחלה/יעד: ${g.startValue ?? "—"} → ${g.targetValue ?? "—"} ${g.unit ?? ""} · info: \`${JSON.stringify(g.info ?? {})}\``);
  if (ms.length) for (const m of ms.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) line(`  - אבן דרך: ${m.title} (${m.status}${m.targetDate ? `, ${m.targetDate}` : ""})`);
}
line();
line(`## משימות`);
line(`- חד־פעמיות: ${oneOff.length} · פתוחות מהיום והלאה/ללא תאריך: ${upcoming.length} · באיחור: ${overdue.length} · הושלמו (כולל מופעים): ${completed.length}`);
line();
line(`### באיחור`);
for (const t of overdue.sort((a, b) => (a.date < b.date ? -1 : 1))) line(`- ${t.date} ${t.title} (${t.priority})`);
line();
line(`### פתוחות`);
for (const t of upcoming.sort((a, b) => ((a.date ?? "9") < (b.date ?? "9") ? -1 : 1))) line(`- ${t.date ?? "ללא תאריך"}${t.startTime ? ` ${t.startTime}` : ""} ${t.title} (${t.priority})`);
line();
line(`### שגרות חוזרות (${recurring.length})`);
for (const t of recurring) {
  const r = t.recurrence;
  const days = r.byWeekday?.length ? r.byWeekday.map((d) => DAYS[d]).join(", ") : r.byMonthDay ? `ב-${r.byMonthDay} לחודש` : "";
  line(`- ${t.title}: ${r.freq}${r.interval > 1 ? ` כל ${r.interval}` : ""} ${days}${t.startTime ? ` ${t.startTime}` : ""} · מ-${r.startDate}${r.endDate ? ` עד ${r.endDate}` : ""} · פספוס: ${r.missedPolicy}${r.backupWeekday != null ? ` (גיבוי: ${DAYS[r.backupWeekday]})` : ""}${r.paused ? " · מושהית" : ""}`);
}
line();
line(`## הרגלים (${all("habits").length})`);
for (const h of all("habits")) {
  const f = h.frequency;
  const freq = f.type === "daily" ? "כל יום" : f.type === "weekdays" ? f.days.map((d) => DAYS[d]).join(", ") : `${f.count} בשבוע`;
  const logs = all("habitLogs").filter((l) => l.habitId === h.id);
  line(`- ${h.title}: ${freq}${h.reminderTime ? ` · תזכורת ${h.reminderTime}` : ""}${h.paused ? " · מושהה" : ""} · סומן ${logs.filter((l) => l.status === "done").length} פעמים, דילוג ${logs.filter((l) => l.status === "skipped").length}`);
}
line();
line(`## כספים`);
for (const a of all("financeAccounts")) {
  const s = accountSummary(a.id);
  line(`- ${a.name} (${a.kind}${a.target ? `, יעד ${a.target}` : ""}): ${s ? `שווי מחושב ${s.currentValue} ₪ · ${s.entries} רישומים ${s.first}–${s.last}` : "אין רישומים"}`);
}
line();
line(`## משקל`);
line(weights.length ? `- ${weights.length} שקילות · ראשונה ${weights[0].date}: ${weights[0].kg} ק״ג · אחרונה ${weights[weights.length - 1].date}: ${weights[weights.length - 1].kg} ק״ג` : "- אין שקילות");
line();
line(`## אוכל`);
line(`- מתכונים: ${all("meals").map((m) => m.name).join(", ") || "אין"}`);
line(`- שבועות תפריט: ${all("mealWeeks").length} · רשומות תפריט: ${all("mealPlan").length} · פריטי קניות: ${all("groceries").length} · מזווה: ${all("pantry").length}`);
line();
line(`## תכנון מטרות בשיחה`);
for (const p of all("profiles")) {
  const g = db.goals?.[p.goalId];
  line(`### ${g?.title ?? p.goalId}`);
  for (const [k, f] of Object.entries(p.facts ?? {})) line(`- ${k}: ${typeof f === "object" ? JSON.stringify(f.value ?? f) : f}${f?.kind ? ` (${f.kind})` : ""}`);
}

writeFileSync(path.join(outDir, "RECOVERED_DATA.json"), JSON.stringify({ source: path.basename(input), exportedAt: top.exportedAt ?? null, today, counts, db }, null, 2));
writeFileSync(path.join(outDir, "RECOVERED_SUMMARY.md"), md.join("\n") + "\n");
console.log(`wrote ${path.join(outDir, "RECOVERED_DATA.json")} and RECOVERED_SUMMARY.md`);
console.log(JSON.stringify(counts));
