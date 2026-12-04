# ตารางสอน Netprime (ระบบชั่วคราวแทน Google Sheet)

เว็บแยกสำหรับให้อาจารย์ลงตารางสอนเอง และให้แอดมินตรวจ/ยืนยัน แทนไฟล์ `NetPrime_2026_Weekly-Calendar.xlsx`
ใช้ไปก่อนจนกว่าเว็บ Netprime หลักจะเปิดใช้จริง แล้วค่อยย้ายข้อมูลเข้าไป (ดูหัวข้อสุดท้าย)

- Worker + D1 ของตัวเอง ไม่แตะฐานข้อมูลของเว็บหลัก
- หน้าเว็บเป็น HTML/JS ล้วนใน `public/` (ไม่มี build step) API อยู่ใน `src/index.ts`
- โครงสร้างข้อมูล: `migrations/0001_init.sql`

## วิธีใช้งาน

**อาจารย์**
1. เปิดลิงก์ส่วนตัวที่แอดมินส่งให้ (bookmark ไว้ได้เลย ไม่ต้องจำรหัส)
2. หน้า "ตารางห้อง" กดช่อง `+ ว่าง` ได้หลายช่อง ข้ามสัปดาห์ได้ (เช่น ส.-อา. 2 สัปดาห์ติด หรือเสาร์อย่างเดียว)
3. พิมพ์/เลือกหลักสูตร แล้วกด "ส่งให้แอดมิน" ช่องนั้นจะถูกล็อกทันที (สถานะ "รอยืนยัน")
4. ระหว่างรอยืนยัน แก้ไขหรือยกเลิกเองได้ที่ "รายการของฉัน" เมื่อแอดมินยืนยันแล้วต้องติดต่อแอดมิน

**แอดมิน**
- "คำขอรอยืนยัน": กดยืนยัน/แก้ไข/ยกเลิก (ใส่เหตุผลให้อาจารย์เห็น) มีป้ายเตือนเมื่ออาจารย์คนเดียวลงสอนหลายห้องในวันเดียว
- "ตารางห้อง": เห็นทุกรายการพร้อมชื่ออาจารย์ ลงแทนอาจารย์ได้ ลงย้อนหลัง/วันหยุดได้ ส่งออก Excel (CSV) และสำรองข้อมูลทั้งหมด (JSON)
- "อาจารย์": เพิ่มรายชื่อ, สร้างลิงก์ (สร้างใหม่ = ลิงก์เดิมใช้ไม่ได้ทันที), ปิดใช้งาน
- "ห้อง / วันหยุด / หลักสูตร": ตั้งจำนวนคลาสต่อวันของแต่ละห้อง (ค่าเริ่มต้น Room1 = 1, Room2 = 1, Online = 2), เพิ่มวันหยุด, จัดรายชื่อหลักสูตร
- "ประวัติ": ทุกการเปลี่ยนแปลงถูกบันทึก (audit log) ไม่มีการลบรายการจริง การยกเลิกเปลี่ยนสถานะเป็น `cancelled`

กติกา: ห้องหนึ่งรับได้ไม่เกิน `max_classes` คลาสต่อวัน (ตรวจซ้ำตอนบันทึก กันสองคนจองช่องสุดท้ายพร้อมกัน)
อาจารย์ลงวันที่ผ่านมาแล้วหรือวันหยุดไม่ได้ แอดมินลงได้

## ความปลอดภัยของลิงก์

ลิงก์มีรูปแบบ `https://<โดเมน>/#t=<โทเคน>` โทเคนอยู่หลัง `#` จึงไม่ถูกส่งไปกับ request หรือ referrer
หน้าเว็บย้ายโทเคนไปเก็บใน localStorage แล้วลบออกจากแถบที่อยู่ทันที ฐานข้อมูลเก็บแค่ SHA-256 ของโทเคน
ไฟล์ส่งออกไม่มีโทเคนหรือ hash ถ้าลิงก์หลุด ให้แอดมินกด "สร้างลิงก์ใหม่"

