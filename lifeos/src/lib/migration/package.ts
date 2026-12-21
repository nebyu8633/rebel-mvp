/**
 * Migration package: turns the user's LifeOS data (exactly what the app holds) into the nine files
 * of LIFEOS_MIGRATION plus a lossless raw backup. Pure — no clock, no store: the caller passes
 * `today`/`now`. Never invents values: anything absent is written as "חסר" (missing).
 */
import type { DB, Goal, Habit, Task } from "../types";
import { addDays, formatHebDate, startOfWeek, WEEKDAYS_HE } from "../dates";
import { instancesInRange, isOpen, overdueInstances, eventsInRange } from "../tasks";
import { goalSnapshot, latestWeight } from "../goals";
import { motorcycleCost, summarizeAccount } from "../finance";
import { describeRule } from "../recurrence";
import { describeFrequency, recentDone, weekCompletion } from "../habits";
import { regionOfGoal } from "../game/regions";
import { ARCHITECTURE_MD, masterPrompt } from "./static";

export interface PackageFile {
  name: string;
  content: string;
}
export interface PackageInput {
  db: DB;
  today: string;
  nowIso: string;
  mode: "local" | "supabase" | null;
}

const MISSING = "חסר";
const DAYS = WEEKDAYS_HE;
const REGION_HE: Record<string, string> = { wealth: "עושר", health: "בריאות", knowledge: "ידע", career: "קריירה", social: "חברתי", mind: "תודעה" };
const STATUS_HE: Record<string, string> = { planning: "בתכנון", active: "פעילה", paused: "מושהית", done: "הושגה", planned: "מתוכנן", in_progress: "בתהליך", completed: "הושלם", skipped: "דילוג", postponed: "נדחה", pending: "ממתינה" };
const PRIORITY_HE: Record<string, string> = { high: "גבוהה", medium: "בינונית", low: "נמוכה" };
const POLICY_HE: Record<string, string> = { carry: "נשאר באיחור עד שמסמנים", skip: "דילוג (נעלם מהיום)", backup: "עובר פעם אחת ליום הגיבוי" };
const FACT_HE: Record<string, string> = { confirmed: "אושר", estimate: "הערכה", assumption: "הנחה", recommendation: "המלצה" };
const SLOT_HE: Record<string, string> = { breakfast: "בוקר", lunch: "צהריים", dinner: "ערב", snack: "ביניים" };

const v = <T>(x: T | null | undefined, f: (y: T) => string = (y) => String(y)) => (x == null || x === "" ? MISSING : f(x));
const ils = (n: number | null | undefined) => (n == null ? MISSING : `${Math.round(n).toLocaleString("he-IL")} ₪`);
const day = (d: string | null | undefined) => (d ? formatHebDate(d, { weekday: true, year: true }) : MISSING);
const vals = <C extends keyof DB>(db: DB, c: C) => Object.values(db[c] ?? {}) as Array<DB[C][string]>;

function header(title: string, p: PackageInput): string {
  return [
    `# ${title}`,
    "",
    `> נוצר מתוך LifeOS ב-${p.nowIso.slice(0, 16).replace("T", " ")} (היום לפי אזור הזמן שלך: ${p.today}).`,
    `> מקור: ${p.mode === "supabase" ? "החשבון בענן (Supabase)" : p.mode === "local" ? "האחסון המקומי במכשיר הזה" : "LifeOS"} — כל הערכים כפי שנשמרו. "${MISSING}" = אין ערך שמור, לא בהכרח שלא קיים.`,
    "",
  ].join("\n");
}

