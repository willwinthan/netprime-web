// Netprime teaching schedule: a small stand-alone Worker that replaces the shared Google Sheet.
// Instructors open a personal link (token in the URL fragment), pick free room-days and send them to admins.
// Static UI lives in schedule/public; everything under /api runs here. Data model: migrations/0001_init.sql.
import { Hono, type Context } from "hono";
import {
  STATUSES, type ExportBooking, type Status, bangkokToday, bookingsCsv, isYmd, normalizeDays, text, thaiDate, toNetprimeSession
} from "./logic";

interface Env { DB: D1Database; ASSETS: Fetcher }
interface Person { id: string; name: string; email: string | null; phone: string | null; role: "instructor" | "admin"; active: number }
type Ctx = Context<{ Bindings: Env; Variables: { me: Person } }>;

const app = new Hono<{ Bindings: Env; Variables: { me: Person } }>();

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function audit(c: Ctx, action: string, entity: string, entityId: string | null, detail?: unknown) {
  await c.env.DB.prepare("INSERT INTO audit_log (person_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(c.get("me")?.id ?? null, action, entity, entityId, detail === undefined ? null : JSON.stringify(detail)).run();
}

const body = async (c: Ctx): Promise<Record<string, unknown>> => {
  const value = await c.req.json().catch(() => null);
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
};

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "เกิดข้อผิดพลาดในระบบ ลองใหม่อีกครั้ง" }, 500);
});

// ---------- Auth: personal link token -> person ----------
app.use("/api/*", async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (token.length < 20) return c.json({ error: "ลิงก์ไม่ถูกต้อง ขอลิงก์ใหม่จากแอดมิน" }, 401);
  const me = await c.env.DB.prepare("SELECT id, name, email, phone, role, active FROM people WHERE token_hash = ? AND active = 1")
    .bind(await sha256Hex(token)).first<Person>();
  if (!me) return c.json({ error: "ลิงก์นี้ใช้ไม่ได้แล้ว ขอลิงก์ใหม่จากแอดมิน" }, 401);
  c.set("me", me);
  c.executionCtx.waitUntil(c.env.DB.prepare(`UPDATE people SET last_seen_at = CURRENT_TIMESTAMP
    WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < datetime('now', '-10 minutes'))`).bind(me.id).run());
  await next();
});

const isAdmin = (c: Ctx) => c.get("me").role === "admin";

app.use("/api/admin/*", async (c, next) => {
  if (!isAdmin(c)) return c.json({ error: "เฉพาะแอดมิน" }, 403);
  await next();
});

app.get("/api/me", c => c.json({ me: c.get("me"), today: bangkokToday() }));

// ---------- Board ----------
interface BookingRow {
  id: string; instructor_id: string; instructor_name: string; instructor_email: string | null; course_title: string;
  room_id: string; room_name: string; room_kind: string; status: Status; is_private: number; time_text: string | null;
  note: string | null; admin_note: string | null; created_at: string; updated_at: string; days: string[];
}

const BOOKING_SELECT = `SELECT b.id, b.instructor_id, p.name AS instructor_name, p.email AS instructor_email, b.course_title,
  b.room_id, r.name AS room_name, r.kind AS room_kind, b.status, b.is_private, b.time_text, b.note, b.admin_note, b.created_at, b.updated_at,
  (SELECT json_group_array(day) FROM (SELECT day FROM booking_days WHERE booking_id = b.id ORDER BY day)) AS days_json
  FROM bookings b JOIN people p ON p.id = b.instructor_id JOIN rooms r ON r.id = b.room_id`;

async function loadBookings(db: D1Database, where: string, ...binds: unknown[]): Promise<BookingRow[]> {
  const rows = await db.prepare(`${BOOKING_SELECT} ${where}`).bind(...binds).all<BookingRow & { days_json: string }>();
  return rows.results.map(({ days_json, ...row }) => ({ ...row, days: JSON.parse(days_json) as string[] }));
}

