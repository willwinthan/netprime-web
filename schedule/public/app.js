// ตารางสอน Netprime: หน้าเว็บสำหรับอาจารย์และแอดมิน (vanilla JS, ไม่มี build step)
// อาจารย์เปิดลิงก์ส่วนตัว https://.../#t=<token> ระบบเก็บโทเคนไว้ในเครื่องแล้วลบออกจาก URL
"use strict";

const TOKEN_KEY = "netprime_schedule_token";
const WEEKDAYS_KEY = "netprime_schedule_weekdays";
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const DAYS_SHORT = ["จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส.", "อา."]; // Monday first
const STATUS_TH = { pending: "รอยืนยัน", confirmed: "ยืนยันแล้ว", cancelled: "ยกเลิก" };

const state = {
  me: null, today: "", tab: "board", month: null, showWeekdays: localStorage.getItem(WEEKDAYS_KEY) === "1",
  board: null, selection: new Set(), pendingCount: 0
};

// ---------- helpers ----------
const $ = sel => document.querySelector(sel);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = s => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const weekdayMon0 = s => (parse(s).getUTCDay() + 6) % 7;
const thai = s => { const d = parse(s); return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear() + 543}`; };
const thaiShort = s => { const d = parse(s); return `${DAYS_SHORT[weekdayMon0(s)]} ${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`; };
const isAdmin = () => state.me?.role === "admin";
/** SQLite CURRENT_TIMESTAMP (UTC, "YYYY-MM-DD HH:MM:SS") shown in Thai time. */
const localTime = s => s ? new Date(`${s.replace(" ", "T")}Z`).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" }) : "";

/** "9–10, 16 ม.ค. 2570": groups consecutive days and repeats the month only when it changes. */
function formatDays(days) {
  if (!days?.length) return "";
  const sorted = [...days].sort();
  const runs = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && addDays(last[1], 1) === d) last[1] = d; else runs.push([d, d]);
  }
  const parts = [];
  runs.forEach(([a, b], i) => {
    const da = parse(a), db = parse(b);
    const next = runs[i + 1];
    const monthEnds = !next || parse(next[0]).getUTCMonth() !== db.getUTCMonth() || parse(next[0]).getUTCFullYear() !== db.getUTCFullYear();
    let s = a === b ? `${da.getUTCDate()}` : da.getUTCMonth() === db.getUTCMonth() ? `${da.getUTCDate()}–${db.getUTCDate()}` : `${da.getUTCDate()} ${MONTHS_SHORT[da.getUTCMonth()]}–${db.getUTCDate()}`;
    if (monthEnds) s += ` ${MONTHS_SHORT[db.getUTCMonth()]} ${db.getUTCFullYear() + 543}`;
    parts.push(s);
  });
  return parts.join(", ");
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

async function api(path, options = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers }
  });
  if (res.status === 401) { showLocked((await res.json().catch(() => ({}))).error); throw new Error("unauthorized"); }
  const data = res.headers.get("Content-Type")?.includes("json") ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || `เกิดข้อผิดพลาด (${res.status})`);
  return data;
}
const post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data ?? {}) });
const patch = (path, data) => api(path, { method: "PATCH", body: JSON.stringify(data) });

async function download(path, fallbackName) {
  const res = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY)}` } });
  if (!res.ok) { toast("ดาวน์โหลดไม่สำเร็จ"); return; }
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showLocked(message) {
  $("#nav").innerHTML = ""; $("#who").innerHTML = "";
  $("#app").innerHTML = `<div class="center card"><h1>เข้าใช้งานไม่ได้</h1>
    <p class="muted">${esc(message || "ต้องเปิดจากลิงก์ส่วนตัวที่แอดมินส่งให้")}</p>
    <p class="small muted">หากเคยใช้ได้ ลิงก์อาจถูกเปลี่ยนแล้ว ขอลิงก์ใหม่จากแอดมิน</p></div>`;
}

// ---------- dialog ----------
const dlg = () => $("#dlg");
function openDialog(html, onReady) {
  const d = dlg();
  d.innerHTML = `<div class="dbody">${html}</div>`;
  if (!d.open) d.showModal();
  onReady?.(d);
}
const closeDialog = () => dlg().open && dlg().close();

// ---------- navigation ----------
function tabs() {
  const list = [["board", "ตารางห้อง"]];
  if (isAdmin()) list.push(["requests", "คำขอรอยืนยัน"], ["people", "อาจารย์"], ["settings", "ห้อง / วันหยุด / หลักสูตร"], ["history", "ประวัติ"]);
  else list.push(["mine", "รายการของฉัน"]);
  return list;
}

function renderNav() {
  $("#nav").innerHTML = tabs().map(([id, label]) =>
    `<button data-tab="${id}" class="${state.tab === id ? "on" : ""}">${esc(label)}${id === "requests" && state.pendingCount ? `<span class="count">${state.pendingCount}</span>` : ""}</button>`).join("");
  $("#nav").querySelectorAll("button").forEach(b => b.onclick = () => go(b.dataset.tab));
  $("#who").innerHTML = `${esc(state.me.name)} · ${isAdmin() ? "แอดมิน" : "อาจารย์"}`;
}

function go(tab) {
  state.tab = tab;
  renderNav();
  ({ board: loadBoard, mine: renderMine, requests: renderRequests, people: renderPeople, settings: renderSettings, history: renderHistory }[tab] || loadBoard)();
}