function goalLine(db: DB, g: Goal, today: string): string[] {
  const snap = goalSnapshot(db, g, today);
  const p = snap.progress;
  const out = [
    `### ${g.title}`,
    `| שדה | ערך |`,
    `|---|---|`,
    `| מזהה | \`${g.id}\` |`,
    `| למה | ${v(g.why)} |`,
    `| תיאור | ${v(g.description)} |`,
    `| סוג · תחום | ${g.kind} · ${REGION_HE[regionOfGoal(g)]} |`,
    `| סטטוס | ${STATUS_HE[g.status] ?? g.status} |`,
    `| התחלה → יעד | ${day(g.startDate)}${g.startConfirmed ? "" : " (תאריך ההתחלה לא אושר)"} → ${day(g.targetDate)} |`,
    `| ערך התחלה / יעד | ${v(g.startValue)} → ${v(g.targetValue)} ${g.unit} |`,
    `| התקדמות | ${p.fraction == null ? `לא ניתן לחשב — חסר: ${p.missing.join(", ") || MISSING}` : `${Math.round(p.fraction * 100)}%${p.label ? ` (${p.label})` : ""}`} |`,
    `| זמן שעבר מהחלון | ${Math.round(p.timeElapsed * 100)}% |`,
    `| אבני דרך | ${snap.milestonesDone}/${snap.milestonesTotal} הושלמו${snap.nextMilestone ? ` · הבאה: ${snap.nextMilestone.title}${snap.nextMilestone.targetDate ? ` (${snap.nextMilestone.targetDate})` : ""}` : ""} |`,
    `| הצעד הבא | ${snap.nextAction ? `${snap.nextAction.title}${snap.nextAction.date ? ` · ${snap.nextAction.date}` : ""}` : MISSING} |`,
    `| תוכנית | ${snap.plan === "active" ? "מאושרת" : snap.plan === "draft" ? "טיוטה" : "אין"} |`,
  ];
  if (g.kind === "motorcycle") {
    const c = motorcycleCost((g.info ?? {}) as Record<string, number>);
    const info = (g.info ?? {}) as Record<string, unknown>;
    out.push(`| דגם | ${v(info.model as string)} |`);
    for (const b of c.breakdown) out.push(`| ${b.label} | ${ils(b.amount)} |`);
    out.push(`| עלות מיידית / שנתית | ${c.upfront ? ils(c.upfront) : MISSING} / ${c.yearly ? ils(c.yearly) : MISSING} |`);
    out.push(`| חיסכון חודשי אפשרי | ${ils(info.monthlySavingCapacity as number)} |`);
  } else if (g.info && Object.keys(g.info).length) out.push(`| פרטים נוספים | \`${JSON.stringify(g.info)}\` |`);
  return out;
}

