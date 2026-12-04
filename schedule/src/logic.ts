// Pure helpers for the teaching-schedule Worker (no D1, no Hono), unit-tested in schedule/tests/logic.test.mjs.

export const MAX_DAYS_PER_BOOKING = 60;
export const STATUSES = ["pending", "confirmed", "cancelled"] as const;
export type Status = typeof STATUSES[number];

/** Today's date in Asia/Bangkok (UTC+7, no DST) as YYYY-MM-DD. */
export function bangkokToday(now: number = Date.now()): string {
  return new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isYmd(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Validates a list of class days: unique, sorted, 1..MAX_DAYS_PER_BOOKING real dates. */
export function normalizeDays(value: unknown): { days?: string[]; error?: string } {
  if (!Array.isArray(value) || value.length === 0) return { error: "เลือกวันสอนอย่างน้อย 1 วัน" };
  if (!value.every(isYmd)) return { error: "รูปแบบวันที่ไม่ถูกต้อง" };
  const days = [...new Set(value as string[])].sort();
  if (days.length > MAX_DAYS_PER_BOOKING) return { error: `เลือกได้ไม่เกิน ${MAX_DAYS_PER_BOOKING} วันต่อรายการ` };
  return { days };
}

/** Trims a free-text field; returns null for empty, undefined when the value is not a string. */
export function text(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed === "" ? null : trimmed;
}

/** Thai short date, e.g. "6 ก.พ. 2570". */
const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
export function thaiDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${THAI_MONTHS[m - 1]} ${y + 543}`;
}

export interface ExportBooking {
  id: string; course_title: string; room_name: string; room_kind: string; instructor_name: string; instructor_email: string | null;
  status: Status; is_private: number; time_text: string | null; note: string | null; admin_note: string | null; days: string[];
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Leading = + - @ would run as a formula in Excel; prefix with a quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const STATUS_TH: Record<Status, string> = { pending: "รอยืนยัน", confirmed: "ยืนยันแล้ว", cancelled: "ยกเลิก" };

/** One row per class day, like the old sheet. UTF-8 BOM so Excel shows Thai correctly. */
export function bookingsCsv(bookings: ExportBooking[]): string {
  const rows: unknown[][] = [["วันที่", "ห้อง", "หลักสูตร", "อาจารย์", "สถานะ", "คลาสส่วนตัว", "เวลา", "หมายเหตุอาจารย์", "หมายเหตุแอดมิน", "รหัสรายการ"]];
  const flat = bookings.flatMap(b => b.days.map(day => ({ b, day })))
    .sort((x, y) => x.day.localeCompare(y.day) || x.b.room_name.localeCompare(y.b.room_name));
  for (const { b, day } of flat) {
    rows.push([day, b.room_name, b.course_title, b.instructor_name, STATUS_TH[b.status], b.is_private ? "ใช่" : "", b.time_text, b.note, b.admin_note, b.id]);
  }
  return "﻿" + rows.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * Maps a booking to a Netprime `training_sessions` row (backend/schema.sql + migration 0030) for the later merge.
 * Confirmed public classes become drafts so staff still set price and capacity before opening them;
 * private and cancelled bookings are not sold on the site and map to null.
 */
export function toNetprimeSession(b: ExportBooking): Record<string, unknown> | null {
  if (b.status !== "confirmed" || b.is_private) return null;
  const days = [...b.days].sort();
  const consecutive = days.every((d, i) => i === 0 || Date.parse(`${d}T00:00:00Z`) - Date.parse(`${days[i - 1]}T00:00:00Z`) === 86400_000);
  return {
    title: b.course_title,
    start_date: days[0],
    end_date: days[days.length - 1],
    session_dates: consecutive ? null : JSON.stringify(days),
    time_text: b.time_text,
    mode: b.room_kind === "online" ? "online" : "classroom",
    location: b.room_name,
    instructor_name: b.instructor_name,
    instructor_email: b.instructor_email,
    status: "draft",
    source_booking_id: b.id
  };
}
