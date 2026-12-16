import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createServer } from '../src/app.js';
import { bounds, dayStr, noonOf } from '../src/time.js';
import { splitPercent, weeklyMessage } from '../src/stats.js';

process.env.TZ = 'Europe/Madrid';

// Miércoles 11 nov 2026, 12:00 (hora local)
let clock = new Date(2026, 10, 11, 12, 0, 0).getTime();
let server;
let base;

before(async () => {
  const db = openDb(':memory:', { users: 'Ana,Luis' });
  server = createServer({ db, publicDir: new URL('../public', import.meta.url).pathname, now: () => clock });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, user, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(user ? { 'x-user': String(user) } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

test('la semana empieza en lunes y los días se calculan en hora local', () => {
  const b = bounds('week', 0, clock);
  assert.equal(b.from, new Date(2026, 10, 9).getTime());
  assert.equal(b.to, new Date(2026, 10, 16).getTime());
  assert.equal(bounds('week', -1, clock).from, new Date(2026, 10, 2).getTime());
  assert.equal(bounds('month', 0, clock).from, new Date(2026, 10, 1).getTime());
  assert.equal(dayStr(clock), '2026-11-11');
  assert.equal(noonOf('2026-11-10'), new Date(2026, 10, 10, 12).getTime());
  assert.equal(noonOf('2026-02-31'), null);
  assert.equal(noonOf('ayer'), null);
});

test('arranca con dos personas y tareas de ejemplo', async () => {
  const { data } = await call('GET', '/api/bootstrap', 1);
  assert.deepEqual(data.users.map((u) => u.name), ['Ana', 'Luis']);
  assert.ok(data.tasks.length >= 8);
});

test('exige saber quién eres', async () => {
  const { status } = await call('GET', '/api/bootstrap', null);
  assert.equal(status, 400);
});

test('apuntar por duración y balance semanal', async () => {
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 60 })).status, 200);
  assert.equal((await call('POST', '/api/entries/quick', 2, { task: 1, minutes: 20 })).status, 200);
  const { data } = await call('GET', '/api/summary?period=week', 1);
  assert.equal(data.totals[1], 60 * 60000);
  assert.equal(data.totals[2], 20 * 60000);
});

test('apuntar en otro día: se coloca a mediodía de ese día', async () => {
  const { status, data } = await call('POST', '/api/entries/quick', 2, { task: 2, minutes: 30, day: '2026-11-10' });
  assert.equal(status, 200);
  assert.equal(data.entry.start, new Date(2026, 10, 10, 12).getTime());
  assert.equal(data.entry.end - data.entry.start, 30 * 60000);
  assert.equal((await call('POST', '/api/entries/quick', 2, { task: 2, minutes: 30, day: '2026-11-12' })).status, 400); // futuro
  assert.equal((await call('POST', '/api/entries/quick', 2, { task: 2, minutes: 30, day: 'ayer' })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 2, { task: 2, minutes: 30, day: '2024-01-01' })).status, 400); // muy antiguo
  assert.equal((await call('POST', '/api/entries/quick', 2, { task: 2, minutes: 15, day: '2026-11-11' })).status, 200); // hoy
});

test('cronómetro: empezar, cambiar de tarea y parar', async () => {
  clock += 60_000;
  const a = await call('POST', '/api/timer/start', 2, { task: 2 });
  assert.equal(a.status, 200);
  clock += 10 * 60_000;
  const b = await call('POST', '/api/timer/start', 2, { task: 3 });
  assert.equal(b.data.stopped.entry.end - b.data.stopped.entry.start, 10 * 60_000);
  clock += 5_000; // menos de 30 s: se descarta
  const c = await call('POST', '/api/timer/stop', 2);
  assert.equal(c.data.discarded, true);
  assert.equal((await call('POST', '/api/timer/stop', 2)).status, 400);
});