// ─────────────────────────────── 01 profile
function profile(p: PackageInput): string {
  const { db, today } = p;
  const s = vals(db, "settings")[0];
  const gp = vals(db, "gameProfile")[0];
  const goals = vals(db, "goals").sort((a, b) => a.order - b.order);
  const weight = latestWeight(vals(db, "weightLogs"));
  const xp = vals(db, "xpEvents");
  const L: string[] = [header("01 · פרופיל אישי מרכזי", p)];
  L.push("## 1. זהות והגדרות", "| פרט | ערך |", "|---|---|");
  L.push(`| שם תצוגה | ${v(s?.displayName)} |`);
  L.push(`| שם בעולם המשחק | ${v(gp?.displayName)} |`);
  L.push(`| אזור זמן | ${v(s?.timezone)} |`);
  L.push(`| תחילת שבוע | ${s ? `יום ${DAYS[s.weekStartsOn]}` : MISSING} |`);
  L.push(`| שפה | עברית (הממשק כולו בעברית, מימין לשמאל) |`);
  L.push(`| עבר את מסך הפתיחה | ${s ? (s.onboarded ? "כן" : "לא") : MISSING} |`);
  L.push(`| שמירת הנתונים | ${p.mode === "supabase" ? "ענן (Supabase), עם התחברות" : p.mode === "local" ? "מקומית במכשיר בלבד" : MISSING} |`);
  L.push("", "## 2. גוף ובריאות", `- משקל אחרון: ${weight ? `${weight.kg} ק״ג (${weight.date})` : MISSING} · מספר שקילות: ${vals(db, "weightLogs").length}`);
  L.push("", "## 3. חזון ומטרות", goals.length ? "" : `אין מטרות שמורות.`);
  for (const g of goals) L.push(`- **${g.title}** — ${v(g.why)} · ${STATUS_HE[g.status]} · יעד ${g.targetDate} · תחום ${REGION_HE[regionOfGoal(g)]}`);
  L.push("", "_פירוט מלא: `02_GOALS_AND_PROJECTS.md`._");
  L.push("", "## 4. תחומי חיים");
  for (const r of ["wealth", "health", "knowledge", "career", "social", "mind"]) {
    const gs = goals.filter((g) => regionOfGoal(g) === r);
    L.push(`- **${REGION_HE[r]}:** ${gs.length ? gs.map((g) => g.title).join(", ") : "אין מטרות"}`);
  }
  L.push("", "## 5. התקדמות והישגים");
  L.push(`- XP שנצבר: ${xp.reduce((a, e) => a + e.amount, 0)} מתוך ${xp.length} רישומים · פרסים אישיים: ${vals(db, "rewards").length} (נדרשו: ${vals(db, "rewards").filter((r) => r.claimedAt).length})`);
  const doneTasks = vals(db, "tasks").filter((t) => t.status === "completed").length + vals(db, "occurrences").filter((o) => o.status === "completed").length;
  L.push(`- משימות שהושלמו (כולל מופעים של משימות חוזרות): ${doneTasks}`);
  L.push("", "## 6. העדפות עבודה");
  if (gp) L.push(`- התראות: צליל ${gp.notify.sound} · שעות שקט ${gp.notify.quietStart ?? "—"}–${gp.notify.quietEnd ?? "—"} · תזכורות בסגנון משחק: ${gp.notify.gameReminders ? "פעילות" : "כבויות"}`);
  if (s) L.push(`- תזכורת ברירת מחדל: ${s.defaultReminderMinutes} דק׳ לפני · באפליקציה: ${s.notifyInApp ? "כן" : "לא"} · בדפדפן: ${s.notifyBrowser ? "כן" : "לא"}`);
  L.push("", "## 7. לא נשמר במערכת (לשאול בהעברה)", "- גיל, עיסוק, מצב משפחתי, מגורים — LifeOS לא שומר אותם.", "- העדפות ומגבלות מזון — אין שדה כזה במערכת.", "- הכנסות, הוצאות ותקציב — המערכת לא ניהלה אותם.");
  return L.join("\n") + "\n";
}