## พัฒนาในเครื่อง

```sh
pnpm --filter schedule run db:setup:local                          # สร้าง D1 ในเครื่องจาก migrations
node schedule/scripts/create-admin.mjs --name "แอดมิน"              # ลิงก์ถูกเขียนลง schedule/.admin-link.local (ไม่พิมพ์ออกจอ)
pnpm --filter schedule run dev                                      # http://127.0.0.1:8790
pnpm run test:schedule                                              # unit + API tests กับ D1 ชั่วคราว
```

## Deploy

```sh
# ครั้งแรก: คัดลอก schedule/wrangler.example.jsonc เป็น schedule/wrangler.jsonc (ไฟล์นี้ไม่ถูก commit)
# สร้างฐานข้อมูล แล้วใส่ database_id (และ account_id ถ้ามีหลายบัญชี) ลงใน wrangler.jsonc
pnpm --filter schedule exec wrangler d1 create netprime-schedule
pnpm --filter schedule exec wrangler d1 migrations apply netprime-schedule --remote
pnpm --filter schedule run deploy
node schedule/scripts/create-admin.mjs --name "ชื่อแอดมิน" --remote --base https://netprime-schedule.<subdomain>.workers.dev

# ครั้งต่อไป: migration ใหม่ (ถ้ามี) แล้ว deploy
pnpm --filter schedule exec wrangler d1 migrations apply netprime-schedule --remote
pnpm --filter schedule run deploy
```

สำรองข้อมูล: ปุ่ม "สำรองข้อมูลทั้งหมด" ในหน้าแอดมิน หรือ `wrangler d1 export netprime-schedule --remote --output backup.sql`

## ย้ายข้อมูลเข้าเว็บจริง

ไฟล์จาก "สำรองข้อมูลทั้งหมด" (`format: netprime-teaching-schedule`, `version: 1`) มีครบทุกตาราง และมี
`netprime_training_sessions` ที่แปลงไว้แล้วตามคอลัมน์ของ `training_sessions` ในเว็บหลัก (`backend/schema.sql`, migration 0030)

| ระบบนี้ | เว็บหลัก | หมายเหตุ |
| --- | --- | --- |
| `people` (role instructor) | `users` + `user_roles` (instructor) | จับคู่ด้วยอีเมล จึงควรกรอกอีเมลอาจารย์ให้ครบ |
| `bookings` ที่ `confirmed` และไม่ใช่คลาสส่วนตัว | `training_sessions` สถานะ `draft` | แอดมินใส่ราคา/ที่นั่งแล้วค่อยเปิดรับสมัคร |
| `booking_days` | `start_date`, `end_date`, `session_dates` | วันไม่ติดกันเก็บใน `session_dates` (JSON) |
| `rooms` | `location` (และ `mode` = online สำหรับห้องออนไลน์) | ถ้าเว็บหลักทำตารางห้องเพิ่ม ใช้ `rooms` ได้ตรงๆ |
| คลาสส่วนตัว, รายการรอยืนยัน/ยกเลิก, `holidays`, `audit_log` | ยังไม่มีที่เก็บในเว็บหลัก | อยู่ครบในไฟล์สำรอง ย้ายตามเมื่อเว็บหลักมีหน้าจองห้อง |

ยังไม่มีสคริปต์นำเข้า ตอนเขียนสคริปต์ให้ใช้ `source_booking_id` ของแต่ละแถวกันนำเข้าซ้ำ (`training_sessions` ยังไม่มีคอลัมน์นี้ ต้องเพิ่มหรือเก็บคู่ไว้ที่อื่น) ตอนทำหน้าจองห้องในเว็บหลัก ให้ยกหน้า `public/` และ
`src/index.ts` ไปเป็นหน้า React ใน console (`frontend-admin`) และ router ใน `backend/src/handlers/` โดยใช้ `rbac(["instructor", "admin"])` แทนลิงก์ส่วนตัว