test('editar exige motivo, solo el dueño, y deja historial', async () => {
  clock += 3 * 60_000;
  const { data: created } = await call('POST', '/api/entries/quick', 1, { task: 4, minutes: 30 });
  const id = created.entry.id;
  clock += 3 * 60_000;

  const other = await call('PATCH', `/api/entries/${id}`, 2, { minutes: 45, reason: 'intento ajeno' });
  assert.equal(other.status, 403);
  assert.equal((await call('PATCH', `/api/entries/${id}`, 1, { task: 5 })).status, 400); // sin motivo
  assert.equal((await call('PATCH', `/api/entries/${id}`, 1, { reason: 'Sin cambios' })).status, 400);

  const ok = await call('PATCH', `/api/entries/${id}`, 1, { task: 5, minutes: 45, day: '2026-11-10', reason: 'Me equivoqué' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.entry.task_id, 5);
  assert.equal(ok.data.entry.end - ok.data.entry.start, 45 * 60000);
  assert.equal(dayStr(ok.data.entry.start), '2026-11-10');
  assert.equal(ok.data.entry.edits, 1);

  const { data: hist } = await call('GET', `/api/entries/${id}/edits`, 2);
  assert.equal(hist.edits.length, 1);
  assert.equal(hist.edits[0].reason, 'Me equivoqué');
  assert.deepEqual(hist.edits[0].changes.task, { from: 4, to: 5 });
  assert.deepEqual(hist.edits[0].changes.minutes, { from: 30, to: 45 });
  assert.deepEqual(hist.edits[0].changes.day, { from: '2026-11-11', to: '2026-11-10' });

  // ya no se puede deshacer (tiene historial): hay que eliminar con motivo
  assert.equal((await call('POST', `/api/entries/${id}/undo`, 1)).status, 400);
  assert.equal((await call('DELETE', `/api/entries/${id}`, 1, {})).status, 400);
  assert.equal((await call('DELETE', `/api/entries/${id}`, 1, { reason: 'Duplicado' })).status, 200);
  const { data: list } = await call('GET', `/api/entries?from=${bounds('week', 0, clock).from}`, 1);
  assert.ok(!list.entries.some((e) => e.id === id));
});

test('deshacer un registro recién creado no deja rastro', async () => {
  const { data } = await call('POST', '/api/entries/quick', 2, { task: 6, minutes: 15 });
  assert.equal((await call('POST', `/api/entries/${data.entry.id}/undo`, 2)).status, 200);
});

test('valida duraciones', async () => {
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 0 })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 'mucho' })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 13 * 60 })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 999, minutes: 10 })).status, 400);
});

test('endpoint para Home Assistant: público, solo lectura y con minutos por persona', async () => {
  const { status, data } = await call('GET', '/api/ha', null);
  assert.equal(status, 200);
  assert.deepEqual(data.week.people.map((p) => p.name), ['Ana', 'Luis']);
  assert.equal(data.week.people[0].minutes, 60);
  assert.equal(data.week.total_minutes, data.week.people[0].minutes + data.week.people[1].minutes);
  assert.equal(data.week.people[0].percent + data.week.people[1].percent, 100);
  assert.equal(data.week.diff_minutes, data.week.people[0].minutes - data.week.people[1].minutes);
  assert.equal(typeof data.week.balanced, 'boolean');
  assert.ok(!('leader' in data.week), 'el reparto no señala a nadie «en cabeza»');
  assert.match(data.week.message, /Ana|Luis/);
  assert.ok(Array.isArray(data.tasks) && data.tasks[0].id);
  assert.ok(Array.isArray(data.active));
  assert.equal(data.today.people.length, 2);
  assert.equal((await call('POST', '/api/ha', null, {})).status, 404);
});

test('ranking e histórico', async () => {
  const { data: rank } = await call('GET', '/api/ranking?period=week', 1);
  assert.equal(rank.totals[1], 60 * 60000);
  assert.ok(rank.totals[2] > rank.totals[1]);
  assert.equal(rank.weeks.counted, 0);
  assert.deepEqual(Object.keys(rank.weeks).sort(), ['balanced', 'counted']);
  const { data: hist } = await call('GET', '/api/history?kind=week&n=4', 1);
  assert.equal(hist.periods.length, 4);
});

test('historial por días: días seguidos hacia atrás, con sus totales', async () => {
  const parte = async (n) => (await call('GET', `/api/history?kind=day&n=${n}`, 1)).data;
  const { kind, periods } = await parte(3);
  assert.equal(kind, 'day');
  assert.equal(periods.length, 3);
  const UN_DIA = 24 * 60 * 60 * 1000;
  for (const p of periods) assert.equal(p.to - p.from, UN_DIA);
  assert.equal(periods[0].from - periods[1].from, UN_DIA); // ayer
  assert.equal(periods[1].from - periods[2].from, UN_DIA); // anteayer
  assert.ok(periods[0].from <= clock && clock < periods[0].to, 'el primer día es hoy');

  // un apunte de ahora cae en el primer día y suma ahí
  const antes = periods[0].totals[1] || 0;
  await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 30, client_id: 'dia-test-0001' });
  const despues = (await parte(1)).periods[0].totals[1] || 0;
  assert.equal(despues - antes, 30 * 60_000);

  assert.equal((await call('GET', '/api/history?kind=dia&n=3', 1)).status, 400);
  // n se recorta a 1..60
  assert.equal((await call('GET', '/api/history?kind=day&n=-5', 1)).data.periods.length, 1);
  assert.equal((await call('GET', '/api/history?kind=day&n=999', 1)).data.periods.length, 60);
});

test('mensaje semanal', () => {
  const users = [{ id: 1, name: 'Ana' }, { id: 2, name: 'Luis' }];
  assert.match(weeklyMessage(users, { 1: 0, 2: 0 }), /ninguna tarea/);
  assert.match(weeklyMessage(users, { 1: 100 * 60000, 2: 95 * 60000 }), /equilibrado/);
  assert.match(weeklyMessage(users, { 1: 200 * 60000, 2: 100 * 60000 }), /Diferencia de 1 h 40 min/);
});

