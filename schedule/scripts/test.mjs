// Runs schedule/tests/*.test.mjs: pure logic tests, then API tests against the real Worker with a disposable local D1.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const dir = fileURLToPath(new URL('..', import.meta.url));
const wrangler = resolve(dir, '../node_modules/wrangler/bin/wrangler.js');
const temp = await mkdtemp(join(tmpdir(), 'netprime-schedule-test-'));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(temp, 'logs'), CI: 'true' };
for (const key of Object.keys(env)) if (/^(CLOUDFLARE_|CF_)/.test(key)) delete env[key];
let worker, output = '';

async function run(args) {
  const child = spawn(process.execPath, args, { cwd: temp, env, stdio: 'pipe' });
  let text = '';
  child.stdout.on('data', c => { text += c; });
  child.stderr.on('data', c => { text += c; });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${args.slice(1, 4).join(' ')} failed:\n${text}`);
}

try {
  const unit = spawn(process.execPath, ['--test', resolve(dir, 'tests/logic.test.mjs')], { cwd: dir, env, stdio: 'inherit' });
  const [unitCode] = await once(unit, 'exit');
  if (unitCode !== 0) throw new Error('logic tests failed');

  const config = JSON.parse((await readFile(resolve(dir, 'wrangler.local.jsonc'), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  delete config.$schema;
  config.main = resolve(dir, 'src/index.ts');
  config.assets.directory = resolve(dir, 'public');
  config.d1_databases[0].migrations_dir = resolve(dir, 'migrations');
  const configPath = join(temp, 'wrangler.json');
  await writeFile(configPath, JSON.stringify(config));
  const persist = ['--persist-to', join(temp, 'state')];
  await run([wrangler, 'd1', 'migrations', 'apply', 'netprime-schedule-local', '--config', configPath, '--local', ...persist]);

  // Test people with known tokens (local throwaway DB only).
  const tokens = {};
  const rows = [['admin', 'ppl_admin', 'แอดมินทดสอบ', 'admin'], ['a', 'ppl_a', 'อ.เอ', 'instructor'], ['b', 'ppl_b', 'อ.บี', 'instructor']];
  const sql = rows.map(([key, id, name, role]) => {
    tokens[key] = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(tokens[key]).digest('hex');
    return `INSERT INTO people (id, name, email, role, token_hash) VALUES ('${id}', '${name}', '${key}@example.test', '${role}', '${hash}');`;
  }).join('\n');
  await run([wrangler, 'd1', 'execute', 'netprime-schedule-local', '--config', configPath, '--local', ...persist, '--command', sql]);

  const reservation = createServer();
  await new Promise((ok, fail) => { reservation.once('error', fail); reservation.listen(0, '127.0.0.1', ok); });
  const port = reservation.address().port;
  await new Promise(ok => reservation.close(ok));
  const base = `http://127.0.0.1:${port}`;
  worker = spawn(process.execPath, [wrangler, 'dev', '--config', configPath, '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--inspector-port', '0', ...persist], { cwd: temp, env, stdio: 'pipe' });
  const collect = c => { output = (output + c).slice(-20000); };
  worker.stdout.on('data', collect); worker.stderr.on('data', collect);
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    if (worker.exitCode !== null) throw new Error('Worker stopped before it was ready');
    try { ready = (await (await fetch(`${base}/`, { signal: AbortSignal.timeout(1000) })).text()).includes('ตารางสอน'); } catch { /* starting */ }
    if (!ready) await delay(250);
  }
  if (!ready) throw new Error('Worker did not become ready');
  const api = spawn(process.execPath, ['--test', '--test-concurrency=1', resolve(dir, 'tests/api.test.mjs')], {
    cwd: dir, env: { ...env, SCHEDULE_TEST_BASE: base, SCHEDULE_TEST_TOKENS: JSON.stringify(tokens) }, stdio: 'inherit'
  });
  const [code] = await once(api, 'exit');
  process.exitCode = code ?? 1;
} catch (err) {
  console.error(err.message);
  if (output) console.error(output);
  process.exitCode = 1;
} finally {
  if (worker && worker.exitCode === null) {
    const exited = once(worker, 'exit');
    worker.kill('SIGTERM');
    const force = setTimeout(() => worker.kill('SIGKILL'), 5000);
    await exited; clearTimeout(force);
  }
  await rm(temp, { recursive: true, force: true });
}
