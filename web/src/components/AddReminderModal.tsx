"use client";

import { useState } from "react";
import { zonedDateTimeToUtcMillis } from "@/lib/timezone";
import type { Priority, TaskCategory } from "@/lib/types";
import { toDateInputValue, toDateTimeInputValue } from "./format";

export default function AddReminderModal({
  open,
  timeZone,
  onClose,
  onSave
}: {
  open: boolean;
  timeZone: string;
  onClose: () => void;
  onSave: (payload: {
    title: string;
    sender: string;
    taskCategory: TaskCategory | "AUTO";
    priority: Priority;
    sourceSentence: string;
    deadlineMillis: number;
    hasTime: boolean;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [sender, setSender] = useState("");
  const [category, setCategory] = useState<TaskCategory | "AUTO">("AUTO");
  const [priority, setPriority] = useState<Priority>("MEDIUM");
  const [dateOnly, setDateOnly] = useState(false);
  const [dateVal, setDateVal] = useState(() => toDateInputValue(Date.now() + 3600_000, timeZone));
  const [when, setWhen] = useState(() => toDateTimeInputValue(Date.now() + 3600_000, timeZone));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    let deadlineMillis: number | null = null;
    if (dateOnly) {
      const [y, m, d] = dateVal.split("-").map(Number);
      deadlineMillis = zonedDateTimeToUtcMillis(y, m, d, 23, 59, timeZone);
    } else {
      const [dp, tp] = when.split("T");
      const [y, m, d] = (dp ?? "").split("-").map(Number);
      const [hr, min] = (tp ?? "").split(":").map(Number);
      deadlineMillis = zonedDateTimeToUtcMillis(y, m, d, hr, min, timeZone);
    }
    if (!deadlineMillis || !Number.isFinite(deadlineMillis)) return;

    setSaving(true);
    try {
      await onSave({
        title: title.trim(),
        sender: sender.trim(),
        taskCategory: category,
        priority,
        sourceSentence: note.trim(),
        deadlineMillis,
        hasTime: !dateOnly
      });
      setTitle("");
      setSender("");
      setNote("");
      setDateOnly(false);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void handleSubmit(e)}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <h2>Add reminder</h2>
          <button type="button" className="icon-close" onClick={onClose}>&times;</button>
        </div>
        <div className="field">
          <label>Title</label>
          <input required placeholder="e.g. Submit DBMS assignment" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field-row">
          <div className="field">
            <label>Category</label>
            <select value={category} onChange={(e) => setCategory(e.target.value as TaskCategory | "AUTO")}>
              <option value="AUTO">Auto-detect</option>
              <option value="ASSESSMENT">Assessment / Exam</option>
              <option value="INTERVIEW">Placement / Interview</option>
              <option value="MEETING">Meeting</option>
              <option value="PAYMENT">Bill / Payment</option>
              <option value="IMPORTANT_WORK">Task</option>
            </select>
          </div>
          <div className="field">
            <label>Priority</label>
            <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label>Due</label>
          <label className="mail-toggle" style={{ marginBottom: 6 }}>
            <input type="checkbox" checked={dateOnly} onChange={(e) => setDateOnly(e.target.checked)} />
            Date only (no specific time)
          </label>
          {dateOnly ? (
            <input type="date" required value={dateVal} onChange={(e) => setDateVal(e.target.value)} />
          ) : (
            <input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} />
          )}
        </div>
        <div className="field">
          <label>Source / Sender (optional)</label>
          <input placeholder="e.g. Placement cell" value={sender} onChange={(e) => setSender(e.target.value)} />
        </div>
        <div className="field">
          <label>Note (optional)</label>
          <textarea rows={2} placeholder="Short note about this deadline" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving…" : "Save reminder"}
          </button>
        </div>
      </form>
    </div>
  );
}
