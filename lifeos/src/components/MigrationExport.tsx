"use client";
/**
 * "Move to a new AI system": builds the LIFEOS_MIGRATION package from the data the app holds right
 * now (the same nine files + a lossless backup) and lets the user download it as one ZIP, share it
 * (iPhone share sheet → e.g. the Claude app), download one combined Markdown file, or copy the
 * master prompt. Everything happens on the device; nothing is sent anywhere.
 */
import { useMemo, useState } from "react";
import { Download, Share2, FileText, Copy, Check } from "lucide-react";
import { useStore, useSettings } from "@/lib/store/store";
import { nowInZone } from "@/lib/dates";
import { buildMigrationPackage, combinedMarkdown, PACKAGE_DIR } from "@/lib/migration/package";
import { zipFiles } from "@/lib/zip";
import { Button } from "./ui";

function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export function MigrationExport() {
  const db = useStore((s) => s.db);
  const mode = useStore((s) => s.mode);
  const toast = useStore((s) => s.toast);
  const settings = useSettings();
  const [copied, setCopied] = useState(false);
  const today = nowInZone(settings?.timezone || "Asia/Jerusalem").date;

  const counts = useMemo(
    () => ({
      goals: Object.keys(db.goals).length,
      tasks: Object.keys(db.tasks).length,
      habits: Object.keys(db.habits).length,
      meals: Object.keys(db.meals).length,
      finance: Object.keys(db.financeEntries).length,
    }),
    [db],
  );

  const build = () => buildMigrationPackage({ db: useStore.getState().db, today, nowIso: new Date().toISOString(), mode });
  const zipBlob = () => {
    const files = build();
    return new Blob([zipFiles(files.map((f) => ({ name: `${PACKAGE_DIR}/${f.name}`, content: f.content })))], { type: "application/zip" });
  };
  const zipName = `LIFEOS_MIGRATION-${today}.zip`;

  async function share() {
    const file = new File([zipBlob()], zipName, { type: "application/zip" });
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: "LifeOS — חבילת העברה" });
      else save(file, zipName);
    } catch (e) {
      if ((e as Error).name !== "AbortError") toast("השיתוף נכשל — נסה הורדה", "error");
    }
  }

  async function copyPrompt() {
    const prompt = build().find((f) => f.name.startsWith("08_"))!.content;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast("ההעתקה נחסמה בדפדפן — אפשר להוריד קובץ במקום", "error");
    }
  }

  const canShareFiles = typeof navigator !== "undefined" && "canShare" in navigator;

  return (
    <div className="space-y-3">
      <p className="text-body text-ink-2">
        כל הנתונים שלך (מטרות, משימות, הרגלים, אוכל, כסף והשבוע), הסבר על המערכת, ופרומפט מוכן למערכת ה-AI החדשה, בקובץ אחד.
      </p>
      <p className="tnum text-footnote text-ink-3">
        ייכלל עכשיו: {counts.goals} מטרות · {counts.tasks} משימות · {counts.habits} הרגלים · {counts.meals} מתכונים · {counts.finance} רישומים כספיים
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => save(zipBlob(), zipName)}>
          <Download size={16} /> הורדת החבילה (ZIP)
        </Button>
        {canShareFiles && (
          <Button onClick={() => void share()}>
            <Share2 size={16} /> שיתוף…
          </Button>
        )}
        <Button onClick={() => save(new Blob([combinedMarkdown(build())], { type: "text/markdown;charset=utf-8" }), `LIFEOS_MIGRATION-${today}.md`)}>
          <FileText size={16} /> קובץ אחד (Markdown)
        </Button>
        <Button variant="ghost" onClick={() => void copyPrompt()}>
          {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "הועתק" : "העתקת הפרומפט"}
        </Button>
      </div>
      <p className="text-footnote text-ink-3">
        הכול נבנה במכשיר ולא נשלח לשום מקום. הסיסמה, המפתחות ותמונות ההוכחה לא נכללים בחבילה. באייפון, ״שיתוף״ מאפשר לשלוח את החבילה ישירות לאפליקציית Claude, לקבצים או למייל.
      </p>
    </div>
  );
}