/** What another instructor may see of a booking: no notes. */
function forViewer(c: Ctx, b: BookingRow) {
  if (isAdmin(c) || b.instructor_id === c.get("me").id) return b;
  const { note: _n, admin_note: _a, instructor_email: _e, ...rest } = b;
  return rest;
}

app.get("/api/board", async c => {
  const from = c.req.query("from"), to = c.req.query("to");
  if (!isYmd(from) || !isYmd(to) || from > to) return c.json({ error: "ช่วงวันที่ไม่ถูกต้อง" }, 400);
  if (Date.parse(to) - Date.parse(from) > 120 * 86400_000) return c.json({ error: "ดูได้ครั้งละไม่เกิน 120 วัน" }, 400);
  const db = c.env.DB;
  const [rooms, holidays, courses, bookings] = await Promise.all([
    db.prepare("SELECT id, name, kind, max_classes FROM rooms WHERE active = 1 ORDER BY sort, name").all(),
    db.prepare("SELECT day, name FROM holidays WHERE day BETWEEN ? AND ? ORDER BY day").bind(from, to).all(),
    db.prepare("SELECT title FROM courses WHERE active = 1 ORDER BY title").all<{ title: string }>(),
    loadBookings(db, `WHERE b.status != 'cancelled' AND EXISTS (SELECT 1 FROM booking_days d WHERE d.booking_id = b.id AND d.day BETWEEN ? AND ?)
      ORDER BY b.created_at`, from, to)
  ]);
  const people = isAdmin(c)
    ? (await db.prepare("SELECT id, name, role FROM people WHERE active = 1 ORDER BY name").all()).results
    : undefined;
  return c.json({
    rooms: rooms.results, holidays: holidays.results, courses: courses.results.map(r => r.title),
    bookings: bookings.map(b => forViewer(c, b)), people
  });
});

app.get("/api/my-bookings", async c => {
  const rows = await loadBookings(c.env.DB, `WHERE b.instructor_id = ? AND EXISTS
    (SELECT 1 FROM booking_days d WHERE d.booking_id = b.id AND d.day >= date(?, '-60 days')) ORDER BY b.created_at DESC LIMIT 200`,
  c.get("me").id, bangkokToday());
  return c.json({ bookings: rows });
});

// ---------- Booking writes ----------
interface Room { id: string; name: string; max_classes: number; active: number }

/** Days on which the room has no free class slot left (ignoring `excludeId`). */
async function fullDays(db: D1Database, room: Room, days: string[], excludeId: string): Promise<string[]> {
  if (days.length === 0) return [];
  const rows = await db.prepare(`SELECT d.day, COUNT(*) AS n FROM booking_days d JOIN bookings b ON b.id = d.booking_id
    WHERE b.room_id = ? AND b.status != 'cancelled' AND b.id != ? AND d.day IN (SELECT value FROM json_each(?))
    GROUP BY d.day`).bind(room.id, excludeId, JSON.stringify(days)).all<{ day: string; n: number }>();
  return rows.results.filter(r => r.n >= room.max_classes).map(r => r.day).sort();
}

/** Inserts a day only while the room still has a free slot, so two people booking at once cannot overfill it. */
const insertDay = (db: D1Database, bookingId: string, roomId: string, day: string) => db.prepare(
  `INSERT INTO booking_days (booking_id, day) SELECT ?1, ?2 WHERE
   (SELECT COUNT(*) FROM booking_days d JOIN bookings b ON b.id = d.booking_id
     WHERE d.day = ?2 AND b.room_id = ?3 AND b.status != 'cancelled' AND b.id != ?1)
   < (SELECT max_classes FROM rooms WHERE id = ?3)`).bind(bookingId, day, roomId);

const countDays = async (db: D1Database, id: string) =>
  (await db.prepare("SELECT COUNT(*) AS n FROM booking_days WHERE booking_id = ?").bind(id).first<{ n: number }>())?.n ?? 0;