test('sin claves de push no hay rutas de avisos; ya no existe el registro con horas', async () => {
  assert.equal((await call('GET', '/api/push/key', null)).status, 404);
  assert.equal((await call('POST', '/api/entries', 1, { task: 1, start: clock - 3600_000, end: clock })).status, 404);
});

test('horas exactas y comentario opcional', async () => {
  const ok = await call('POST', '/api/entries/quick', 1, { task: 1, from: '09:00', to: '09:45', note: '  Desayuno   tostadas ' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.entry.start, new Date(2026, 10, 11, 9, 0).getTime());
  assert.equal(ok.data.entry.end, new Date(2026, 10, 11, 9, 45).getTime());
  assert.equal(ok.data.entry.note, 'Desayuno tostadas');
  assert.equal(ok.data.entry.timed, true);

  // otro día, con horas
  const prev = await call('POST', '/api/entries/quick', 1, { task: 1, day: '2026-11-10', from: '21:00', to: '21:30' });
  assert.equal(prev.status, 200);
  assert.equal(prev.data.entry.start, new Date(2026, 10, 10, 21, 0).getTime());

  // validaciones
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, from: '10:00' })).status, 400); // falta fin
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, from: '10:30', to: '10:00' })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, from: '23:00', to: '23:30' })).status, 400); // futuro
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, from: '25:00', to: '26:00' })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, day: '2026-11-10', from: '06:00', to: '19:00' })).status, 400); // más de 12 h
});

test('comentario en registro por duración y sugerencias', async () => {
  const { data } = await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 20, note: 'Cena' });
  assert.equal(data.entry.note, 'Cena');
  assert.equal(data.entry.timed, false);
  await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 20, note: 'Cena' });
  const { data: boot } = await call('GET', '/api/bootstrap', 1);
  assert.equal(boot.notes[1][0], 'Cena');
  assert.deepEqual((await call('GET', '/api/bootstrap', 2)).data.notes[1] ?? [], []); // solo las tuyas
});

test('editar horas y comentario deja historial', async () => {
  const { data: c } = await call('POST', '/api/entries/quick', 2, { task: 4, minutes: 30 });
  const id = c.entry.id;
  clock += 3 * 60_000;
  const ok = await call('PATCH', `/api/entries/${id}`, 2, { from: '10:00', to: '10:40', note: 'Baño pequeño', reason: 'Añado horas' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.entry.timed, true);
  assert.equal(ok.data.entry.end - ok.data.entry.start, 40 * 60000);
  assert.equal(ok.data.entry.note, 'Baño pequeño');
  const { data: hist } = await call('GET', `/api/entries/${id}/edits`, 1);
  assert.deepEqual(hist.edits[0].changes.time, { from: null, to: '10:00–10:40' });
  assert.deepEqual(hist.edits[0].changes.note, { from: null, to: 'Baño pequeño' });
  assert.equal((await call('PATCH', `/api/entries/${id}`, 2, { from: '10:00', reason: 'solo inicio' })).status, 400);
  assert.equal((await call('PATCH', `/api/entries/${id}`, 2, { from: '10:00', to: '10:40', note: 'Baño pequeño', reason: 'igual' })).status, 400);
  clock += 60_000; // el historial se ordena por instante: que las dos ediciones no coincidan
  const second = await call('PATCH', `/api/entries/${id}`, 2, { to: '10:50', from: '10:00', reason: 'Terminé más tarde' });
  assert.deepEqual((await call('GET', `/api/entries/${id}/edits`, 2)).data.edits[0].changes.time, { from: '10:00–10:40', to: '10:00–10:50' });
  assert.equal(second.data.entry.end - second.data.entry.start, 50 * 60000);
});

test('grupos de tareas: solo se apunta en las subtareas', async () => {
  const mk = async (body) => (await call('POST', '/api/tasks', 1, body)).data.id;
  const colada = await mk({ name: 'Colada', emoji: '🧺' });
  const poner = await mk({ name: 'Poner lavadora', default_min: 5, parent: colada });
  const tender = await mk({ name: 'Tender', default_min: 10, parent: colada });

  const { data: boot } = await call('GET', '/api/bootstrap', 1);
  assert.equal(boot.tasks.find((t) => t.id === poner).parent_id, colada);
  assert.equal(boot.tasks.find((t) => t.id === colada).parent_id, null);

  // el grupo no es apuntable; las subtareas sí
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: colada, minutes: 10 })).status, 400);
  assert.equal((await call('POST', '/api/timer/start', 1, { task: colada })).status, 400);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: poner, minutes: 5 })).status, 200);
  assert.equal((await call('POST', '/api/entries/quick', 2, { task: tender, minutes: 12 })).status, 200);

  // solo dos niveles
  assert.equal((await call('POST', '/api/tasks', 1, { name: 'Nieta', parent: poner })).status, 400);
  assert.equal((await call('PATCH', `/api/tasks/${colada}`, 1, { parent: tender })).status, 400);
  assert.equal((await call('PATCH', `/api/tasks/${tender}`, 1, { parent: tender })).status, 400);
  assert.equal((await call('PATCH', `/api/tasks/${tender}`, 1, { parent: 9999 })).status, 400);

  // sacar una subtarea del grupo y volver a meterla
  assert.equal((await call('PATCH', `/api/tasks/${tender}`, 1, { parent: null })).status, 200);
  assert.equal((await call('GET', '/api/bootstrap', 1)).data.tasks.find((t) => t.id === tender).parent_id, null);
  assert.equal((await call('PATCH', `/api/tasks/${tender}`, 1, { parent: colada })).status, 200);
  // editar el nombre sin tocar el grupo lo conserva
  await call('PATCH', `/api/tasks/${tender}`, 1, { name: 'Tender la ropa' });
  assert.equal((await call('GET', '/api/bootstrap', 1)).data.tasks.find((t) => t.id === tender).parent_id, colada);

  // Home Assistant solo ve tareas apuntables
  const { data: ha } = await call('GET', '/api/ha', null);
  assert.ok(!ha.tasks.some((t) => t.id === colada));
  assert.ok(ha.tasks.some((t) => t.id === poner));

  // al corregir un registro tampoco se puede mover a un grupo
  const { data: e } = await call('POST', '/api/entries/quick', 1, { task: poner, minutes: 5 });
  clock += 3 * 60_000;
  assert.equal((await call('PATCH', `/api/entries/${e.entry.id}`, 1, { task: colada, reason: 'prueba' })).status, 400);
});