// ---------- board ----------
function monthRange() {
  const [y, m] = state.month;
  const first = `${y}-${pad(m + 1)}-01`;
  const last = ymd(new Date(Date.UTC(y, m + 1, 0)));
  return { first, last, from: addDays(first, -weekdayMon0(first)), to: addDays(last, 6 - weekdayMon0(last)) };
}

async function loadBoard() {
  const { from, to } = monthRange();
  try {
    state.board = await api(`/board?from=${from}&to=${to}`);
    if (isAdmin()) refreshPendingCount();
    renderBoard();
  } catch (err) { if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

async function refreshPendingCount() {
  try {
    const { bookings } = await api("/admin/requests");
    state.pendingCount = bookings.length;
    renderNav();
  } catch { /* badge only */ }
}

/** Bookings by `${day}|${roomId}`, plus the set of booking ids where the same instructor teaches twice that day. */
function indexBoard() {
  const byCell = new Map(), byPersonDay = new Map();
  for (const b of state.board.bookings) {
    for (const d of b.days) {
      const key = `${d}|${b.room_id}`;
      if (!byCell.has(key)) byCell.set(key, []);
      byCell.get(key).push(b);
      const pk = `${b.instructor_id}|${d}`;
      if (!byPersonDay.has(pk)) byPersonDay.set(pk, []);
      byPersonDay.get(pk).push(b.id);
    }
  }
  const clash = new Set();
  for (const ids of byPersonDay.values()) if (new Set(ids).size > 1) ids.forEach(id => clash.add(id));
  return { byCell, clash };
}

function canBook(day) {
  if (isAdmin()) return true;
  return day >= state.today && !state.board.holidays.some(h => h.day === day);
}

function renderBoard() {
  const { first, last, from, to } = monthRange();
  const { rooms, holidays } = state.board;
  const { byCell, clash } = indexBoard();
  const holidayOf = new Map(holidays.map(h => [h.day, h.name]));
  const cols = state.showWeekdays ? [0, 1, 2, 3, 4, 5, 6] : [5, 6];
  const [y, m] = state.month;

  let grid = `<div class="board" style="grid-template-columns: 64px repeat(${cols.length}, minmax(0, 1fr))"><div></div>`;
  grid += cols.map(c => `<div class="colhead ${c >= 5 ? "we" : ""}">${DAYS_SHORT[c]}</div>`).join("");
  for (let week = from; week <= to; week = addDays(week, 7)) {
    const sun = addDays(week, 6);
    grid += `<div class="weeklabel">${parse(week).getUTCDate()}–${parse(sun).getUTCDate()} ${MONTHS_SHORT[parse(sun).getUTCMonth()]}</div>`;
    for (const c of cols) {
      const day = addDays(week, c);
      const out = day < first || day > last;
      const hol = holidayOf.get(day);
      let cell = `<div class="day ${c >= 5 ? "we" : ""} ${out ? "out" : ""} ${day === state.today ? "today" : ""}">
        <div class="dhead"><span><span class="dnum">${parse(day).getUTCDate()}</span> <span class="dlabel muted small">${esc(thaiShort(day))}</span></span></div>`;
      if (hol) cell += `<div class="hol">${esc(hol)}</div>`;
      for (const room of rooms) {
        const list = byCell.get(`${day}|${room.id}`) || [];
        const left = room.max_classes - list.length;
        cell += `<div class="slot"><div class="rname"><span>${esc(room.name)}</span>${room.max_classes > 1 ? `<span>${list.length}/${room.max_classes}</span>` : ""}</div>`;
        for (const b of list) {
          const mine = b.instructor_id === state.me.id;
          const cls = ["bk", b.is_private ? "private" : b.status, mine ? "mine" : "", isAdmin() && clash.has(b.id) ? "clash" : ""].join(" ");
          const sub = isAdmin() || !mine ? b.instructor_name : STATUS_TH[b.status];
          const tip = `${b.course_title} · ${b.instructor_name} · ${STATUS_TH[b.status]}${b.is_private ? " · คลาสส่วนตัว" : ""}`;
          cell += `<button class="${cls}" data-bk="${esc(b.id)}" title="${esc(tip)}"><span class="t">${b.is_private ? "[ส่วนตัว] " : ""}${esc(b.course_title)}</span><span class="s">${esc(sub)}${isAdmin() && b.status === "pending" ? " · รอยืนยัน" : ""}</span></button>`;
        }
        if (left > 0 && canBook(day)) {
          const key = `${day}|${room.id}`;
          const on = state.selection.has(key);
          cell += `<button class="free ${on ? "sel" : ""}" data-key="${esc(key)}" aria-pressed="${on}" aria-label="${esc(`${thaiShort(day)} ${room.name}`)}">${on ? "✓ เลือกแล้ว" : "+ ว่าง"}</button>`;
        }
        cell += `</div>`;
      }
      grid += cell + `</div>`;
    }
  }
  grid += `</div>`;
  const hiddenWeekdays = state.showWeekdays ? 0 : state.board.bookings.filter(b => b.days.some(d => d >= first && d <= last && weekdayMon0(d) < 5)).length;

  $("#app").innerHTML = `
    <div class="toolbar">
      <button id="prev" aria-label="เดือนก่อน">‹</button>
      <div class="month">${MONTHS[m]} ${y + 543}</div>
      <button id="next" aria-label="เดือนถัดไป">›</button>
      <button id="thisMonth" class="link">เดือนนี้</button>
      <span class="spacer"></span>
      <label class="check"><input type="checkbox" id="weekdays" ${state.showWeekdays ? "checked" : ""}> แสดงวันจันทร์–ศุกร์</label>
      ${isAdmin() ? `<button id="csv">ส่งออก Excel (เดือนนี้)</button><button id="json">สำรองข้อมูลทั้งหมด</button>` : ""}
    </div>
    ${hiddenWeekdays ? `<div class="card small" style="padding:8px 12px;margin-bottom:10px">เดือนนี้มีคลาสวันจันทร์–ศุกร์ ${hiddenWeekdays} รายการที่ซ่อนอยู่ <button class="link" id="showWd">แสดงวันจันทร์–ศุกร์</button></div>` : ""}
    ${grid}
    <div class="legend">
      <span><i style="background:var(--warn-bg)"></i>รอแอดมินยืนยัน</span>
      <span><i style="background:var(--ok-bg)"></i>ยืนยันแล้ว</span>
      <span><i style="background:var(--gray-bg)"></i>คลาสส่วนตัว</span>
      <span><i style="border:1px solid var(--accent)"></i>${isAdmin() ? "ของฉัน" : "รายการของฉัน"}</span>
      ${isAdmin() ? `<span><i style="border:1px dashed var(--danger)"></i>อาจารย์คนเดียวกันสอนหลายห้องในวันเดียว</span>` : `<span>กดช่อง "+ ว่าง" ได้หลายช่อง แล้วกรอกหลักสูตรด้านล่าง</span>`}
    </div>
    <div id="panel"></div>`;

  $("#prev").onclick = () => { state.month = m === 0 ? [y - 1, 11] : [y, m - 1]; loadBoard(); };
  $("#next").onclick = () => { state.month = m === 11 ? [y + 1, 0] : [y, m + 1]; loadBoard(); };
  $("#thisMonth").onclick = () => { state.month = currentMonth(); loadBoard(); };
  if ($("#showWd")) $("#showWd").onclick = () => { state.showWeekdays = true; localStorage.setItem(WEEKDAYS_KEY, "1"); renderBoard(); };
  $("#weekdays").onchange = e => { state.showWeekdays = e.target.checked; localStorage.setItem(WEEKDAYS_KEY, state.showWeekdays ? "1" : "0"); renderBoard(); };
  if (isAdmin()) {
    $("#csv").onclick = () => download(`/admin/export.csv?from=${first}&to=${last}`, "teaching-schedule.csv");
    $("#json").onclick = () => download("/admin/export.json", "teaching-schedule.json");
  }
  document.querySelectorAll(".free").forEach(b => b.onclick = () => {
    const key = b.dataset.key;
    state.selection.has(key) ? state.selection.delete(key) : state.selection.add(key);
    renderBoard();
  });
  document.querySelectorAll("[data-bk]").forEach(b => b.onclick = () => openBooking(state.board.bookings.find(x => x.id === b.dataset.bk)));
  renderPanel();
}

function renderPanel() {
  const panel = $("#panel");
  if (!state.selection.size) { panel.innerHTML = ""; return; }
  const rooms = new Map(state.board.rooms.map(r => [r.id, r]));
  const byRoom = new Map();
  for (const key of state.selection) {
    const [day, roomId] = key.split("|");
    if (!byRoom.has(roomId)) byRoom.set(roomId, []);
    byRoom.get(roomId).push(day);
  }
  const summary = [...byRoom].map(([roomId, days]) => `<div><b>${esc(rooms.get(roomId)?.name ?? roomId)}</b>: ${esc(formatDays(days))}</div>`).join("");
  const people = state.board.people || [];
  panel.innerHTML = `<div class="panel">
    <h2>ลงสอน ${state.selection.size} วัน</h2>
    <div class="small">${summary}</div>
    <div class="grid2" style="margin-top:10px">
      <label>หลักสูตร *<input id="pCourse" list="courseList" maxlength="120" placeholder="เช่น CCNA" autocomplete="off"></label>
      <label>เวลา<input id="pTime" maxlength="60" value="09:00–16:00"></label>
      ${isAdmin() ? `<label>อาจารย์<select id="pWho">${people.map(p => `<option value="${esc(p.id)}" ${p.id === state.me.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>` : ""}
      <label>หมายเหตุถึงแอดมิน<input id="pNote" maxlength="1000" placeholder="เช่น ต้องใช้อุปกรณ์ Lab 8 ชุด"></label>
    </div>
    <datalist id="courseList">${state.board.courses.map(c => `<option value="${esc(c)}">`).join("")}</datalist>
    <div class="actions">
      <label class="check"><input type="checkbox" id="pPrivate"> คลาสส่วนตัว (ปิดห้อง ไม่เปิดขายบนเว็บ)</label>
      ${isAdmin() ? `<label class="check"><input type="checkbox" id="pConfirm" checked> ยืนยันทันที</label>` : ""}
    </div>
    <div class="err" id="pErr"></div>
    <div class="actions">
      <button class="primary" id="pSend">${isAdmin() ? "บันทึก" : "ส่งให้แอดมิน"}</button>
      <button id="pClear">ล้างที่เลือก</button>
    </div></div>`;
  $("#pCourse").oninput = () => { $("#pErr").textContent = ""; };
  $("#pClear").onclick = () => { state.selection.clear(); renderBoard(); };
  $("#pSend").onclick = async () => {
    const course = $("#pCourse").value.trim();
    if (!course) { $("#pErr").textContent = "ระบุหลักสูตรก่อนส่ง"; $("#pCourse").focus(); return; }
    const btn = $("#pSend");
    btn.disabled = true;
    const base = {
      course_title: course, time_text: $("#pTime").value, note: $("#pNote").value, is_private: $("#pPrivate").checked,
      ...(isAdmin() ? { instructor_id: $("#pWho").value, status: $("#pConfirm").checked ? "confirmed" : "pending" } : {})
    };
    const errors = [];
    for (const [roomId, days] of byRoom) {
      try {
        await post("/bookings", { ...base, room_id: roomId, days });
        days.forEach(d => state.selection.delete(`${d}|${roomId}`));
      } catch (err) { if (err.message !== "unauthorized") errors.push(err.message); }
    }
    btn.disabled = false;
    if (errors.length) {
      await loadBoard();
      const e = $("#pErr"); if (e) e.textContent = errors.join(" / ");
      return;
    }
    toast(isAdmin() ? "บันทึกแล้ว" : "ส่งให้แอดมินแล้ว รอยืนยัน");
    loadBoard();
  };
}

// ---------- booking dialog ----------
function bookingSummary(b) {
  return `<div class="small muted">${esc(b.room_name)} · ${esc(formatDays(b.days))}${b.time_text ? ` · ${esc(b.time_text)}` : ""}</div>
    <div><span class="chip ${b.status}">${STATUS_TH[b.status]}</span> ${b.is_private ? `<span class="chip private">คลาสส่วนตัว</span>` : ""}</div>`;
}

function openBooking(b) {
  if (!b) return;
  const mine = b.instructor_id === state.me.id;
  if (isAdmin()) return openAdminBooking(b);
  if (!mine || b.status !== "pending") {
    openDialog(`<h2 id="dlg-title">${esc(b.course_title)}</h2><div>${esc(b.instructor_name)}</div>${bookingSummary(b)}
      ${mine && b.note ? `<div class="small"><b>หมายเหตุของฉัน:</b> ${esc(b.note)}</div>` : ""}
      ${mine && b.admin_note ? `<div class="small"><b>จากแอดมิน:</b> ${esc(b.admin_note)}</div>` : ""}
      ${mine && b.status === "confirmed" ? `<p class="small muted">แอดมินยืนยันแล้ว หากต้องเปลี่ยนแปลงให้ติดต่อแอดมิน</p>` : ""}
      <div class="actions"><button id="dClose">ปิด</button></div>`, () => { $("#dClose").onclick = closeDialog; });
    return;
  }
  openDialog(`<h2 id="dlg-title">แก้ไขรายการ</h2>${bookingSummary(b)}
    <label>หลักสูตร<input id="eCourse" list="courseList2" maxlength="120" value="${esc(b.course_title)}"></label>
    <datalist id="courseList2">${(state.board?.courses || []).map(c => `<option value="${esc(c)}">`).join("")}</datalist>
    <label>เวลา<input id="eTime" maxlength="60" value="${esc(b.time_text)}"></label>
    <label>หมายเหตุถึงแอดมิน<textarea id="eNote" maxlength="1000">${esc(b.note)}</textarea></label>
    <label class="check"><input type="checkbox" id="ePrivate" ${b.is_private ? "checked" : ""}> คลาสส่วนตัว</label>
    <p class="small muted">ต้องการเปลี่ยนวันหรือห้อง: ยกเลิกรายการนี้แล้วลงใหม่บนตาราง</p>
    <div class="err" id="eErr"></div>
    <div class="actions"><button class="primary" id="eSave">บันทึก</button><button class="danger" id="eCancel">ยกเลิกรายการนี้</button><span class="spacer"></span><button id="dClose">ปิด</button></div>`, () => {
    $("#dClose").onclick = closeDialog;
    $("#eSave").onclick = async () => {
      const course = $("#eCourse").value.trim();
      if (!course) { $("#eErr").textContent = "ระบุหลักสูตร"; return; }
      try {
        await patch(`/bookings/${b.id}`, { course_title: course, time_text: $("#eTime").value, note: $("#eNote").value, is_private: $("#ePrivate").checked });
        closeDialog(); toast("บันทึกแล้ว"); refresh();
      } catch (err) { $("#eErr").textContent = err.message; }
    };
    $("#eCancel").onclick = () => confirmCancel(b, false);
  });
}

function confirmCancel(b, admin) {
  openDialog(`<h2 id="dlg-title">ยกเลิก "${esc(b.course_title)}"?</h2>${bookingSummary(b)}
    ${admin ? `<label>เหตุผล (อาจารย์จะเห็น)<textarea id="cReason" maxlength="500" placeholder="เช่น ห้องถูกใช้จัดงานบริษัท"></textarea></label>` : `<p class="small muted">ห้องจะว่างให้คนอื่นจองได้ทันที</p>`}
    <div class="err" id="cErr"></div>
    <div class="actions"><button class="danger" id="cYes">ยืนยันการยกเลิก</button><button id="cNo">ไม่ยกเลิก</button></div>`, () => {
    $("#cNo").onclick = closeDialog;
    $("#cYes").onclick = async () => {
      try {
        await post(`/bookings/${b.id}/cancel`, admin ? { reason: $("#cReason").value } : {});
        closeDialog(); toast("ยกเลิกแล้ว"); refresh();
      } catch (err) { $("#cErr").textContent = err.message; }
    };
  });
}

function openAdminBooking(b) {
  const rooms = state.board?.rooms || [];
  const people = state.board?.people || [];
  openDialog(`<h2 id="dlg-title">${esc(b.course_title)}</h2>
    <div class="small muted">ลงโดย ${esc(b.instructor_name)} · สร้าง ${esc(localTime(b.created_at))}</div>
    ${b.note ? `<div class="small"><b>หมายเหตุจากอาจารย์:</b> ${esc(b.note)}</div>` : ""}
    <div class="grid2">
      <label>หลักสูตร<input id="aCourse" maxlength="120" list="courseList3" value="${esc(b.course_title)}"></label>
      <label>อาจารย์<select id="aWho">${people.map(p => `<option value="${esc(p.id)}" ${p.id === b.instructor_id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}${people.some(p => p.id === b.instructor_id) ? "" : `<option value="${esc(b.instructor_id)}" selected>${esc(b.instructor_name)}</option>`}</select></label>
      <label>ห้อง<select id="aRoom">${rooms.map(r => `<option value="${esc(r.id)}" ${r.id === b.room_id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>
      <label>สถานะ<select id="aStatus">${Object.entries(STATUS_TH).map(([k, v]) => `<option value="${k}" ${k === b.status ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label>เวลา<input id="aTime" maxlength="60" value="${esc(b.time_text)}"></label>
    </div>
    <datalist id="courseList3">${(state.board?.courses || []).map(c => `<option value="${esc(c)}">`).join("")}</datalist>
    <label>วันที่สอน (YYYY-MM-DD คั่นด้วยจุลภาค) <span class="muted">${esc(formatDays(b.days))}</span><textarea id="aDays">${esc(b.days.join(", "))}</textarea></label>
    <label>หมายเหตุแอดมิน (อาจารย์เห็น)<textarea id="aNote" maxlength="1000">${esc(b.admin_note)}</textarea></label>
    <label class="check"><input type="checkbox" id="aPrivate" ${b.is_private ? "checked" : ""}> คลาสส่วนตัว (ไม่เปิดขายบนเว็บ)</label>
    <div class="err" id="aErr"></div>
    <div class="actions"><button class="primary" id="aSave">บันทึก</button>${b.status === "pending" ? `<button id="aConfirm">ยืนยันเลย</button>` : ""}${b.status !== "cancelled" ? `<button class="danger" id="aCancel">ยกเลิก…</button>` : ""}<span class="spacer"></span><button id="dClose">ปิด</button></div>`, () => {
    $("#dClose").onclick = closeDialog;
    const save = async extra => {
      const days = $("#aDays").value.split(/[\s,]+/).filter(Boolean);
      try {
        await patch(`/bookings/${b.id}`, {
          course_title: $("#aCourse").value, instructor_id: $("#aWho").value, room_id: $("#aRoom").value, status: $("#aStatus").value,
          time_text: $("#aTime").value, admin_note: $("#aNote").value, is_private: $("#aPrivate").checked, days, ...extra
        });
        closeDialog(); toast("บันทึกแล้ว"); refresh();
      } catch (err) { $("#aErr").textContent = err.message; }
    };
    $("#aSave").onclick = () => save({});
    if ($("#aConfirm")) $("#aConfirm").onclick = () => save({ status: "confirmed" });
    if ($("#aCancel")) $("#aCancel").onclick = () => confirmCancel(b, true);
  });
}

function refresh() { go(state.tab); }

// ---------- instructor: my bookings ----------
async function renderMine() {
  try {
    const { bookings } = await api("/my-bookings");
    const upcoming = bookings.filter(b => b.days.some(d => d >= state.today));
    const past = bookings.filter(b => !b.days.some(d => d >= state.today));
    const rows = list => list.map(b => `<tr>
      <td><b>${esc(b.course_title)}</b>${b.is_private ? ` <span class="chip private">ส่วนตัว</span>` : ""}<div class="small muted">${esc(b.room_name)}${b.time_text ? ` · ${esc(b.time_text)}` : ""}</div></td>
      <td>${esc(formatDays(b.days))}</td>
      <td><span class="chip ${b.status}">${STATUS_TH[b.status]}</span>${b.admin_note ? `<div class="small muted">แอดมิน: ${esc(b.admin_note)}</div>` : ""}</td>
      <td>${b.status === "pending" ? `<button class="link" data-edit="${esc(b.id)}">แก้ไข</button>` : ""}</td></tr>`).join("");
    const table = (list, empty) => list.length
      ? `<div class="tablewrap"><table><thead><tr><th>หลักสูตร</th><th>วันที่</th><th>สถานะ</th><th></th></tr></thead><tbody>${rows(list)}</tbody></table></div>`
      : `<p class="muted small">${empty}</p>`;
    $("#app").innerHTML = `<h1>รายการของฉัน</h1><p class="muted small">รายการที่รอยืนยันยังแก้ไขหรือยกเลิกเองได้ เมื่อแอดมินยืนยันแล้วให้ติดต่อแอดมินหากต้องเปลี่ยน</p>
      <div class="card"><h2>กำลังจะถึง</h2>${table(upcoming, 'ยังไม่มี ไปที่ "ตารางห้อง" เพื่อลงสอน')}</div>
      <div class="card"><h2>ที่ผ่านมา (60 วัน)</h2>${table(past, "ไม่มี")}</div>`;
    document.querySelectorAll("[data-edit]").forEach(btn => btn.onclick = () => openBooking(bookings.find(b => b.id === btn.dataset.edit)));
  } catch (err) { if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

// ---------- admin: requests ----------
async function renderRequests() {
  try {
    if (!state.board) {
      const { from, to } = monthRange();
      state.board = await api(`/board?from=${from}&to=${to}`);
    }
    const { bookings } = await api("/admin/requests");
    state.pendingCount = bookings.length; renderNav();
    $("#app").innerHTML = `<h1>คำขอรอยืนยัน</h1><p class="muted small">ตรวจแล้วกด "ยืนยัน" ห้องจะถูกล็อกไว้ตั้งแต่อาจารย์ส่งคำขอแล้ว</p>
      <div class="card">${bookings.length ? `<div class="tablewrap"><table><thead><tr><th>หลักสูตร</th><th>อาจารย์</th><th>ห้อง / วันที่</th><th></th></tr></thead><tbody>
      ${bookings.map(b => `<tr>
        <td><b>${esc(b.course_title)}</b>${b.is_private ? ` <span class="chip private">ส่วนตัว</span>` : ""}${b.note ? `<div class="small muted">${esc(b.note)}</div>` : ""}</td>
        <td>${esc(b.instructor_name)}</td>
        <td>${esc(b.room_name)}<div class="small">${esc(formatDays(b.days))}${b.time_text ? ` · ${esc(b.time_text)}` : ""}</div>
          ${b.clashes.length ? `<div><span class="chip clash">สอนชน: ${esc(b.clashes.map(x => `${thaiShort(x.day)} ${x.course_title} (${x.room_name})`).join(", "))}</span></div>` : ""}</td>
        <td style="white-space:nowrap"><button class="primary" data-ok="${esc(b.id)}">ยืนยัน</button> <button data-open="${esc(b.id)}">แก้ไข</button></td></tr>`).join("")}
      </tbody></table></div>` : `<p class="muted">ไม่มีคำขอค้าง</p>`}</div>`;
    document.querySelectorAll("[data-ok]").forEach(btn => btn.onclick = async () => {
      btn.disabled = true;
      try { await patch(`/bookings/${btn.dataset.ok}`, { status: "confirmed" }); toast("ยืนยันแล้ว"); renderRequests(); }
      catch (err) { btn.disabled = false; toast(err.message); }
    });
    document.querySelectorAll("[data-open]").forEach(btn => btn.onclick = () => openAdminBooking(bookings.find(b => b.id === btn.dataset.open)));
  } catch (err) { if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

// ---------- admin: people ----------
async function renderPeople() {
  try {
    const { people } = await api("/admin/people");
    $("#app").innerHTML = `<h1>อาจารย์และแอดมิน</h1>
      <p class="muted small">เพิ่มรายชื่อแล้วกด "สร้างลิงก์" ส่งลิงก์ให้อาจารย์ครั้งเดียว อาจารย์ bookmark ไว้ใช้ได้ตลอด ถ้าลิงก์หลุดให้สร้างใหม่ ลิงก์เดิมจะใช้ไม่ได้ทันที</p>
      <div class="card"><h2>เพิ่มรายชื่อ</h2><div class="grid2">
        <label>ชื่อที่แสดง *<input id="nName" maxlength="120" placeholder="อ.สมชาย"></label>
        <label>อีเมล<input id="nEmail" maxlength="200" type="email" placeholder="somchai@example.com"></label>
        <label>โทรศัพท์<input id="nPhone" maxlength="40"></label>
        <label>บทบาท<select id="nRole"><option value="instructor">อาจารย์</option><option value="admin">แอดมิน</option></select></label>
      </div><div class="err" id="nErr"></div><div class="actions"><button class="primary" id="nAdd">เพิ่ม</button></div></div>
      <div class="card"><div class="tablewrap"><table><thead><tr><th>ชื่อ</th><th>ติดต่อ</th><th>บทบาท</th><th>รายการ</th><th>เข้าใช้ล่าสุด</th><th></th></tr></thead><tbody>
      ${people.map(p => `<tr style="${p.active ? "" : "opacity:.55"}">
        <td><b>${esc(p.name)}</b>${p.active ? "" : ` <span class="chip cancelled">ปิดใช้งาน</span>`}</td>
        <td class="small">${esc(p.email || "")}<div>${esc(p.phone || "")}</div></td>
        <td>${p.role === "admin" ? "แอดมิน" : "อาจารย์"}</td>
        <td>${p.bookings}</td>
        <td class="small">${p.last_seen_at ? esc(localTime(p.last_seen_at)) : p.has_link ? "ยังไม่เคยเปิด" : "ยังไม่มีลิงก์"}</td>
        <td style="white-space:nowrap">${p.active ? `<button data-link="${esc(p.id)}" data-name="${esc(p.name)}" data-has="${p.has_link ? 1 : 0}">${p.has_link ? "สร้างลิงก์ใหม่" : "สร้างลิงก์"}</button>` : ""}
          <button class="link" data-edit="${esc(p.id)}">แก้ไข</button></td></tr>`).join("")}
      </tbody></table></div></div>`;
    $("#nName").oninput = () => { $("#nErr").textContent = ""; };
    $("#nAdd").onclick = async () => {
      const name = $("#nName").value.trim();
      if (!name) { $("#nErr").textContent = "ระบุชื่อ"; return; }
      try {
        const { id } = await post("/admin/people", { name, email: $("#nEmail").value, phone: $("#nPhone").value, role: $("#nRole").value });
        toast("เพิ่มแล้ว");
        await renderPeople();
        issueLink(id, name, false);
      } catch (err) { $("#nErr").textContent = err.message; }
    };
    document.querySelectorAll("[data-link]").forEach(btn => btn.onclick = () => issueLink(btn.dataset.link, btn.dataset.name, btn.dataset.has === "1"));
    document.querySelectorAll("[data-edit]").forEach(btn => btn.onclick = () => editPerson(people.find(p => p.id === btn.dataset.edit)));
  } catch (err) { if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

function issueLink(id, name, replacing) {
  openDialog(`<h2 id="dlg-title">ลิงก์ของ ${esc(name)}</h2>
    ${replacing ? `<p class="small">ลิงก์เดิมของ ${esc(name)} จะใช้ไม่ได้ทันทีหลังสร้างใหม่</p>` : `<p class="small">สร้างลิงก์ส่วนตัวเพื่อส่งให้ ${esc(name)} ทางไลน์หรืออีเมล</p>`}
    <div id="lBox"></div><div class="err" id="lErr"></div>
    <div class="actions"><button class="primary" id="lMake">${replacing ? "สร้างลิงก์ใหม่" : "สร้างลิงก์"}</button><button id="dClose">ปิด</button></div>`, () => {
    $("#dClose").onclick = closeDialog;
    $("#lMake").onclick = async () => {
      try {
        const { link } = await post(`/admin/people/${id}/link`);
        $("#lBox").innerHTML = `<div class="linkbox" id="lText"></div><p class="small muted">ระบบเก็บลิงก์นี้ไว้ไม่ได้ คัดลอกส่งให้อาจารย์ตอนนี้เลย ถ้าทำหายให้สร้างใหม่</p>`;
        $("#lText").textContent = link;
        $("#lMake").outerHTML = `<button class="primary" id="lCopy">คัดลอกลิงก์</button>`;
        $("#lCopy").onclick = async () => {
          try { await navigator.clipboard.writeText(link); toast("คัดลอกแล้ว"); }
          catch { toast("คัดลอกไม่ได้ ให้เลือกข้อความแล้วคัดลอกเอง"); }
        };
        renderPeople();
      } catch (err) { $("#lErr").textContent = err.message; }
    };
  });
}

function editPerson(p) {
  openDialog(`<h2 id="dlg-title">แก้ไข ${esc(p.name)}</h2>
    <label>ชื่อที่แสดง<input id="pName" maxlength="120" value="${esc(p.name)}"></label>
    <label>อีเมล<input id="pEmail" maxlength="200" value="${esc(p.email || "")}"></label>
    <label>โทรศัพท์<input id="pPhone" maxlength="40" value="${esc(p.phone || "")}"></label>
    <label>บทบาท<select id="pRole"><option value="instructor" ${p.role === "instructor" ? "selected" : ""}>อาจารย์</option><option value="admin" ${p.role === "admin" ? "selected" : ""}>แอดมิน</option></select></label>
    <label class="check"><input type="checkbox" id="pActive" ${p.active ? "checked" : ""}> ใช้งานอยู่ (ปิดแล้วลิงก์จะใช้ไม่ได้ รายการเดิมยังอยู่)</label>
    <div class="err" id="pErr2"></div>
    <div class="actions"><button class="primary" id="pSave">บันทึก</button><button id="dClose">ปิด</button></div>`, () => {
    $("#dClose").onclick = closeDialog;
    $("#pSave").onclick = async () => {
      try {
        await patch(`/admin/people/${p.id}`, { name: $("#pName").value, email: $("#pEmail").value, phone: $("#pPhone").value, role: $("#pRole").value, active: $("#pActive").checked });
        closeDialog(); toast("บันทึกแล้ว"); renderPeople();
      } catch (err) { $("#pErr2").textContent = err.message; }
    };
  });
}

// ---------- admin: settings ----------
async function renderSettings() {
  try {
    const [{ rooms }, { holidays }, { courses }] = await Promise.all([api("/admin/rooms"), api("/admin/holidays"), api("/admin/courses")]);
    $("#app").innerHTML = `<h1>ห้อง / วันหยุด / หลักสูตร</h1>
      <div class="card"><h2>ห้องและช่องทาง</h2>
        <p class="small muted">"คลาสต่อวัน" คือจำนวนคลาสที่ลงพร้อมกันได้ในวันเดียว เช่น Online = 2</p>
        <div class="tablewrap"><table><thead><tr><th>ชื่อ</th><th>ประเภท</th><th>คลาสต่อวัน</th><th>ลำดับ</th><th>ใช้งาน</th><th></th></tr></thead><tbody>
        ${rooms.map(r => `<tr data-room="${esc(r.id)}">
          <td><input class="rName" maxlength="60" value="${esc(r.name)}"></td>
          <td><select class="rKind"><option value="room" ${r.kind === "room" ? "selected" : ""}>ห้องเรียน</option><option value="online" ${r.kind === "online" ? "selected" : ""}>ออนไลน์</option></select></td>
          <td><input class="rMax" type="number" min="1" max="10" value="${r.max_classes}" style="width:80px"></td>
          <td><input class="rSort" type="number" value="${r.sort}" style="width:70px"></td>
          <td><input class="rActive" type="checkbox" ${r.active ? "checked" : ""} style="width:auto"></td>
          <td><button class="rSave">บันทึก</button></td></tr>`).join("")}
        </tbody></table></div>
        <div class="actions"><input id="rNewName" maxlength="60" placeholder="ชื่อห้องใหม่" style="max-width:220px"><button id="rAdd">เพิ่มห้อง</button></div>
      </div>
      <div class="card"><h2>วันหยุด</h2>
        <p class="small muted">อาจารย์ลงสอนในวันหยุดไม่ได้ (แอดมินลงแทนได้)</p>
        <div class="actions"><input id="hDay" type="date" style="max-width:180px"><input id="hName" maxlength="100" placeholder="ชื่อวันหยุด" style="max-width:260px"><button id="hAdd">เพิ่มวันหยุด</button></div>
        <div class="err" id="hErr"></div>
        <div class="tablewrap"><table><tbody>${holidays.map(h => `<tr><td style="width:180px">${esc(thai(h.day))}</td><td>${esc(h.name)}</td><td style="width:60px"><button class="link" data-hdel="${esc(h.day)}">ลบ</button></td></tr>`).join("") || `<tr><td class="muted small">ยังไม่มีวันหยุด</td></tr>`}</tbody></table></div>
      </div>
      <div class="card"><h2>หลักสูตร</h2>
        <p class="small muted">เป็นตัวเลือกตอนลงตาราง อาจารย์พิมพ์ชื่อใหม่ได้ ชื่อใหม่จะถูกเพิ่มที่นี่อัตโนมัติ</p>
        <div class="actions"><input id="cTitle" maxlength="120" placeholder="ชื่อหลักสูตร" style="max-width:300px"><button id="cAdd">เพิ่ม</button></div>
        <div class="err" id="cErr"></div>
        <div class="actions">${courses.map(c => `<label class="check" style="border:1px solid var(--line);border-radius:8px;padding:4px 8px"><input type="checkbox" data-course="${esc(c.id)}" ${c.active ? "checked" : ""}> ${esc(c.title)}</label>`).join("")}</div>
      </div>`;
    document.querySelectorAll("[data-room]").forEach(tr => tr.querySelector(".rSave").onclick = async () => {
      try {
        await patch(`/admin/rooms/${tr.dataset.room}`, {
          name: tr.querySelector(".rName").value, kind: tr.querySelector(".rKind").value, max_classes: Number(tr.querySelector(".rMax").value),
          sort: Number(tr.querySelector(".rSort").value), active: tr.querySelector(".rActive").checked
        });
        toast("บันทึกแล้ว"); state.board = null;
      } catch (err) { toast(err.message); }
    });
    $("#rAdd").onclick = async () => {
      const name = $("#rNewName").value.trim();
      if (!name) { toast("ระบุชื่อห้อง"); return; }
      try { await post("/admin/rooms", { name, kind: "room", max_classes: 1 }); toast("เพิ่มห้องแล้ว"); renderSettings(); } catch (err) { toast(err.message); }
    };
    $("#hAdd").onclick = async () => {
      const day = $("#hDay").value, name = $("#hName").value.trim();
      if (!day || !name) { $("#hErr").textContent = "ระบุวันที่และชื่อวันหยุด"; return; }
      try { await post("/admin/holidays", { day, name }); toast("เพิ่มวันหยุดแล้ว"); renderSettings(); } catch (err) { $("#hErr").textContent = err.message; }
    };
    document.querySelectorAll("[data-hdel]").forEach(btn => btn.onclick = async () => {
      try { await api(`/admin/holidays/${btn.dataset.hdel}`, { method: "DELETE" }); renderSettings(); } catch (err) { toast(err.message); }
    });
    $("#cAdd").onclick = async () => {
      const title = $("#cTitle").value.trim();
      if (!title) { $("#cErr").textContent = "ระบุชื่อหลักสูตร"; return; }
      try { await post("/admin/courses", { title }); renderSettings(); } catch (err) { $("#cErr").textContent = err.message; }
    };
    document.querySelectorAll("[data-course]").forEach(box => box.onchange = async () => {
      try { await patch(`/admin/courses/${box.dataset.course}`, { active: box.checked }); } catch (err) { toast(err.message); }
    });
  } catch (err) { if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

// ---------- admin: history ----------
const ACTION_TH = { create: "สร้าง", update: "แก้ไข", cancel: "ยกเลิก", issue_link: "สร้างลิงก์", export: "ส่งออก", upsert: "บันทึก", delete: "ลบ" };
const ENTITY_TH = { booking: "รายการสอน", person: "รายชื่อ", room: "ห้อง", holiday: "วันหยุด", course: "หลักสูตร", bookings: "ตาราง", all: "ข้อมูลทั้งหมด" };
async function renderHistory() {
  try {
    const { entries } = await api("/admin/audit");
    $("#app").innerHTML = `<h1>ประวัติการเปลี่ยนแปลง</h1><p class="muted small">200 รายการล่าสุด ประวัติทั้งหมดอยู่ในไฟล์สำรองข้อมูล</p>
      <div class="card"><div class="tablewrap"><table><thead><tr><th>เวลา</th><th>ผู้ทำ</th><th>การกระทำ</th><th>รายละเอียด</th></tr></thead><tbody>
      ${entries.map(e => `<tr><td class="small" style="white-space:nowrap">${esc(localTime(e.at))}</td><td>${esc(e.person_name || "-")}</td>
        <td>${esc(ACTION_TH[e.action] || e.action)} ${esc(ENTITY_TH[e.entity] || e.entity)}</td>
        <td class="small muted" style="word-break:break-word">${esc(e.detail || "")}</td></tr>`).join("")}
      </tbody></table></div></div>`;
  } catch (err) { if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

// ---------- start ----------
function currentMonth() {
  const [y, m] = state.today.split("-").map(Number);
  return [y, m - 1];
}

async function start() {
  const match = /(?:^#|&)t=([A-Za-z0-9_-]{20,})/.exec(location.hash);
  if (match) {
    localStorage.setItem(TOKEN_KEY, match[1]);
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!localStorage.getItem(TOKEN_KEY)) { showLocked(); return; }
  try {
    const { me, today } = await api("/me");
    state.me = me; state.today = today; state.month = currentMonth();
    go("board");
  } catch (err) {
    if (err.message !== "unauthorized") $("#app").innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

document.addEventListener("keydown", e => { if (e.key === "Escape" && state.selection.size && !dlg().open && state.tab === "board") { state.selection.clear(); renderBoard(); } });
// A link pasted into a tab that already has the app open only changes the fragment.
window.addEventListener("hashchange", () => { if (/(?:^#|&)t=/.test(location.hash)) start(); });
start();