const fullMessage = (room: Room, days: string[]) => `${room.name} เต็มแล้วในวันที่ ${days.map(thaiDate).join(", ")} เลือกห้องหรือวันอื่น`;

/** Instructor-only rules: no past days, no holidays. Admins may override both. */
async function instructorDayRules(c: Ctx, days: string[]): Promise<string | null> {
  if (isAdmin(c)) return null;
  const today = bangkokToday();
  if (days.some(d => d < today)) return "ลงตารางย้อนหลังไม่ได้";
  const hit = await c.env.DB.prepare("SELECT day, name FROM holidays WHERE day IN (SELECT value FROM json_each(?)) ORDER BY day")
    .bind(JSON.stringify(days)).all<{ day: string; name: string }>();
  if (hit.results.length) return `ตรงกับวันหยุด: ${hit.results.map(h => `${thaiDate(h.day)} (${h.name})`).join(", ")} หากต้องสอนจริงให้ติดต่อแอดมิน`;
  return null;
}

async function activeRoom(db: D1Database, id: unknown): Promise<Room | null> {
  if (typeof id !== "string") return null;
  return db.prepare("SELECT id, name, max_classes, active FROM rooms WHERE id = ? AND active = 1").bind(id).first<Room>();
}

async function ensureCourse(db: D1Database, title: string) {
  await db.prepare("INSERT OR IGNORE INTO courses (id, title) VALUES (?, ?)").bind(newId("crs"), title).run();
}

