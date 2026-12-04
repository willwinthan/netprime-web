// API tests for the teaching-schedule Worker. Run through schedule/scripts/test.mjs (disposable local D1).
import assert from 'node:assert/strict';
import { test } from 'node:test';

const base = process.env.SCHEDULE_TEST_BASE;
const tokens = JSON.parse(process.env.SCHEDULE_TEST_TOKENS || '{}');
if (!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('Run via schedule/scripts/test.mjs');

async function call(who, method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { ...(who ? { Authorization: `Bearer ${tokens[who] ?? who}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const type = res.headers.get('Content-Type') || '';
  return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
}

const ymd = d => d.toISOString().slice(0, 10);
const today = ymd(new Date(Date.now() + 7 * 3600_000));
/** The Saturday `weeks` weeks after the next one, and its Sunday. */
function weekend(weeks) {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7) + weeks * 7);
  const sun = new Date(d); sun.setUTCDate(sun.getUTCDate() + 1);
  return [ymd(d), ymd(sun)];
}
const range = days => `from=${days[0]}&to=${days[days.length - 1]}`;

test('requests without a valid personal link are refused', async () => {
  assert.equal((await call(null, 'GET', '/me')).status, 401);
  assert.equal((await call('x'.repeat(43), 'GET', '/me')).status, 401);
  const me = await call('a', 'GET', '/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.me.name, 'อ.เอ');
  assert.equal(me.headers.get('Cache-Control'), 'no-store');
});

test('instructors cannot reach admin routes', async () => {
  for (const path of ['/admin/requests', '/admin/people', '/admin/export.json']) assert.equal((await call('a', 'GET', path)).status, 403);
});

test('an instructor books free room-days as a pending request; a full room is refused', async () => {
  const days = weekend(1);
  const made = await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_1', days, note: 'Lab 8 ชุด' });
  assert.equal(made.status, 201);
  assert.equal(made.data.booking.status, 'pending');
  assert.deepEqual(made.data.booking.days, days);

  const clash = await call('b', 'POST', '/bookings', { course_title: 'BGP', room_id: 'room_1', days: [days[1]] });
  assert.equal(clash.status, 409);
  assert.deepEqual(clash.data.full_days, [days[1]]);

  // Others see the booking but not its notes.
  const board = await call('b', 'GET', `/board?${range(days)}`);
  const seen = board.data.bookings.find(b => b.id === made.data.booking.id);
  assert.equal(seen.course_title, 'CCNA');
  assert.equal(seen.note, undefined);
  assert.equal(board.data.people, undefined);
});

test('online takes two classes a day, the third is refused', async () => {
  const [sat] = weekend(2);
  assert.equal((await call('a', 'POST', '/bookings', { course_title: 'Wireshark (WCA)', room_id: 'room_online', days: [sat] })).status, 201);
  assert.equal((await call('b', 'POST', '/bookings', { course_title: 'Cisco ISE', room_id: 'room_online', days: [sat] })).status, 201);
  assert.equal((await call('admin', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_online', days: [sat] })).status, 409);
});

test('two people booking the last slot at the same moment: exactly one wins', async () => {
  const [sat] = weekend(3);
  const results = await Promise.all(['a', 'b'].map(who => call(who, 'POST', '/bookings', { course_title: 'HCIA Datacom', room_id: 'room_2', days: [sat] })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
});

test('past days and holidays are blocked for instructors but allowed for admins', async () => {
  const past = ymd(new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86400_000));
  assert.equal((await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_2', days: [past] })).status, 400);
  const [sat] = weekend(4);
  assert.equal((await call('admin', 'POST', '/admin/holidays', { day: sat, name: 'วันหยุดทดสอบ' })).status, 201);
  const blocked = await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_2', days: [sat] });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /วันหยุดทดสอบ/);
  const admin = await call('admin', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_2', days: [sat], instructor_id: 'ppl_a', status: 'confirmed' });
  assert.equal(admin.status, 201);
  assert.equal(admin.data.booking.status, 'confirmed');
  assert.equal(admin.data.booking.instructor_id, 'ppl_a');
});

test('instructors edit and cancel only their own pending bookings', async () => {
  const days = weekend(5);
  const { data } = await call('a', 'POST', '/bookings', { course_title: 'Cisco ISE', room_id: 'room_1', days });
  const id = data.booking.id;
  assert.equal((await call('b', 'PATCH', `/bookings/${id}`, { course_title: 'X' })).status, 403);
  const edited = await call('a', 'PATCH', `/bookings/${id}`, { course_title: 'Cisco ISE 3.3', is_private: true });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.booking.course_title, 'Cisco ISE 3.3');
  assert.equal(edited.data.booking.is_private, 1);
  // Instructors cannot change the status.
  await call('a', 'PATCH', `/bookings/${id}`, { status: 'confirmed' });
  assert.equal((await call('admin', 'GET', '/admin/requests')).data.bookings.find(b => b.id === id).status, 'pending');

  assert.equal((await call('admin', 'PATCH', `/bookings/${id}`, { status: 'confirmed' })).status, 200);
  assert.equal((await call('a', 'PATCH', `/bookings/${id}`, { note: 'late edit' })).status, 403);
  assert.equal((await call('a', 'POST', `/bookings/${id}/cancel`)).status, 403);

  const other = await call('a', 'POST', '/bookings', { course_title: 'BGP', room_id: 'room_2', days });
  const cancelled = await call('a', 'POST', `/bookings/${other.data.booking.id}/cancel`, { reason: 'written by instructor' });
  assert.equal(cancelled.data.booking.status, 'cancelled');
  assert.equal(cancelled.data.booking.admin_note, null);
  // The freed slot can be booked again.
  assert.equal((await call('b', 'POST', '/bookings', { course_title: 'BGP', room_id: 'room_2', days })).status, 201);
});

test('admin can move a booking; moving into a full room is refused and nothing changes', async () => {
  const days = weekend(6);
  const one = (await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_1', days })).data.booking;
  const two = (await call('b', 'POST', '/bookings', { course_title: 'BGP', room_id: 'room_2', days: [days[0]] })).data.booking;
  const refused = await call('admin', 'PATCH', `/bookings/${two.id}`, { room_id: 'room_1' });
  assert.equal(refused.status, 409);
  const after = (await call('admin', 'GET', `/board?${range(days)}`)).data.bookings.find(b => b.id === two.id);
  assert.equal(after.room_id, 'room_2');
  const moved = await call('admin', 'PATCH', `/bookings/${one.id}`, { days: [days[1]] });
  assert.deepEqual(moved.data.booking.days, [days[1]]);
  assert.equal((await call('admin', 'PATCH', `/bookings/${two.id}`, { room_id: 'room_1' })).status, 200);
});

test('requests list flags an instructor teaching two rooms on one day', async () => {
  const [sat] = weekend(7);
  await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_1', days: [sat] });
  const second = (await call('a', 'POST', '/bookings', { course_title: 'Wireshark (WCA)', room_id: 'room_online', days: [sat] })).data.booking;
  const req = (await call('admin', 'GET', '/admin/requests')).data.bookings.find(b => b.id === second.id);
  assert.equal(req.clashes.length, 1);
  assert.equal(req.clashes[0].course_title, 'CCNA');
});

test('admin issues a personal link; the old link stops working', async () => {
  const made = await call('admin', 'POST', '/admin/people', { name: 'อ.ซี', email: 'C@Example.test' });
  assert.equal(made.status, 201);
  assert.equal((await call('admin', 'POST', '/admin/people', { name: 'ซ้ำ', email: 'c@example.test' })).status, 409);
  const first = (await call('admin', 'POST', `/admin/people/${made.data.id}/link`)).data.link;
  assert.match(first, /\/#t=[A-Za-z0-9_-]{43}$/);
  const t1 = first.split('#t=')[1];
  assert.equal((await call(t1, 'GET', '/me')).data.me.name, 'อ.ซี');
  const t2 = (await call('admin', 'POST', `/admin/people/${made.data.id}/link`)).data.link.split('#t=')[1];
  assert.equal((await call(t1, 'GET', '/me')).status, 401);
  assert.equal((await call(t2, 'GET', '/me')).status, 200);
  await call('admin', 'PATCH', `/admin/people/${made.data.id}`, { active: false });
  assert.equal((await call(t2, 'GET', '/me')).status, 401);
  // The token itself is never stored or exported.
  const dump = (await call('admin', 'GET', '/admin/export.json')).data;
  assert.ok(!JSON.stringify(dump).includes(t2));
  assert.ok(!JSON.stringify(dump).includes('token_hash'));
});

test('admins cannot lock themselves out', async () => {
  assert.equal((await call('admin', 'PATCH', '/admin/people/ppl_admin', { active: false })).status, 400);
});

test('export: CSV per class day and a full JSON backup with Netprime mapping', async () => {
  const csv = await call('admin', 'GET', '/admin/export.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('Content-Disposition'), /attachment/);
  assert.ok(csv.data.includes('วันที่,ห้อง,หลักสูตร'));
  const json = (await call('admin', 'GET', '/admin/export.json')).data;
  assert.equal(json.format, 'netprime-teaching-schedule');
  assert.ok(json.bookings.length > 5);
  assert.ok(json.audit_log.length > 5);
  assert.ok(json.netprime_training_sessions.every(s => s.status === 'draft' && s.source_booking_id));
  assert.ok(json.netprime_training_sessions.length >= 1);
});

test('a new course name typed by an instructor joins the course list', async () => {
  const days = weekend(8);
  await call('b', 'POST', '/bookings', { course_title: 'SD-WAN Workshop', room_id: 'room_1', days });
  assert.ok((await call('a', 'GET', `/board?${range(days)}`)).data.courses.includes('SD-WAN Workshop'));
});

test('input validation', async () => {
  const [sat] = weekend(9);
  assert.equal((await call('a', 'POST', '/bookings', { course_title: ' ', room_id: 'room_1', days: [sat] })).status, 400);
  assert.equal((await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'nope', days: [sat] })).status, 400);
  assert.equal((await call('a', 'POST', '/bookings', { course_title: 'CCNA', room_id: 'room_1', days: ['2027-02-30'] })).status, 400);
  assert.equal((await call('a', 'GET', '/board?from=2027-01-01&to=2027-12-31')).status, 400);
});
