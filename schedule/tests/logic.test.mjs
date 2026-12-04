import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bangkokToday, bookingsCsv, isYmd, normalizeDays, text, thaiDate, toNetprimeSession } from '../src/logic.ts';

test('bangkokToday rolls over at 17:00 UTC', () => {
  assert.equal(bangkokToday(Date.parse('2027-01-09T16:59:00Z')), '2027-01-09');
  assert.equal(bangkokToday(Date.parse('2027-01-09T17:00:00Z')), '2027-01-10');
});

test('isYmd accepts only real dates', () => {
  assert.ok(isYmd('2028-02-29'));
  for (const bad of ['2027-02-29', '2027-13-01', '2027-1-01', '', null, 20270101]) assert.equal(isYmd(bad), false);
});

test('normalizeDays dedupes, sorts and bounds the list', () => {
  assert.deepEqual(normalizeDays(['2027-01-10', '2027-01-09', '2027-01-10']).days, ['2027-01-09', '2027-01-10']);
  assert.ok(normalizeDays([]).error);
  assert.ok(normalizeDays(['2027-02-30']).error);
  const many = Array.from({ length: 61 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
  assert.ok(normalizeDays(many).error);
});

test('text trims, caps, and maps blank to null', () => {
  assert.equal(text('  CCNA  ', 120), 'CCNA');
  assert.equal(text('   ', 10), null);
  assert.equal(text(5, 10), undefined);
  assert.equal(text('abcdef', 3), 'abc');
});

test('thaiDate uses the Buddhist year', () => {
  assert.equal(thaiDate('2027-01-09'), '9 ม.ค. 2570');
});

const booking = over => ({
  id: 'bk_1', course_title: 'CCNA', room_name: 'Room1', room_kind: 'room', instructor_name: 'อ.เอ', instructor_email: 'a@x.test',
  status: 'confirmed', is_private: 0, time_text: '09:00–16:00', note: null, admin_note: null, days: ['2027-01-09', '2027-01-10'], ...over
});

test('CSV has one row per class day, a BOM, and neutralises formulas', () => {
  const csv = bookingsCsv([booking({ course_title: '=HYPERLINK("x")', days: ['2027-01-10', '2027-01-09'] })]);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith('2027-01-09,Room1,"\'=HYPERLINK(""x"")"'));
});

test('only confirmed public bookings map to Netprime sessions', () => {
  const s = toNetprimeSession(booking({ days: ['2027-01-16', '2027-01-09', '2027-01-10'] }));
  assert.equal(s.start_date, '2027-01-09');
  assert.equal(s.end_date, '2027-01-16');
  assert.equal(s.session_dates, JSON.stringify(['2027-01-09', '2027-01-10', '2027-01-16']));
  assert.equal(s.status, 'draft');
  assert.equal(toNetprimeSession(booking()).session_dates, null);
  assert.equal(toNetprimeSession(booking({ room_kind: 'online' })).mode, 'online');
  assert.equal(toNetprimeSession(booking({ status: 'pending' })), null);
  assert.equal(toNetprimeSession(booking({ is_private: 1 })), null);
});