test('orden manual: se manda la lista entera y se renumera', async () => {
  const mk = async (body) => (await call('POST', '/api/tasks', 1, body)).data.id;
  const g = await mk({ name: 'Jardín', emoji: '🌿' });
  const a = await mk({ name: 'Regar', default_min: 5, parent: g });
  const b = await mk({ name: 'Podar', default_min: 10, parent: g });
  const c = await mk({ name: 'Barrer', default_min: 5, parent: g });
  // sin usos recientes el orden es el de `sort`
  const order = async (pid) => (await call('GET', '/api/bootstrap', 1)).data.tasks
    .filter((t) => t.parent_id === pid && !t.archived).map((t) => t.name);
  assert.deepEqual(await order(g), ['Regar', 'Podar', 'Barrer']);

  // las subtareas de un grupo
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g, ids: [c, a, b] })).status, 200);
  assert.deepEqual(await order(g), ['Barrer', 'Regar', 'Podar']);

  // y las tareas sueltas con los grupos, en su propia lista
  const roots = async () => (await call('GET', '/api/bootstrap', 1)).data.tasks
    .filter((t) => !t.parent_id && !t.archived).map((t) => t.name);
  const antes = await roots();
  const girado = [...antes.slice(1), antes[0]];
  const ids = (await call('GET', '/api/bootstrap', 1)).data.tasks.filter((t) => !t.parent_id && !t.archived).map((t) => t.id);
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: null, ids: [...ids.slice(1), ids[0]] })).status, 200);
  assert.deepEqual(await roots(), girado);

  // mover las raíces no toca el orden de dentro del grupo
  assert.deepEqual(await order(g), ['Barrer', 'Regar', 'Podar']);

  // listas incompletas, repetidas o de otro grupo: se rechazan
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g, ids: [c, a] })).status, 400);
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g, ids: [c, a, a] })).status, 400);
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g, ids: [c, a, 9999] })).status, 400);
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: 9999, ids: [c, a, b] })).status, 400);
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g })).status, 400);
  // y una hermana oculta no cuenta: la lista sin ella sigue valiendo
  await call('PATCH', `/api/tasks/${a}`, 1, { archived: true });
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g, ids: [b, c] })).status, 200);
  assert.deepEqual(await order(g), ['Podar', 'Barrer']);
  // con la oculta incluida, no
  assert.equal((await call('POST', '/api/tasks/reorder', 1, { parent: g, ids: [b, c, a] })).status, 400);
});

