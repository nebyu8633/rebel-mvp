import { describe, expect, it } from "vitest";
import { crc32, zipFiles } from "../zip";
import { buildMigrationPackage, combinedMarkdown } from "../migration/package";
import { buildSeed } from "../seed";
import { hydrate } from "../store/repo";
import { emptyDB, type CollectionName, type DB } from "../types";
import { task, T0 } from "./helpers";

const TODAY = "2026-12-21"; // Monday

function seeded(): DB {
  const db = emptyDB();
  for (const [c, e] of buildSeed(db, "2026-11-01", "Asia/Jerusalem", T0)) (db[c] as Record<string, unknown>)[(e as { id: string }).id] = e;
  db.settings.settings = { ...db.settings.settings, displayName: "בדיקה", availability: [120, 60, null, null, null, null, null] };
  db.tasks.t1 = task({ id: "t1", title: "להתקשר לבנק", date: TODAY, startTime: "10:00", priority: "high", goalId: "goal-portfolio" });
  db.tasks.t2 = task({ id: "t2", title: "משימה ישנה", date: "2026-12-10" });
  db.tasks.t3 = task({ id: "t3", title: "הושלמה", date: "2026-12-15", status: "completed", completedAt: T0 });
  db.weightLogs.w1 = { id: "w1", date: "2026-12-01", kg: 61.5, note: "", createdAt: T0, updatedAt: T0 };
  db.financeEntries.e1 = { id: "e1", accountId: "acct-portfolio", date: "2026-11-01", kind: "valuation", amount: 4000, note: "", createdAt: T0, updatedAt: T0 };
  db.financeEntries.e2 = { id: "e2", accountId: "acct-portfolio", date: "2026-12-01", kind: "deposit", amount: 500, note: "חודשי", createdAt: T0, updatedAt: T0 };
  db.habits.h1 = { id: "h1", title: "מים", goalId: null, frequency: { type: "daily" }, startDate: "2026-11-01", paused: false, reminderTime: null, order: 0, createdAt: T0, updatedAt: T0 };
  db.messages.m1 = { id: "m1", goalId: "goal-weight", role: "user", text: "אני שוקל 60 ורוצה 70", question: null, answerKey: null, source: "basic", createdAt: T0, updatedAt: T0 };
  return db;
}

describe("zip writer", () => {
  it("CRC-32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789")).toString(16)).toBe("cbf43926");
  });
  it("writes local headers, a central directory and an end record with UTF-8 names", () => {
    const z = zipFiles([{ name: "א/1.md", content: "שלום" }, { name: "b.json", content: "{}" }], new Date(2026, 11, 21, 10, 0, 0));
    const dv = new DataView(z.buffer);
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    expect(dv.getUint16(6, true) & 0x0800).toBe(0x0800);
    const end = z.length - 22;
    expect(dv.getUint32(end, true)).toBe(0x06054b50);
    expect(dv.getUint16(end + 10, true)).toBe(2);
    const cdOffset = dv.getUint32(end + 16, true);
    expect(dv.getUint32(cdOffset, true)).toBe(0x02014b50);
  });
});

describe("migration package (from the app's own data)", () => {
  const db = seeded();
  const files = buildMigrationPackage({ db, today: TODAY, nowIso: "2026-12-21T08:00:00.000Z", mode: "local" });
  const get = (prefix: string) => files.find((f) => f.name.startsWith(prefix))!.content;

  it("has the nine requested files plus a lossless backup", () => {
    expect(files.map((f) => f.name.slice(0, 3))).toEqual(["01_", "02_", "03_", "04_", "05_", "06_", "07_", "08_", "09_", "10_"]);
  });
  it("never prints placeholders like undefined / NaN / [object Object]", () => {
    for (const f of files) expect(f.content, f.name).not.toMatch(/undefined|NaN|\[object Object\]/);
  });
  it("uses the stored values and marks what is missing", () => {
    expect(get("01_")).toContain("בדיקה");
    expect(get("01_")).toContain("61.5 ק״ג");
    expect(get("02_")).toContain("חופש תנועה ועצמאות");
    expect(get("02_")).toContain("אני שוקל 60 ורוצה 70"); // the planning conversation is preserved
    expect(get("05_")).toContain("4,500"); // 4000 valuation + 500 deposit
    expect(get("06_")).toContain("כל שבוע ביום שלישי");
    expect(get("06_")).toContain("2 שעות"); // Sunday availability 120 min
    expect(get("01_")).toContain("חסר");
  });
  it("03 is valid JSON with today's view, overdue items and every task", () => {
    const j = JSON.parse(get("03_"));
    expect(j.views.today.map((i: { title: string }) => i.title)).toContain("להתקשר לבנק");
    expect(j.views.overdue.map((i: { title: string }) => i.title)).toContain("משימה ישנה");
    expect(j.tasks).toHaveLength(Object.keys(db.tasks).length);
    expect(j.counts.completedOneOff).toBe(1);
  });
  it("the master prompt embeds a snapshot and the rules", () => {
    const p = get("08_");
    expect(p).toContain("לקנות אופנוע");
    expect(p).toContain("שאל שאלה אחת בכל פעם");
  });
  it("the raw backup restores the exact same records", () => {
    const raw = JSON.parse(get("10_"));
    const { db: back, invalid } = hydrate(raw.db as Partial<Record<CollectionName, Record<string, unknown>>>);
    expect(invalid).toEqual([]);
    expect(back.tasks).toEqual(db.tasks);
    expect(back.goals).toEqual(db.goals);
  });
  it("an empty account still produces a complete, honest package", () => {
    const empty = buildMigrationPackage({ db: emptyDB(), today: TODAY, nowIso: "2026-12-21T08:00:00.000Z", mode: null });
    expect(empty).toHaveLength(10);
    for (const f of empty) expect(f.content, f.name).not.toMatch(/undefined|NaN|\[object Object\]/);
    expect(combinedMarkdown(empty)).toContain("# 09 · מלאי נתונים");
  });
});
