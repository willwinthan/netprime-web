-- ระบบลงตารางสอนชั่วคราว (แทน Google Sheet) ออกแบบให้ย้ายเข้าเว็บ Netprime ได้ภายหลัง
-- ดู schedule/README.md หัวข้อ "ย้ายข้อมูลเข้าเว็บจริง"

-- อาจารย์และแอดมิน เข้าใช้ด้วยลิงก์ส่วนตัว เก็บเฉพาะ SHA-256 ของโทเคน
CREATE TABLE people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,                         -- ใช้จับคู่กับบัญชี users ตอนย้ายเข้าเว็บจริง
    phone TEXT,
    role TEXT NOT NULL CHECK(role IN ('instructor', 'admin')) DEFAULT 'instructor',
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
    token_hash TEXT UNIQUE,             -- NULL = ยังไม่ได้สร้างลิงก์
    token_created_at TEXT,
    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX idx_people_email ON people (lower(email)) WHERE email IS NOT NULL;

-- ห้องเรียนและช่องทางออนไลน์; max_classes = จำนวนคลาสพร้อมกันต่อวัน
CREATE TABLE rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('room', 'online')) DEFAULT 'room',
    max_classes INTEGER NOT NULL DEFAULT 1 CHECK(max_classes BETWEEN 1 AND 10),
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- รายชื่อหลักสูตรให้เลือก (อาจารย์พิมพ์ชื่อใหม่เองได้)
CREATE TABLE courses (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL UNIQUE,
    vendor TEXT,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE holidays (
    day TEXT PRIMARY KEY,               -- YYYY-MM-DD (เวลาไทย)
    name TEXT NOT NULL
);

-- หนึ่งรายการ = หนึ่งรอบสอนในห้องเดียว อาจหลายวันไม่ติดกัน (ตรงกับ training_sessions.session_dates)
CREATE TABLE bookings (
    id TEXT PRIMARY KEY,
    instructor_id TEXT NOT NULL REFERENCES people(id),
    course_title TEXT NOT NULL,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    status TEXT NOT NULL CHECK(status IN ('pending', 'confirmed', 'cancelled')) DEFAULT 'pending',
    is_private INTEGER NOT NULL DEFAULT 0 CHECK(is_private IN (0, 1)), -- คลาสส่วนตัว: ปิดห้อง ไม่ขายบนเว็บ
    time_text TEXT,                     -- เช่น 09:00–16:00
    note TEXT,                          -- จากอาจารย์ถึงแอดมิน
    admin_note TEXT,                    -- จากแอดมิน เช่น เหตุผลที่ยกเลิก
    created_by TEXT REFERENCES people(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_bookings_instructor ON bookings (instructor_id);

CREATE TABLE booking_days (
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    day TEXT NOT NULL,                  -- YYYY-MM-DD
    PRIMARY KEY (booking_id, day)
);
CREATE INDEX idx_booking_days_day ON booking_days (day);

-- ประวัติการเปลี่ยนแปลงทั้งหมด เพื่อไม่ให้ข้อมูลหายระหว่างใช้งานและตอนย้ายระบบ
CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    person_id TEXT,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT,
    detail TEXT                         -- JSON
);

INSERT INTO rooms (id, name, kind, max_classes, sort) VALUES
  ('room_1', 'Room1', 'room', 1, 1),
  ('room_2', 'Room2', 'room', 1, 2),
  ('room_online', 'Online', 'online', 2, 3);

-- หลักสูตรจากตารางปี 2026 ใน Google Sheet เดิม
INSERT INTO courses (id, title, vendor) VALUES
  ('crs_ccna', 'CCNA', 'Cisco'),
  ('crs_ccie_wireless', 'CCIE Wireless', 'Cisco'),
  ('crs_cisco_ise', 'Cisco ISE', 'Cisco'),
  ('crs_cisco_wireless', 'Cisco Wireless', 'Cisco'),
  ('crs_c9800', 'Cisco C9800 WLC', 'Cisco'),
  ('crs_bgp', 'Cisco BGP', 'Cisco'),
  ('crs_hcia', 'HCIA Datacom', 'Huawei'),
  ('crs_clearpass', 'ClearPass Workshop', 'Aruba'),
  ('crs_aos8', 'Aruba Wireless AOS8', 'Aruba'),
  ('crs_fortigate', 'FortiGate Workshop', 'Fortinet'),
  ('crs_nse4', 'NSE4 FortiGate Admin 7.6', 'Fortinet'),
  ('crs_ethical', 'Ethical Hacking', NULL),
  ('crs_wlan', 'WLAN Fundamentals', NULL),
  ('crs_basic', 'Basic Network', NULL),
  ('crs_wca', 'Wireshark (WCA)', 'Wireshark');