test('migra una base de datos anterior sin grupos', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { DatabaseSync } = await import('node:sqlite');
  const file = `${mkdtempSync(`${tmpdir()}/parejo-`)}/old.db`;
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY, name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '🏠',
            default_min INTEGER NOT NULL DEFAULT 20, archived INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0);
            INSERT INTO tasks (name) VALUES ('Antigua');`);
  old.close();
  const db = openDb(file, { users: 'A,B' });
  assert.ok(db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'parent_id'));
  assert.equal(db.prepare('SELECT name FROM tasks WHERE id = 1').get().name, 'Antigua');
  db.close();
});

test('apuntar con retraso (`at`) y reintentos sin duplicar (`client_id`)', async () => {
  const at = clock - 90 * 60_000; // el toque fue hace hora y media
  const body = { task: 1, minutes: 30, at, client_id: 'abc12345-aaaa', note: 'Paseo largo' };
  const a = await call('POST', '/api/entries/quick', 1, body);
  assert.equal(a.status, 200);
  assert.equal(a.data.entry.end, at);
  assert.equal(a.data.entry.start, at - 30 * 60_000);
  assert.ok(!a.data.duplicate);

  const b = await call('POST', '/api/entries/quick', 1, body); // el móvil reenvía
  assert.equal(b.status, 200);
  assert.equal(b.data.duplicate, true);
  assert.equal(b.data.entry.id, a.data.entry.id);

  // otra persona puede usar el mismo identificador; un identificador raro se rechaza
  assert.equal((await call('POST', '/api/entries/quick', 2, body)).data.duplicate, undefined);
  assert.equal((await call('POST', '/api/entries/quick', 1, { ...body, client_id: 'x' })).status, 400);
  // `at` en el futuro se recorta a ahora; no es una forma de apuntar en el futuro
  const f = await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 10, at: clock + 5 * 3600_000 });
  assert.equal(f.data.entry.end, clock);
  assert.equal((await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 10, at: 'ayer' })).status, 400);
});

test('parar el cronómetro con retraso (`at`)', async () => {
  clock += 60_000;
  assert.equal((await call('POST', '/api/timer/start', 1, { task: 2 })).status, 200);
  const stopAt = clock + 25 * 60_000;
  clock += 40 * 60_000; // el móvil sincroniza mucho después de haber pulsado «Terminar»
  const r = await call('POST', '/api/timer/stop', 1, { at: stopAt, note: 'Sin conexión' });
  assert.equal(r.status, 200);
  assert.equal(r.data.entry.end - r.data.entry.start, 25 * 60_000);
  assert.equal(r.data.entry.note, 'Sin conexión');
});

test('bloquea rutas fuera de public', async () => {
  const res = await fetch(base + '/%2e%2e/package.json');
  assert.ok([403, 404].includes(res.status));
});

test('la versión se publica y el service worker lleva esa versión', async () => {
  const v = await call('GET', '/api/version');
  assert.equal(v.status, 200);
  assert.match(v.data.version, /^\d+\.\d+\.\d+-[0-9a-f]{8}$/);
  const sw = await (await fetch(`${base}/sw.js`)).text();
  assert.ok(sw.includes(`parejo-${v.data.version}`));
  assert.ok(!sw.includes('__VERSION__'));
});

test('alargar la duración de un registro reciente conserva el fin', async () => {
  const q = await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 30 });
  assert.equal(q.status, 200);
  const id = q.data.entry.id;
  const end = q.data.entry.end;
  const r = await call('PATCH', `/api/entries/${id}`, 1, { minutes: 45, reason: 'me quedé corto' });
  assert.equal(r.status, 200);
  assert.equal(r.data.entry.end, end);
  assert.equal(Math.round((r.data.entry.end - r.data.entry.start) / 60000), 45);
});

test('el detalle de un periodo no se corta en 500 registros', async () => {
  const day = '2026-10-05';
  for (let i = 0; i < 505; i++) {
    const m = 6 * 60 + i; // un minuto cada vez, desde las 06:00
    const t = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
    const r = await call('POST', '/api/entries/quick', 1, { task: 1, day, from: t(m), to: t(m + 1) });
    assert.equal(r.status, 200);
  }
  const from = new Date(2026, 9, 5).getTime(), to = new Date(2026, 9, 6).getTime();
  const def = await call('GET', `/api/entries?from=${from}&to=${to}`, 1);
  assert.equal(def.data.entries.length, 500);
  const all = await call('GET', `/api/entries?from=${from}&to=${to}&limit=20000`, 1);
  assert.equal(all.data.entries.length, 505);
});

test('personas: se renombran, pero no a vacío ni a un nombre eterno', async () => {
  const nombre = async () => (await call('GET', '/api/users', 1)).data.users.find((u) => u.id === 1).name;
  try {
    assert.equal((await call('PATCH', '/api/users/1', 1, { name: '  Ana María  ' })).status, 200);
    assert.equal(await nombre(), 'Ana María', 'se quitan los espacios de los extremos');

    await call('PATCH', '/api/users/1', 1, { name: 'x'.repeat(40) });
    assert.equal((await nombre()).length, 30, 'un nombre larguísimo se recorta');

    assert.equal((await call('PATCH', '/api/users/1', 1, { name: '   ' })).status, 400);
    assert.equal((await call('PATCH', '/api/users/1', 1, {})).status, 400, 'sin nombre no hay cambio');
    assert.equal((await call('PATCH', '/api/users/7', 1, { name: 'Nadie' })).status, 404);
  } finally {
    await call('PATCH', '/api/users/1', 1, { name: 'Ana' }); // como estaba
  }
  assert.equal(await nombre(), 'Ana');
});

test('tareas: nombre obligatorio, duración acotada y tarea que no existe', async () => {
  const mia = async (id) => (await call('GET', '/api/bootstrap', 1)).data.tasks.find((t) => t.id === id);
  assert.equal((await call('POST', '/api/tasks', 1, { name: '   ' })).status, 400);

  const { data: nueva } = await call('POST', '/api/tasks', 1, { name: 'Regar el patio', default_min: 999 });
  assert.equal((await mia(nueva.id)).default_min, 240, 'por arriba se acota a 4 h');
  assert.equal((await mia(nueva.id)).emoji, '🏠', 'sin icono, el de casa');

  const { data: corta } = await call('POST', '/api/tasks', 1, { name: 'Otra', default_min: -5 });
  assert.equal((await mia(corta.id)).default_min, 1, 'por abajo se acota a 1 min');

  assert.equal((await call('PATCH', `/api/tasks/${nueva.id}`, 1, { name: '  ' })).status, 400);
  assert.equal((await call('PATCH', '/api/tasks/9999', 1, { name: 'Fantasma' })).status, 400);
  assert.equal((await call('POST', '/api/tasks', 1, { name: 'Con padre que no existe', parent: 9999 })).status, 400);
});

test('lo que no existe: ruta o método', async () => {
  assert.equal((await call('GET', '/api/no-existe', 1)).status, 404);
  assert.equal((await call('POST', '/api/bootstrap', 1, {})).status, 404, 'ese método no toca ahí');
  // los ficheros de la interfaz solo se sirven con GET/HEAD
  const res = await fetch(base + '/index.html', { method: 'POST' });
  assert.equal(res.status, 405);
});

test('ni en el futuro ni de hace un año', async () => {
  const hhmm = (ms) => new Date(ms).toTimeString().slice(0, 5);
  // horas que terminan después de ahora: se rechaza
  assert.equal((await call('POST', '/api/entries/quick', 1, {
    task: 1, from: hhmm(clock - 2 * 3600_000), to: hhmm(clock + 2 * 3600_000),
  })).status, 400, 'no se apunta en el futuro');
  // por duración, con la hora del toque en el futuro: no falla, se recorta a ahora
  const { data } = await call('POST', '/api/entries/quick', 1, { task: 1, minutes: 15, at: clock + 3 * 3600_000 });
  assert.equal(data.entry.end, clock, 'el apunte se queda en el momento de guardarlo');
  assert.equal(data.entry.start, clock - 15 * 60_000);
  // y demasiado antiguo tampoco
  assert.equal((await call('POST', '/api/entries/quick', 1, {
    task: 1, day: '2020-01-01', from: '10:00', to: '11:00',
  })).status, 400, 'un día de hace años no entra');
});

test('bounds(): bordes de mes y de año, cambio de hora y periodo desconocido', () => {
  const HORA = 3600_000;
  // En España el reloj se mueve el último domingo de marzo y el de octubre.
  const primavera = bounds('day', 0, new Date(2026, 2, 29, 12).getTime());
  assert.equal(primavera.to - primavera.from, 23 * HORA, 'ese día dura una hora menos');
  const otono = bounds('day', 0, new Date(2026, 9, 25, 12).getTime());
  assert.equal(otono.to - otono.from, 25 * HORA, 'y ese, una más');
  assert.equal(new Date(primavera.from).getHours(), 0, 'el día empieza a medianoche');

  const marzo = bounds('month', 0, new Date(2026, 2, 15).getTime());
  assert.equal(new Date(marzo.from).getDate(), 1);
  assert.equal(new Date(marzo.to - 1).getDate(), 31);
  const diciembre = bounds('month', 0, new Date(2026, 11, 20).getTime());
  assert.equal(new Date(diciembre.to).getFullYear(), 2027, 'diciembre termina en enero');

  const anio = bounds('year', 0, new Date(2026, 5, 1).getTime());
  assert.deepEqual([new Date(anio.from).getFullYear(), new Date(anio.from).getMonth()], [2026, 0]);
  assert.equal(new Date(anio.to).getFullYear(), 2027);

  const todo = bounds('all');
  assert.ok(todo.from < todo.to);
  assert.throws(() => bounds('siglo'), /Periodo desconocido/);

  // y las utilidades de día
  assert.equal(dayStr(new Date(2026, 2, 29, 23, 30).getTime()), '2026-03-29');
  assert.equal(new Date(noonOf('2026-03-29')).getHours(), 12);
});

/* ---------- fusionar tareas ---------- */
const newTask = async (name) => (await call('POST', '/api/tasks', 1, { name, emoji: '🧪', default_min: 10 })).data.id;
const quick = async (user, task, minutes) => (await call('POST', '/api/entries/quick', user, { task, minutes })).data.entry;
const entriesOf = async (task) => (await call('GET', '/api/entries?from=1&limit=20000', 1)).data.entries.filter((e) => e.task_id === task);
const taskOf = async (id) => (await call('GET', '/api/bootstrap', 1)).data.tasks.find((t) => t.id === id);
const mins = (row) => Object.values(row.totals).reduce((a, b) => a + b, 0) / 60000;

test('fusionar: los registros pasan a la tarea destino y la origen se oculta', async () => {
  const a = await newTask('Fusion A');
  const b = await newTask('Fusion B');
  const ea = [await quick(1, a, 30), await quick(2, a, 20), await quick(1, a, 10)];
  const eb = [await quick(2, b, 15)];

  const r = await call('POST', `/api/tasks/${a}/merge`, 1, { into: b });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.moved, 3);
  assert.equal(r.data.dry_run, false);
  assert.equal(r.data.from.id, a);
  assert.equal(r.data.into.id, b);

  assert.equal((await taskOf(a)).archived, true);
  const tb = await taskOf(b);
  assert.equal(tb.name, 'Fusion B');
  assert.equal(tb.archived, false);

  assert.equal((await entriesOf(a)).length, 0);
  const ids = (await entriesOf(b)).map((e) => e.id).sort();
  assert.deepEqual(ids, [...ea, ...eb].map((e) => e.id).sort());

  const { data: s } = await call('GET', '/api/summary?period=all', 1);
  assert.equal(s.byTask.some((x) => x.task_id === a), false);
  assert.equal(mins(s.byTask.find((x) => x.task_id === b)), 75);
});

test('fusionar con dryRun cuenta los registros sin cambiar nada', async () => {
  const a = await newTask('Seco A');
  const b = await newTask('Seco B');
  await quick(1, a, 5); await quick(2, a, 5);
  const r = await call('POST', `/api/tasks/${a}/merge`, 1, { into: b, dryRun: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.moved, 2);
  assert.equal(r.data.dry_run, true);
  assert.equal((await entriesOf(a)).length, 2);
  assert.equal((await entriesOf(b)).length, 0);
  assert.equal((await taskOf(a)).archived, false);
});

test('fusionar: el aviso cuenta los registros visibles, no los borrados', async () => {
  const a = await newTask('Visible A');
  const b = await newTask('Visible B');
  const uno = await quick(1, a, 10);
  const dos = await quick(1, a, 5);
  assert.equal((await call('DELETE', `/api/entries/${dos.id}`, 1, { reason: 'prueba' })).status, 200);

  const seco = await call('POST', `/api/tasks/${a}/merge`, 1, { into: b, dryRun: true });
  assert.equal(seco.data.moved, 1, 'solo el que se ve');

  const real = await call('POST', `/api/tasks/${a}/merge`, 1, { into: b });
  assert.equal(real.data.moved, 1);
  // El borrado también viaja: nada se queda huérfano en la tarea oculta.
  const { data: filas } = await call('GET', '/api/entries?from=1&limit=20000', 1);
  assert.equal(filas.entries.filter((e) => e.task_id === b).length, 1);
  assert.equal(filas.entries.some((e) => e.id === uno.id && e.task_id === b), true);
});

test('fusionar: validaciones', async () => {
  const a = await newTask('Val A');
  const b = await newTask('Val B');
  const grupo = await newTask('Val grupo');
  await call('POST', '/api/tasks', 1, { name: 'Val hija', emoji: '🧪', default_min: 5, parent: grupo });
  const merge = (id, body, user = 1) => call('POST', `/api/tasks/${id}/merge`, user, body);

  assert.equal((await merge(a, { into: a })).status, 400);
  assert.equal((await merge(a, { into: 999999 })).status, 400);
  assert.equal((await merge(999999, { into: b })).status, 400);
  assert.equal((await merge(a, {})).status, 400);
  assert.equal((await merge(a, { into: '' })).status, 400);
  assert.equal((await merge(a, { into: 'x' })).status, 400);
  assert.equal((await merge(grupo, { into: b })).status, 400);
  assert.equal((await merge(a, { into: grupo })).status, 400);
  assert.equal((await merge(a, { into: b }, null)).status, 400, 'sin x-user');
  assert.equal((await taskOf(a)).archived, false, 'ninguna validación escribe nada');
});

test('fusionar: una tarea ya oculta no se fusiona, ni como origen ni como destino', async () => {
  const a = await newTask('Oculta A');
  const b = await newTask('Oculta B');
  assert.equal((await call('POST', `/api/tasks/${a}/merge`, 1, { into: b })).status, 200);
  const again = await call('POST', `/api/tasks/${a}/merge`, 1, { into: b });
  assert.equal(again.status, 400);
  assert.match(again.data.error ?? again.data.message ?? JSON.stringify(again.data), /ya está oculta/);
  const c = await newTask('Oculta C');
  assert.equal((await call('POST', `/api/tasks/${c}/merge`, 1, { into: a })).status, 400);
});

test('una URL con escape roto da 400, no 500', async () => {
  const res = await fetch(base + '/%E0%A4%A');
  assert.equal(res.status, 400);
});

test('/api/ha: los porcentajes suman 100 aunque caigan en .5 (75 y 45 min)', async () => {
  const db = openDb(':memory:', { users: 'Ana,Luis' });
  const t0 = new Date(2026, 10, 11, 12, 0, 0).getTime();
  const srv = createServer({ db, publicDir: new URL('../public', import.meta.url).pathname, now: () => t0 });
  await new Promise((r) => srv.listen(0, r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}`;
    const post = (user, minutes) => fetch(`${url}/api/entries/quick`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-user': String(user) },
      body: JSON.stringify({ task: 1, minutes }),
    });
    assert.equal((await post(1, 75)).status, 200);
    assert.equal((await post(2, 45)).status, 200);
    const data = await (await fetch(`${url}/api/ha`)).json();
    assert.deepEqual(data.week.people.map((p) => p.minutes), [75, 45]);
    assert.deepEqual(data.week.people.map((p) => p.percent), [63, 37]);
    assert.equal(data.week.people[0].percent + data.week.people[1].percent, 100);
  } finally { srv.close(); }
  assert.deepEqual(splitPercent(0, 0), [0, 0]);
});