// ─────────────────────────────── 02 goals
function goalsDoc(p: PackageInput): string {
  const { db, today } = p;
  const L: string[] = [header("02 · מטרות, פרויקטים ואבני דרך", p)];
  L.push("> ב-LifeOS מטרה היא הפרויקט: **מטרה ← אבני דרך ← יעדים חודשיים ושבועיים ← משימות ושגרות.**", "");
  const goals = vals(db, "goals").sort((a, b) => a.order - b.order);
  if (!goals.length) L.push("אין מטרות שמורות.");
  for (const g of goals) {
    L.push(...goalLine(db, g, today), "");
    const ms = vals(db, "milestones").filter((m) => m.goalId === g.id).sort((a, b) => a.order - b.order);
    if (ms.length) {
      L.push("**אבני דרך:**");
      for (const m of ms) {
        L.push(`- ${m.status === "done" ? "✓" : "○"} ${m.title} · ${STATUS_HE[m.status] ?? m.status}${m.targetDate ? ` · ${m.targetDate}` : ""}${m.description ? ` — ${m.description}` : ""}`);
        for (const o of vals(db, "objectives").filter((x) => x.milestoneId === m.id)) L.push(`  - יעד ${o.level === "month" ? "חודשי" : "שבועי"} (${o.periodStart}): ${o.title} · ${o.status === "done" ? "הושלם" : "פתוח"}`);
      }
      L.push("");
    }
    const loose = vals(db, "objectives").filter((o) => o.goalId === g.id && !o.milestoneId);
    for (const o of loose) L.push(`- יעד ${o.level === "month" ? "חודשי" : "שבועי"} (${o.periodStart}): ${o.title} · ${o.status === "done" ? "הושלם" : "פתוח"}`);
    const tasks = vals(db, "tasks").filter((t) => t.goalId === g.id);
    if (tasks.length) L.push(`**משימות קשורות:** ${tasks.length} (פירוט ב-\`03\`)`, "");
    const prof = db.profiles?.[g.id];
    if (prof && Object.keys(prof.facts).length) {
      L.push("**מה שסיפרת בשיחת התכנון:**", "| נושא | ערך | סוג |", "|---|---|---|");
      for (const f of Object.values(prof.facts)) L.push(`| ${f.label} | ${f.display} | ${FACT_HE[f.kind] ?? f.kind} |`);
      if (prof.unresolved.length) L.push("", `שאלות פתוחות: ${prof.unresolved.join(", ")}`);
      L.push("");
    }
    const plan = vals(db, "planVersions").filter((x) => x.goalId === g.id && x.status === "approved").sort((a, b) => b.version - a.version)[0];
    if (plan) {
      const pl = plan.plan;
      L.push(`**התוכנית המאושרת (גרסה ${plan.version}, ${plan.approvedAt?.slice(0, 10) ?? ""}):**`, `- סיכום: ${pl.summary}`, `- תוצאה רצויה: ${pl.outcome}`, `- נקודת התחלה: ${pl.baseline}`, `- אסטרטגיה: ${pl.strategy}`);
      if (pl.successCriteria.length) L.push(`- מדדי הצלחה: ${pl.successCriteria.join(" · ")}`);
      if (pl.risks.length) L.push(`- סיכונים: ${pl.risks.map((r) => `${r.risk} (מענה: ${r.mitigation})`).join(" · ")}`);
      if (pl.assumptions.length) L.push(`- הנחות: ${pl.assumptions.map((a) => a.text).join(" · ")}`);
      if (pl.unresolved.length) L.push(`- לא נפתר: ${pl.unresolved.join(" · ")}`);
      L.push("");
    }
    const msgs = vals(db, "messages").filter((m) => m.goalId === g.id).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    if (msgs.length) {
      L.push(`<details><summary>שיחת התכנון המלאה (${msgs.length} הודעות)</summary>`, "");
      for (const m of msgs) L.push(`- **${m.role === "user" ? "אני" : m.role === "assistant" ? "LifeOS" : "מערכת"}** (${m.createdAt.slice(0, 10)}): ${m.text.replace(/\n+/g, " ")}`);
      L.push("", "</details>", "");
    }
  }
  const rewards = vals(db, "rewards");
  if (rewards.length) {
    L.push("## פרסים שהגדרת לעצמך");
    for (const r of rewards) L.push(`- ${r.title}${r.note ? ` — ${r.note}` : ""} · תנאי: ${r.condition.type === "level" ? `רמה ${r.condition.level}` : `${r.condition.type === "goal" ? "מטרה" : "אבן דרך"} ${db.goals[r.condition.refId]?.title ?? db.milestones[r.condition.refId]?.title ?? r.condition.refId}`}${r.claimedAt ? " · נדרש" : ""}`);
  }
  return L.join("\n") + "\n";
}