app.post("/api/bookings", async c => {
  const db = c.env.DB;
  const me = c.get("me");
  const input = await body(c);
  const course = text(input.course_title, 120);
  if (!course) return c.json({ error: "ระบุหลักสูตร" }, 400);
  const room = await activeRoom(db, input.room_id);
  if (!room) return c.json({ error: "เลือกห้อง" }, 400);
  const { days, error } = normalizeDays(input.days);
  if (!days) return c.json({ error }, 400);
  const rule = await instructorDayRules(c, days);
  if (rule) return c.json({ error: rule }, 400);

  let instructorId = me.id;
  let status: Status = "pending";
  if (isAdmin(c)) {
    if (typeof input.instructor_id === "string" && input.instructor_id !== me.id) {
      const person = await db.prepare("SELECT id FROM people WHERE id = ? AND active = 1").bind(input.instructor_id).first();
      if (!person) return c.json({ error: "ไม่พบอาจารย์" }, 400);
      instructorId = input.instructor_id;
    }
    if (input.status === "confirmed") status = "confirmed";
  }
  const full = await fullDays(db, room, days, "");
  if (full.length) return c.json({ error: fullMessage(room, full), full_days: full }, 409);

  const id = newId("bk");
  await db.batch([
    db.prepare(`INSERT INTO bookings (id, instructor_id, course_title, room_id, status, is_private, time_text, note, admin_note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, instructorId, course, room.id, status, input.is_private ? 1 : 0,
      text(input.time_text, 60) ?? null, text(input.note, 1000) ?? null, isAdmin(c) ? text(input.admin_note, 1000) ?? null : null, me.id),
    ...days.map(day => insertDay(db, id, room.id, day))
  ]);
  if (await countDays(db, id) !== days.length) {
    // Someone took a slot between the check and the insert.
    await db.batch([db.prepare("DELETE FROM booking_days WHERE booking_id = ?").bind(id), db.prepare("DELETE FROM bookings WHERE id = ?").bind(id)]);
    const nowFull = await fullDays(db, room, days, "");
    return c.json({ error: fullMessage(room, nowFull.length ? nowFull : days), full_days: nowFull }, 409);
  }
  await ensureCourse(db, course);
  await audit(c, "create", "booking", id, { course, room: room.id, days, status, instructor_id: instructorId });
  const [booking] = await loadBookings(db, "WHERE b.id = ?", id);
  return c.json({ booking }, 201);
});

async function ownedOrAdmin(c: Ctx, id: string): Promise<BookingRow | Response> {
  const [booking] = await loadBookings(c.env.DB, "WHERE b.id = ?", id);
  if (!booking) return c.json({ error: "ไม่พบรายการ" }, 404);
  if (isAdmin(c)) return booking;
  if (booking.instructor_id !== c.get("me").id) return c.json({ error: "แก้ไขได้เฉพาะรายการของคุณ" }, 403);
  if (booking.status !== "pending") return c.json({ error: "รายการนี้แอดมินยืนยันแล้ว หากต้องเปลี่ยนให้ติดต่อแอดมิน" }, 403);
  return booking;
}

app.patch("/api/bookings/:id", async c => {
  const db = c.env.DB;
  const found = await ownedOrAdmin(c, c.req.param("id"));
  if (found instanceof Response) return found;
  const booking = found;
  const input = await body(c);
  const admin = isAdmin(c);

  // 1. Room and days (capacity-checked, reverted if a slot was taken meanwhile).
  const room = "room_id" in input ? await activeRoom(db, input.room_id) : await db.prepare("SELECT id, name, max_classes, active FROM rooms WHERE id = ?").bind(booking.room_id).first<Room>();
  if (!room) return c.json({ error: "เลือกห้อง" }, 400);
  let days = booking.days;
  if ("days" in input) {
    const parsed = normalizeDays(input.days);
    if (!parsed.days) return c.json({ error: parsed.error }, 400);
    days = parsed.days;
    const added = days.filter(d => !booking.days.includes(d));
    const rule = await instructorDayRules(c, added.length ? added : []);
    if (rule) return c.json({ error: rule }, 400);
    if (!admin && booking.days.some(d => !days.includes(d) && d < bangkokToday())) return c.json({ error: "แก้วันที่ผ่านมาแล้วไม่ได้" }, 400);
  }
  let status: Status = booking.status;
  if (admin && "status" in input) {
    if (!STATUSES.includes(input.status as Status)) return c.json({ error: "สถานะไม่ถูกต้อง" }, 400);
    status = input.status as Status;
  }
  const placeChanged = room.id !== booking.room_id || days.join() !== booking.days.join();
  const reactivated = booking.status === "cancelled" && status !== "cancelled";
  if (status !== "cancelled" && (placeChanged || reactivated)) {
    const full = await fullDays(db, room, days, booking.id);
    if (full.length) return c.json({ error: fullMessage(room, full), full_days: full }, 409);
  }
  if (placeChanged) {
    await db.batch([
      db.prepare("UPDATE bookings SET room_id = ? WHERE id = ?").bind(room.id, booking.id),
      db.prepare("DELETE FROM booking_days WHERE booking_id = ?").bind(booking.id),
      ...days.map(day => status === "cancelled"
        ? db.prepare("INSERT INTO booking_days (booking_id, day) VALUES (?, ?)").bind(booking.id, day)
        : insertDay(db, booking.id, room.id, day))
    ]);
    if (await countDays(db, booking.id) !== days.length) {
      await db.batch([
        db.prepare("UPDATE bookings SET room_id = ? WHERE id = ?").bind(booking.room_id, booking.id),
        db.prepare("DELETE FROM booking_days WHERE booking_id = ?").bind(booking.id),
        ...booking.days.map(day => db.prepare("INSERT INTO booking_days (booking_id, day) VALUES (?, ?)").bind(booking.id, day))
      ]);
      return c.json({ error: `${room.name} เพิ่งถูกจองไปบางวัน ลองเลือกใหม่` }, 409);
    }
  }

  // 2. Plain fields.
  const sets: string[] = [], binds: unknown[] = [];
  const set = (col: string, value: unknown) => { sets.push(`${col} = ?`); binds.push(value); };
  if ("course_title" in input) {
    const course = text(input.course_title, 120);
    if (!course) return c.json({ error: "ระบุหลักสูตร" }, 400);
    set("course_title", course);
    await ensureCourse(db, course);
  }
  if ("is_private" in input) set("is_private", input.is_private ? 1 : 0);
  if ("time_text" in input) set("time_text", text(input.time_text, 60) ?? null);
  if ("note" in input) set("note", text(input.note, 1000) ?? null);
  if (admin) {
    if (status !== booking.status) set("status", status);
    if ("admin_note" in input) set("admin_note", text(input.admin_note, 1000) ?? null);
    if (typeof input.instructor_id === "string" && input.instructor_id !== booking.instructor_id) {
      const person = await db.prepare("SELECT id FROM people WHERE id = ? AND active = 1").bind(input.instructor_id).first();
      if (!person) return c.json({ error: "ไม่พบอาจารย์" }, 400);
      set("instructor_id", input.instructor_id);
    }
  }
  if (sets.length) {
    const guard = admin ? "" : " AND status = 'pending'";
    const res = await db.prepare(`UPDATE bookings SET ${sets.join(", ")}, updated_at = CURRENT_TIMESTAMP WHERE id = ?${guard}`)
      .bind(...binds, booking.id).run();
    if (!res.meta.changes) return c.json({ error: "แอดมินเพิ่งยืนยันรายการนี้ การแก้ไขยังไม่ถูกบันทึก" }, 409);
  } else if (placeChanged) {
    await db.prepare("UPDATE bookings SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(booking.id).run();
  }
  const { days: _d, ...changes } = input;
  await audit(c, "update", "booking", booking.id, { ...changes, ...(placeChanged ? { room_id: room.id, days } : {}) });
  const [updated] = await loadBookings(db, "WHERE b.id = ?", booking.id);
  return c.json({ booking: updated });
});

/** Cancelling keeps the row (status cancelled) so history is never lost. */
app.post("/api/bookings/:id/cancel", async c => {
  const found = await ownedOrAdmin(c, c.req.param("id"));
  if (found instanceof Response) return found;
  if (found.status === "cancelled") return c.json({ booking: found });
  // Only admins write admin_note; an instructor's reason is ignored.
  const reason = isAdmin(c) ? text((await body(c)).reason, 500) ?? null : null;
  const guard = isAdmin(c) ? "" : " AND status = 'pending'";
  const res = await c.env.DB.prepare(`UPDATE bookings SET status = 'cancelled', admin_note = COALESCE(?, admin_note), updated_at = CURRENT_TIMESTAMP
    WHERE id = ?${guard}`).bind(reason, found.id).run();
  if (!res.meta.changes) return c.json({ error: "แอดมินเพิ่งยืนยันรายการนี้ หากต้องยกเลิกให้ติดต่อแอดมิน" }, 409);
  await audit(c, "cancel", "booking", found.id, { reason });
  const [booking] = await loadBookings(c.env.DB, "WHERE b.id = ?", found.id);
  return c.json({ booking });
});

// ---------- Admin ----------
/** Pending requests, each with the instructor's other classes on the same days (teaching two rooms at once). */
app.get("/api/admin/requests", async c => {
  const db = c.env.DB;
  const bookings = await loadBookings(db, "WHERE b.status = 'pending' ORDER BY b.created_at");
  const clashes = await db.prepare(`SELECT d1.booking_id AS id, d1.day, b2.course_title, r.name AS room_name
    FROM booking_days d1 JOIN bookings b1 ON b1.id = d1.booking_id
    JOIN bookings b2 ON b2.instructor_id = b1.instructor_id AND b2.id != b1.id AND b2.status != 'cancelled'
    JOIN booking_days d2 ON d2.booking_id = b2.id AND d2.day = d1.day JOIN rooms r ON r.id = b2.room_id
    WHERE b1.status = 'pending' ORDER BY d1.day`).all<{ id: string; day: string; course_title: string; room_name: string }>();
  return c.json({ bookings: bookings.map(b => ({ ...b, clashes: clashes.results.filter(x => x.id === b.id).map(({ id: _id, ...x }) => x) })) });
});

app.get("/api/admin/people", async c => {
  const rows = await c.env.DB.prepare(`SELECT p.id, p.name, p.email, p.phone, p.role, p.active, p.last_seen_at, p.created_at,
    p.token_hash IS NOT NULL AS has_link, p.token_created_at,
    (SELECT COUNT(*) FROM bookings b WHERE b.instructor_id = p.id AND b.status != 'cancelled') AS bookings
    FROM people p ORDER BY p.active DESC, p.role, p.name`).all();
  return c.json({ people: rows.results });
});

function personFields(input: Record<string, unknown>, partial: boolean): { values?: Record<string, unknown>; error?: string } {
  const values: Record<string, unknown> = {};
  if (!partial || "name" in input) {
    const name = text(input.name, 120);
    if (!name) return { error: "ระบุชื่อ" };
    values.name = name;
  }
  if ("email" in input) {
    const email = text(input.email, 200) ?? null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "อีเมลไม่ถูกต้อง" };
    values.email = email ? email.toLowerCase() : null;
  }
  if ("phone" in input) values.phone = text(input.phone, 40) ?? null;
  if ("role" in input) {
    if (input.role !== "instructor" && input.role !== "admin") return { error: "บทบาทไม่ถูกต้อง" };
    values.role = input.role;
  }
  if ("active" in input) values.active = input.active ? 1 : 0;
  return { values };
}

const duplicateEmail = (err: unknown) => String(err).includes("UNIQUE") ? "อีเมลนี้มีในระบบแล้ว" : null;

app.post("/api/admin/people", async c => {
  const { values, error } = personFields(await body(c), false);
  if (!values) return c.json({ error }, 400);
  const id = newId("ppl");
  try {
    await c.env.DB.prepare("INSERT INTO people (id, name, email, phone, role) VALUES (?, ?, ?, ?, ?)")
      .bind(id, values.name, values.email ?? null, values.phone ?? null, values.role ?? "instructor").run();
  } catch (err) {
    const dup = duplicateEmail(err);
    if (dup) return c.json({ error: dup }, 409);
    throw err;
  }
  await audit(c, "create", "person", id, values);
  return c.json({ id }, 201);
});

app.patch("/api/admin/people/:id", async c => {
  const id = c.req.param("id");
  const { values, error } = personFields(await body(c), true);
  if (!values) return c.json({ error }, 400);
  if (id === c.get("me").id && (values.active === 0 || values.role === "instructor")) return c.json({ error: "ปิดหรือลดสิทธิ์บัญชีตัวเองไม่ได้" }, 400);
  const keys = Object.keys(values);
  if (!keys.length) return c.json({ error: "ไม่มีข้อมูลที่ต้องแก้ไข" }, 400);
  try {
    const res = await c.env.DB.prepare(`UPDATE people SET ${keys.map(k => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map(k => values[k]), id).run();
    if (!res.meta.changes) return c.json({ error: "ไม่พบรายชื่อ" }, 404);
  } catch (err) {
    const dup = duplicateEmail(err);
    if (dup) return c.json({ error: dup }, 409);
    throw err;
  }
  await audit(c, "update", "person", id, values);
  return c.json({ ok: true });
});

/** Issues a new personal link; the old one stops working. The token is returned once and never stored. */
app.post("/api/admin/people/:id/link", async c => {
  const id = c.req.param("id");
  const token = newToken();
  const res = await c.env.DB.prepare("UPDATE people SET token_hash = ?, token_created_at = CURRENT_TIMESTAMP WHERE id = ? AND active = 1")
    .bind(await sha256Hex(token), id).run();
  if (!res.meta.changes) return c.json({ error: "ไม่พบรายชื่อ หรือถูกปิดใช้งาน" }, 404);
  await audit(c, "issue_link", "person", id);
  return c.json({ link: `${new URL(c.req.url).origin}/#t=${token}` });
});

app.get("/api/admin/rooms", async c =>
  c.json({ rooms: (await c.env.DB.prepare("SELECT * FROM rooms ORDER BY sort, name").all()).results }));

function roomFields(input: Record<string, unknown>, partial: boolean): { values?: Record<string, unknown>; error?: string } {
  const values: Record<string, unknown> = {};
  if (!partial || "name" in input) {
    const name = text(input.name, 60);
    if (!name) return { error: "ระบุชื่อห้อง" };
    values.name = name;
  }
  if (!partial || "kind" in input) {
    const kind = input.kind ?? "room";
    if (kind !== "room" && kind !== "online") return { error: "ประเภทห้องไม่ถูกต้อง" };
    values.kind = kind;
  }
  if (!partial || "max_classes" in input) {
    const n = Number(input.max_classes ?? 1);
    if (!Number.isInteger(n) || n < 1 || n > 10) return { error: "จำนวนคลาสต่อวันต้องเป็น 1–10" };
    values.max_classes = n;
  }
  if ("sort" in input) values.sort = Number.isInteger(input.sort) ? input.sort : 0;
  if ("active" in input) values.active = input.active ? 1 : 0;
  return { values };
}

app.post("/api/admin/rooms", async c => {
  const { values, error } = roomFields(await body(c), false);
  if (!values) return c.json({ error }, 400);
  const id = newId("room");
  await c.env.DB.prepare("INSERT INTO rooms (id, name, kind, max_classes, sort) VALUES (?, ?, ?, ?, ?)")
    .bind(id, values.name, values.kind, values.max_classes, values.sort ?? 99).run();
  await audit(c, "create", "room", id, values);
  return c.json({ id }, 201);
});

app.patch("/api/admin/rooms/:id", async c => {
  const { values, error } = roomFields(await body(c), true);
  if (!values) return c.json({ error }, 400);
  const keys = Object.keys(values);
  if (!keys.length) return c.json({ error: "ไม่มีข้อมูลที่ต้องแก้ไข" }, 400);
  const res = await c.env.DB.prepare(`UPDATE rooms SET ${keys.map(k => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map(k => values[k]), c.req.param("id")).run();
  if (!res.meta.changes) return c.json({ error: "ไม่พบห้อง" }, 404);
  await audit(c, "update", "room", c.req.param("id"), values);
  return c.json({ ok: true });
});

app.get("/api/admin/holidays", async c =>
  c.json({ holidays: (await c.env.DB.prepare("SELECT day, name FROM holidays WHERE day >= date(?, '-30 days') ORDER BY day").bind(bangkokToday()).all()).results }));

app.post("/api/admin/holidays", async c => {
  const input = await body(c);
  const name = text(input.name, 100);
  if (!isYmd(input.day) || !name) return c.json({ error: "ระบุวันที่และชื่อวันหยุด" }, 400);
  await c.env.DB.prepare("INSERT INTO holidays (day, name) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET name = excluded.name").bind(input.day, name).run();
  await audit(c, "upsert", "holiday", input.day, { name });
  return c.json({ ok: true }, 201);
});

app.delete("/api/admin/holidays/:day", async c => {
  const day = c.req.param("day");
  await c.env.DB.prepare("DELETE FROM holidays WHERE day = ?").bind(day).run();
  await audit(c, "delete", "holiday", day);
  return c.json({ ok: true });
});

app.get("/api/admin/courses", async c =>
  c.json({ courses: (await c.env.DB.prepare("SELECT * FROM courses ORDER BY active DESC, title").all()).results }));

app.post("/api/admin/courses", async c => {
  const input = await body(c);
  const title = text(input.title, 120);
  if (!title) return c.json({ error: "ระบุชื่อหลักสูตร" }, 400);
  const id = newId("crs");
  const res = await c.env.DB.prepare("INSERT OR IGNORE INTO courses (id, title, vendor) VALUES (?, ?, ?)").bind(id, title, text(input.vendor, 60) ?? null).run();
  if (!res.meta.changes) return c.json({ error: "มีหลักสูตรนี้แล้ว" }, 409);
  await audit(c, "create", "course", id, { title });
  return c.json({ id }, 201);
});

app.patch("/api/admin/courses/:id", async c => {
  const input = await body(c);
  if (!("active" in input)) return c.json({ error: "ไม่มีข้อมูลที่ต้องแก้ไข" }, 400);
  await c.env.DB.prepare("UPDATE courses SET active = ? WHERE id = ?").bind(input.active ? 1 : 0, c.req.param("id")).run();
  await audit(c, "update", "course", c.req.param("id"), { active: !!input.active });
  return c.json({ ok: true });
});

app.get("/api/admin/audit", async c => {
  const rows = await c.env.DB.prepare(`SELECT a.*, p.name AS person_name FROM audit_log a LEFT JOIN people p ON p.id = a.person_id
    ORDER BY a.id DESC LIMIT 200`).all();
  return c.json({ entries: rows.results });
});

// ---------- Export (backup + later merge into the Netprime web) ----------
const asExport = (b: BookingRow): ExportBooking => ({
  id: b.id, course_title: b.course_title, room_name: b.room_name, room_kind: b.room_kind, instructor_name: b.instructor_name,
  instructor_email: b.instructor_email, status: b.status, is_private: b.is_private, time_text: b.time_text, note: b.note,
  admin_note: b.admin_note, days: b.days
});

app.get("/api/admin/export.csv", async c => {
  const from = c.req.query("from"), to = c.req.query("to");
  const ranged = isYmd(from) && isYmd(to);
  const rows = ranged
    ? await loadBookings(c.env.DB, "WHERE EXISTS (SELECT 1 FROM booking_days d WHERE d.booking_id = b.id AND d.day BETWEEN ? AND ?)", from, to)
    : await loadBookings(c.env.DB, "");
  const data = rows.map(asExport).map(b => ranged ? { ...b, days: b.days.filter(d => d >= from! && d <= to!) } : b);
  await audit(c, "export", "bookings", null, { format: "csv", from: from ?? null, to: to ?? null });
  return new Response(bookingsCsv(data), { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="teaching-schedule-${bangkokToday()}.csv"`,
    "Cache-Control": "no-store"
  } });
});

/** Full dump: every table except token hashes, plus each booking mapped to a Netprime training_sessions row. */
app.get("/api/admin/export.json", async c => {
  const db = c.env.DB;
  const [people, rooms, courses, holidays, auditLog] = await Promise.all([
    db.prepare("SELECT id, name, email, phone, role, active, last_seen_at, created_at FROM people ORDER BY created_at").all(),
    db.prepare("SELECT * FROM rooms ORDER BY sort").all(),
    db.prepare("SELECT * FROM courses ORDER BY title").all(),
    db.prepare("SELECT * FROM holidays ORDER BY day").all(),
    db.prepare("SELECT * FROM audit_log ORDER BY id").all()
  ]);
  const bookings = await loadBookings(db, "ORDER BY b.created_at");
  await audit(c, "export", "all", null, { format: "json" });
  return new Response(JSON.stringify({
    format: "netprime-teaching-schedule", version: 1, exported_at: new Date().toISOString(),
    people: people.results, rooms: rooms.results, courses: courses.results, holidays: holidays.results,
    bookings, audit_log: auditLog.results,
    netprime_training_sessions: bookings.map(asExport).map(toNetprimeSession).filter(Boolean)
  }, null, 2), { headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="teaching-schedule-${bangkokToday()}.json"`,
    "Cache-Control": "no-store"
  } });
});

app.all("/api/*", c => c.json({ error: "ไม่พบ API นี้" }, 404));

export default app;