test('Inicio ordena por usos del usuario actual (60 días) y suma los de las subtareas', async () => {
  const a = await newTask('Uso A');
  const b = await newTask('Uso B');
  const c = await newTask('Uso C');
  const g = (await call('POST', '/api/tasks', 1, { name: 'Uso grupo', emoji: '🧪' })).data.id;
  const h1 = (await call('POST', '/api/tasks', 1, { name: 'Uso parte 1', emoji: '🧪', parent: g })).data.id;
  const h2 = (await call('POST', '/api/tasks', 1, { name: 'Uso parte 2', emoji: '🧪', parent: g })).data.id;

  // Ana: dos en A, dos en B, una en C y una en cada parte del grupo. Luis: tres en C (no cuentan).
  await quick(1, a, 5); await quick(1, a, 5);
  await quick(1, b, 5); await quick(1, b, 5);
  await quick(1, c, 5);
  await quick(1, h1, 5); await quick(1, h2, 5);
  await quick(2, c, 5); await quick(2, c, 5); await quick(2, c, 5);
  // Fuera de la ventana de 60 días: no debe contar.
  await call('POST', '/api/entries/quick', 1, { task: c, minutes: 5, day: '2026-09-01' });

  const { data } = await call('GET', '/api/bootstrap', 1);
  const t = (id) => data.tasks.find((x) => x.id === id);
  assert.equal(t(a).uses, 2);
  assert.equal(t(c).uses, 1, 'lo apuntado hace 70 días no cuenta');
  assert.equal(t(g).uses, 2, 'el grupo suma los usos de sus partes');

  const pos = (id) => data.home.indexOf(id);
  assert.ok(pos(a) >= 0 && pos(b) >= 0 && pos(g) >= 0 && pos(c) >= 0);
  assert.ok(pos(a) < pos(b), 'empate a usos: manda el orden manual (sort)');
  assert.ok(pos(b) < pos(g) && pos(g) < pos(c), 'más usos primero');
  assert.ok(!data.home.includes(h1) && !data.home.includes(h2), 'la rejilla es de primer nivel');
});