// ─────────────────────────────── 03 tasks & habits (JSON)
function tasksJson(p: PackageInput): string {
  const { db, today } = p;
  const todayList = instancesInRange(db, today, today, today);
  const week = instancesInRange(db, today, addDays(today, 6), today);
  const overdue = overdueInstances(db, today);
  const ws = startOfWeek(today, vals(db, "settings")[0]?.weekStartsOn ?? 0);
  const inst = (i: (typeof week)[number]) => ({ key: i.key, taskId: i.task.id, title: i.title, date: i.date, startTime: i.startTime, status: i.status, priority: i.task.priority, recurring: i.recurring, goalId: i.task.goalId });
  const data = {
    meta: { file: "03_TASKS_AND_HABITS.json", generatedAt: p.nowIso, today, source: p.mode ?? "lifeos", conventions: { dates: "YYYY-MM-DD (user time zone)", times: "HH:mm 24h", weekdays: "0=Sunday … 6=Saturday", occurrenceId: "<taskId>:<originalDate>" } },
    counts: {
      tasks: vals(db, "tasks").length,
      oneOff: vals(db, "tasks").filter((t) => !t.recurrence).length,
      recurring: vals(db, "tasks").filter((t) => t.recurrence).length,
      openOneOff: vals(db, "tasks").filter((t) => !t.recurrence && isOpen(t.status)).length,
      completedOneOff: vals(db, "tasks").filter((t) => !t.recurrence && t.status === "completed").length,
      occurrences: vals(db, "occurrences").length,
      overdueNow: overdue.length,
      today: todayList.length,
      habits: vals(db, "habits").length,
      habitLogs: vals(db, "habitLogs").length,
      events: vals(db, "events").length,
      reminders: vals(db, "reminders").length,
    },
    views: {
      today: todayList.map(inst),
      overdue: overdue.map(inst),
      next7Days: week.map(inst),
      unscheduled: vals(db, "tasks").filter((t) => !t.recurrence && !t.date && isOpen(t.status)).map((t) => ({ id: t.id, title: t.title, priority: t.priority, goalId: t.goalId })),
      habitsThisWeek: vals(db, "habits").map((h) => ({ id: h.id, title: h.title, ...weekCompletion(h, db.habitLogs, ws, today), doneLast28Days: recentDone(h, db.habitLogs, today) })),
    },
    tasks: vals(db, "tasks").map((t: Task) => ({ ...t, recurrenceText: t.recurrence ? describeRule(t.recurrence) : null })),
    taskOccurrences: vals(db, "occurrences"),
    habits: vals(db, "habits").map((h: Habit) => ({ ...h, frequencyText: describeFrequency(h) })),
    habitLogs: vals(db, "habitLogs"),
    calendarEvents: vals(db, "events"),
    reminders: vals(db, "reminders"),
    settings: vals(db, "settings")[0] ?? null,
  };
  return JSON.stringify(data, null, 2) + "\n";
}

// ─────────────────────────────── 04 nutrition
function nutrition(p: PackageInput): string {
  const { db } = p;
  const s = vals(db, "settings")[0];
  const L: string[] = [header("04 · תזונה, תפריט וקניות", p)];
  const routines = vals(db, "tasks").filter((t) => t.routine === "grocery" || t.routine === "meal_prep");
  L.push("## 1. שגרות", ...(routines.length ? routines.map((t) => `- **${t.title}** — ${t.recurrence ? describeRule(t.recurrence) : day(t.date)}${t.startTime ? ` ב-${t.startTime}` : ""} · ${v(t.estimatedMinutes, (m) => `${m} דק׳`)}${t.recurrence?.backupWeekday != null ? ` · גיבוי: ${DAYS[t.recurrence.backupWeekday]}` : ""}${t.recurrence?.paused ? " · מושהית" : ""}${t.rationale ? ` — ${t.rationale}` : ""}`) : ["אין שגרות אוכל או קניות."]));
  L.push(`- יום הכנת אוכל בהגדרות: ${s?.mealPrepDay != null ? DAYS[s.mealPrepDay] : MISSING} · גיבוי: ${s?.mealPrepBackupDay != null ? DAYS[s.mealPrepBackupDay] : MISSING}`);
  L.push("", "## 2. תזכורות ארוחה", ...(s?.mealReminders.length ? s.mealReminders.map((m) => `- ${m.label} · ${m.time}${m.enabled ? "" : " (כבויה)"}`) : ["אין."]));
  const meals = vals(db, "meals");
  L.push("", `## 3. ספריית ארוחות (${meals.length})`);
  for (const m of meals) L.push(`- **${m.name}** (${m.portions} מנות): ${m.ingredients.map((i) => `${i.name} ${i.quantity}${i.unit ? ` ${i.unit}` : ""}`).join(", ") || "בלי מצרכים"}${m.prepNotes ? ` — ${m.prepNotes.replace(/\n+/g, " ")}` : ""}`);
  const plan = vals(db, "mealPlan").sort((a, b) => (a.date < b.date ? -1 : 1));
  const weeks = vals(db, "mealWeeks");
  L.push("", `## 4. תפריטים (${weeks.length} שבועות, ${plan.length} רשומות)`);
  for (const e of plan.slice(-42)) L.push(`- ${e.date} ${SLOT_HE[e.slot]}: ${db.meals[e.mealId]?.name ?? e.mealId} ×${e.portions}${e.prepDate ? ` · הכנה ${e.prepDate}${e.prepared ? " ✓" : ""}` : ""}`);
  if (plan.length > 42) L.push(`- …ועוד ${plan.length - 42} רשומות מוקדמות יותר (כולן ב-\`10_RAW_LIFEOS_BACKUP.json\`).`);
  const groceries = vals(db, "groceries").sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1));
  const lastWeek = groceries[0]?.weekStart;
  L.push("", `## 5. רשימת קניות${lastWeek ? ` (השבוע של ${lastWeek})` : ""}`);
  for (const g of groceries.filter((x) => x.weekStart === lastWeek)) L.push(`- ${g.purchased ? "✓" : "○"} ${g.name}${g.quantity != null ? ` ${g.quantity}${g.unit ? ` ${g.unit}` : ""}` : ""}${g.source === "manual" ? " (ידני)" : ""}`);
  if (!groceries.length) L.push("אין.");
  const pantry = vals(db, "pantry");
  L.push("", `## 6. מזווה (${pantry.length})`, ...(pantry.length ? pantry.map((x) => `- ${x.name} ${x.quantity}${x.unit ? ` ${x.unit}` : ""}`) : ["אין."]));
  L.push("", "## 7. לא נשמר במערכת", "- העדפות, אלרגיות והגבלות מזון; יעדי קלוריות או חלבון — לשאול בהעברה.");
  return L.join("\n") + "\n";
}

