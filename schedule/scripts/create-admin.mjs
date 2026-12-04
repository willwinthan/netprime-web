// Creates the first admin (or any person) and writes their personal link to schedule/.admin-link.local.
// The link is never printed, so it does not end up in terminal logs.
//   node schedule/scripts/create-admin.mjs --name "แอดมิน" [--email a@b.c] [--role admin|instructor] [--remote --base https://...workers.dev]
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const remote = args.includes('--remote');
const name = opt('name');
const email = opt('email') ?? null;
const role = opt('role') ?? 'admin';
const base = (opt('base') ?? 'http://127.0.0.1:8790').replace(/\/$/, '');
if (!name) throw new Error('--name is required');
if (!['admin', 'instructor'].includes(role)) throw new Error('--role must be admin or instructor');
if (remote && !opt('base')) throw new Error('--remote needs --base (the deployed workers.dev URL)');

const dir = fileURLToPath(new URL('..', import.meta.url));
const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');
const id = `ppl_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const q = v => v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`;
const sql = `INSERT INTO people (id, name, email, role, token_hash, token_created_at) VALUES (${q(id)}, ${q(name)}, ${q(email)}, ${q(role)}, ${q(hash)}, CURRENT_TIMESTAMP);
INSERT INTO audit_log (person_id, action, entity, entity_id, detail) VALUES (NULL, 'create', 'person', ${q(id)}, ${q(JSON.stringify({ name, role, via: 'create-admin script' }))});`;

const wrangler = resolve(dir, '../node_modules/wrangler/bin/wrangler.js');
execFileSync(process.execPath, [wrangler, 'd1', 'execute', remote ? 'netprime-schedule' : 'netprime-schedule-local',
  '--config', remote ? 'wrangler.jsonc' : 'wrangler.local.jsonc', remote ? '--remote' : '--local', '--command', sql],
  { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });

const out = resolve(dir, '.admin-link.local');
appendFileSync(out, `${name} (${role})\n${base}/#t=${token}\n`, { mode: 0o600 });
console.log(`Created ${role} "${name}". Personal link saved to ${out} (not printed).`);