test('nombre corto: opcional, se guarda, se conserva y se puede quitar', async () => {
  const { data: made } = await call('POST', '/api/tasks', 1, { name: 'Mantenimiento de electrodomésticos', short_name: '  Mantenimiento ' });
  const short = async () => (await call('GET', '/api/bootstrap', 1)).data.tasks.find((t) => t.id === made.id).short_name;
  assert.equal(await short(), 'Mantenimiento');
  // Un PATCH que no menciona el campo (otra pantalla, un cliente antiguo) no lo borra.
  assert.equal((await call('PATCH', `/api/tasks/${made.id}`, 1, { name: 'Mantenimiento de aparatos' })).status, 200);
  assert.equal(await short(), 'Mantenimiento');
  // Vacío o null lo quita; el nombre completo no cambia.
  assert.equal((await call('PATCH', `/api/tasks/${made.id}`, 1, { short_name: '' })).status, 200);
  assert.equal(await short(), null);
  const { data: noShort } = await call('POST', '/api/tasks', 1, { name: 'Sin corto' });
  assert.equal((await call('GET', '/api/bootstrap', 1)).data.tasks.find((t) => t.id === noShort.id).short_name, null);
  // Se recorta a 20 caracteres.
  await call('PATCH', `/api/tasks/${made.id}`, 1, { short_name: 'x'.repeat(50) });
  assert.equal((await short()).length, 20);
});

test('migración: una base anterior sin short_name se actualiza sin perder tareas', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'parejo-'));
  const file = path.join(dir, 'viejo.db');
  try {
    const viejo = openDb(file, { users: 'Ana,Luis' });
    const n = viejo.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
    viejo.exec('ALTER TABLE tasks DROP COLUMN short_name');
    viejo.close();
    const nuevo = openDb(file, { users: 'Ana,Luis' });
    assert.ok(nuevo.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'short_name'));
    assert.equal(nuevo.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, n);
    nuevo.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