// ─────────────────────────────── 05 finance
function finance(p: PackageInput): string {
  const { db } = p;
  const L: string[] = [header("05 · המערכת הפיננסית", p)];
  const accounts = vals(db, "financeAccounts");
  L.push(`## 1. חשבונות (${accounts.length})`);
  for (const a of accounts) {
    const es = vals(db, "financeEntries").filter((e) => e.accountId === a.id).sort((x, y) => (x.date < y.date ? -1 : 1));
    const sm = es.length ? summarizeAccount(es) : null;
    L.push(`### ${a.name} (${a.kind === "portfolio" ? "תיק השקעות" : "חיסכון"})`);
    L.push(`- מטרה מקושרת: ${a.goalId ? (db.goals[a.goalId]?.title ?? a.goalId) : "—"} · יעד: ${a.target != null ? ils(a.target) : MISSING}`);
    if (sm) L.push(`- שווי נוכחי: ${ils(sm.currentValue)} · הפקדות: ${ils(sm.deposits)} · משיכות: ${ils(sm.withdrawals)}${a.kind === "portfolio" ? ` · שינוי שוק: ${ils(sm.marketChange)}` : ""}`);
    else L.push(`- שווי נוכחי: ${MISSING} (אין רישומים)`);
    if (es.length) {
      L.push("", "| תאריך | סוג | סכום | הערה |", "|---|---|---|---|");
      for (const e of es) L.push(`| ${e.date} | ${e.kind === "deposit" ? "הפקדה" : e.kind === "withdrawal" ? "משיכה" : "עדכון שווי"} | ${ils(e.amount)} | ${e.note || ""} |`);
    }
    L.push("");
  }
  const goals = vals(db, "goals").filter((g) => ["portfolio", "motorcycle", "purchase", "income"].includes(g.kind));
  L.push("## 2. מטרות כספיות");
  for (const g of goals) L.push(`- **${g.title}** · יעד ${g.targetValue != null ? ils(g.targetValue) : MISSING} · עד ${g.targetDate} · ${STATUS_HE[g.status]}`);
  if (!goals.length) L.push("אין.");
  L.push("", "## 3. איך זה עבד", "- רישומים: הפקדה, משיכה, עדכון שווי (שווי מלא ביום מסוים). שווי נוכחי = עדכון השווי האחרון + הפקדות − משיכות מאז.", "- בתיק, שינוי השוק מוצג בנפרד מההפקדות. תחזיות הפקדה חודשית בתרחישי 0%/2%/5%/8% — הנחות להמחשה בלבד.", "- אין חיבור לבנק או לברוקר.", "", "## 4. לא נשמר במערכת", "- הכנסות, הוצאות ותקציב — LifeOS לא ניהל אותם.");
  return L.join("\n") + "\n";
}

// ─────────────────────────────── 06 routines
function routines(p: PackageInput): string {
  const { db, today } = p;
  const s = vals(db, "settings")[0];
  const L: string[] = [header("06 · שגרה יומית ושבועית", p)];
  L.push("## 1. זמינות לפי יום", "| יום | זמן פנוי למשימות |", "|---|---|");
  for (let d = 0; d < 7; d++) L.push(`| ${DAYS[d]} | ${s?.availability?.[d] != null ? `${Math.round((s.availability[d]! / 60) * 10) / 10} שעות` : MISSING} |`);
  const rec = vals(db, "tasks").filter((t) => t.recurrence);
  L.push("", `## 2. משימות חוזרות ושגרות (${rec.length})`);
  for (const t of rec) {
    const r = t.recurrence!;
    L.push(`- **${t.title}** — ${describeRule(r)}${t.startTime ? ` ב-${t.startTime}` : ""}${t.estimatedMinutes ? ` · ${t.estimatedMinutes} דק׳` : ""} · מ-${r.startDate}${r.endDate ? ` עד ${r.endDate}` : ""} · פספוס: ${POLICY_HE[r.missedPolicy]}${r.backupWeekday != null ? ` (${DAYS[r.backupWeekday]})` : ""}${r.paused ? " · **מושהית**" : ""}${t.goalId ? ` · מטרה: ${db.goals[t.goalId]?.title ?? t.goalId}` : ""}`);
  }
  if (!rec.length) L.push("אין.");
  const habits = vals(db, "habits").sort((a, b) => a.order - b.order);
  const ws = startOfWeek(today, s?.weekStartsOn ?? 0);
  L.push("", `## 3. הרגלים (${habits.length})`);
  for (const h of habits) {
    const wc = weekCompletion(h, db.habitLogs, ws, today);
    L.push(`- **${h.title}** — ${describeFrequency(h)}${h.reminderTime ? ` · תזכורת ${h.reminderTime}` : ""}${h.paused ? " · מושהה" : ""} · השבוע ${wc.done} מתוך ${wc.due} · ${recentDone(h, db.habitLogs, today)} פעמים ב-28 הימים האחרונים`);
  }
  if (!habits.length) L.push("אין.");
  const evs = eventsInRange(db, today, addDays(today, 13));
  L.push("", `## 4. אירועים בשבועיים הקרובים (${evs.length})`);
  for (const e of evs) L.push(`- ${e.date}${e.event.startTime ? ` ${e.event.startTime}` : ""} ${e.event.title}${e.event.location ? ` · ${e.event.location}` : ""}${e.event.recurrence ? ` · ${describeRule(e.event.recurrence)}` : ""}`);
  const todayList = instancesInRange(db, today, today, today);
  L.push("", `## 5. היום (${todayList.length} משימות, ${todayList.filter((i) => i.status === "completed").length} הושלמו)`);
  for (const i of todayList.sort((a, b) => ((a.startTime ?? "99") < (b.startTime ?? "99") ? -1 : 1))) L.push(`- ${i.status === "completed" ? "✓" : "○"} ${i.startTime ?? "—"} ${i.title} · ${PRIORITY_HE[i.task.priority]}`);
  L.push("", "## 6. לא נשמר במערכת", "- שעות עבודה, שגרת בוקר וערב (אלא אם הוגדרו כהרגלים או כמשימות) — לשאול בהעברה.");
  return L.join("\n") + "\n";
}

// ─────────────────────────────── 09 inventory
function inventory(p: PackageInput, files: string[]): string {
  const { db } = p;
  const L: string[] = [header("09 · מלאי נתונים", p)];
  L.push("## 1. רשומות לפי אוסף", "| אוסף | רשומות |", "|---|---|");
  for (const [c, recs] of Object.entries(db).sort()) L.push(`| ${c} | ${Object.keys(recs as object).length} |`);
  const dates = [...vals(db, "tasks").map((t) => t.createdAt), ...vals(db, "habitLogs").map((h) => h.date), ...vals(db, "financeEntries").map((e) => e.date), ...vals(db, "weightLogs").map((w) => w.date)].filter(Boolean).sort();
  L.push("", `- טווח ההיסטוריה: ${dates[0]?.slice(0, 10) ?? "—"} עד ${dates[dates.length - 1]?.slice(0, 10) ?? "—"}`);
  L.push("", "## 2. מה לא נכלל", "- תמונות וקבצי הוכחה (נשמרים בנפרד ובפרטיות; נכללים רק הפרטים עליהם).", "- התקדמות במשחק AETHERIA (נשמרת בנפרד, אינה חלק מניהול החיים).", "- מפתחות, סיסמאות והרשאות התראה — לעולם לא מיוצאים.");
  L.push("", "## 3. מה צריך להשלים בהעברה", "- כל שדה שמסומן \"חסר\" בקבצים 01–06.", "- פרטים שהמערכת לא שמרה: פרופיל אישי (גיל, עיסוק), העדפות מזון, הכנסות/הוצאות/תקציב, שעות עבודה, שגרות בוקר וערב.");
  L.push("", "## 4. הקבצים בחבילה", ...files.map((f) => `- \`${f}\``));
  return L.join("\n") + "\n";
}

/** A short snapshot embedded in the master prompt, so pasting the prompt alone already orients the new system. */
function snapshot(p: PackageInput): string[] {
  const { db, today } = p;
  const s = vals(db, "settings")[0];
  const goals = vals(db, "goals").sort((a, b) => a.order - b.order);
  const todayList = instancesInRange(db, today, today, today);
  return [
    `- שם: ${v(s?.displayName)} · אזור זמן: ${v(s?.timezone)} · השבוע מתחיל ביום ${s ? DAYS[s.weekStartsOn] : MISSING}`,
    `- מטרות (${goals.length}): ${goals.map((g) => `${g.title} [${STATUS_HE[g.status]}]`).join(" · ") || "אין"}`,
    `- היום (${today}): ${todayList.length} משימות, ${todayList.filter((i) => i.status === "completed").length} הושלמו · באיחור: ${overdueInstances(db, today).length}`,
    `- שגרות חוזרות: ${vals(db, "tasks").filter((t) => t.recurrence).map((t) => `${t.title} (${describeRule(t.recurrence!)})`).join(" · ") || "אין"}`,
    `- הרגלים: ${vals(db, "habits").map((h) => `${h.title} (${describeFrequency(h)})`).join(" · ") || "אין"}`,
  ];
}

export const PACKAGE_DIR = "LIFEOS_MIGRATION";

export function buildMigrationPackage(p: PackageInput): PackageFile[] {
  const names = [
    "01_PERSONAL_MASTER_PROFILE.md",
    "02_GOALS_AND_PROJECTS.md",
    "03_TASKS_AND_HABITS.json",
    "04_NUTRITION_AND_GROCERIES.md",
    "05_FINANCIAL_SYSTEM.md",
    "06_DAILY_WEEKLY_ROUTINES.md",
    "07_LIFEOS_SYSTEM_ARCHITECTURE.md",
    "08_MIGRATION_MASTER_PROMPT.md",
    "09_DATA_INVENTORY.md",
    "10_RAW_LIFEOS_BACKUP.json",
  ];
  const raw = JSON.stringify({ version: 1, exportedAt: p.nowIso, source: p.mode ?? "lifeos", db: p.db }, null, 2) + "\n";
  const contents = [profile(p), goalsDoc(p), tasksJson(p), nutrition(p), finance(p), routines(p), ARCHITECTURE_MD, masterPrompt(snapshot(p)), inventory(p, names), raw];
  return names.map((n, i) => ({ name: n, content: contents[i] }));
}

/** Everything in one Markdown file (easy to paste or attach on a phone). JSON files are fenced. */
export function combinedMarkdown(files: PackageFile[]): string {
  return files
    .filter((f) => f.name !== "10_RAW_LIFEOS_BACKUP.json")
    .map((f) => (f.name.endsWith(".json") ? `# ${f.name}\n\n\`\`\`json\n${f.content}\`\`\`\n` : f.content))
    .join("\n\n---\n\n");
}
