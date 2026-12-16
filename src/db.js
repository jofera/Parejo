import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const COLORS = ['#0b8576', '#c9600a'];

// Tareas de ejemplo, genéricas y habituales en cualquier hogar (cada hogar las adapta desde la app).
// [emoji, nombre, minutos habituales, posición en pantalla, nombre corto opcional para las casillas]. Primero las tareas sueltas y luego
// los grupos con sus subtareas (el orden de inserción solo afecta a los identificadores).
// Ojo: el array va por orden de inserción (los identificadores ya usados en las pruebas no se
// mueven) y quien manda en pantalla es el cuarto campo, no la posición en esta lista. Por eso las
// tareas nuevas se añaden al final aunque su `sort` las coloque en medio.
const DEFAULT_TASKS = [
  ['🍳', 'Cocinar', 45, 0],
  ['🧽', 'Recoger la cocina', 15, 1],
  ['🧹', 'Pasar la aspiradora', 20, 5],
  ['🚿', 'Limpiar el baño', 30, 7],
  ['🗑️', 'Tirar la basura', 10, 10],
  ['🛏️', 'Hacer la cama', 5, 11],
  ['🧼', 'Limpieza a fondo', 60, 8],
  ['🍴', 'Poner y quitar la mesa', 10, 2, 'La mesa'],
  ['🧽', 'Fregar el suelo', 20, 6],
  ['🛏️', 'Cambiar las sábanas', 15, 9],
  ['🪟', 'Limpiar cristales y ventanas', 30, 12, 'Cristales'],
];
// [emoji, nombre, posición en pantalla, [[emoji, nombre, minutos habituales], ...], nombre corto opcional]
const DEFAULT_GROUPS = [
  ['🍽️', 'Lavavajillas', 3, [
    ['📥', 'Poner el lavavajillas', 5],
    ['📤', 'Recoger el lavavajillas', 10],
  ]],
  ['👕', 'Ropa', 4, [
    ['🧺', 'Poner la lavadora', 5],
    ['🌬️', 'Tender la ropa', 10],
    ['🧦', 'Recoger la ropa tendida', 10],
    ['🗄️', 'Doblar y guardar la ropa', 20],
    ['👔', 'Planchar', 30],
  ]],
  ['🛒', 'Compra', 13, [
    ['🛍️', 'Hacer la compra', 60],
    ['📦', 'Guardar la compra', 10],
  ]],
  ['🏡', 'Gestión del hogar', 14, [
    ['📋', 'Planificar menús', 10],
    ['🧾', 'Facturas y papeleo', 15],
    ['📞', 'Llamar a técnicos y pedir citas', 15],
    ['🏃', 'Recados', 30],
  ], 'Gestión'],
];

export function openDb(file, { users = 'Persona 1,Persona 2' } = {}) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '🏠',
      default_min INTEGER NOT NULL DEFAULT 20,
      archived INTEGER NOT NULL DEFAULT 0,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      task_id INTEGER NOT NULL REFERENCES tasks(id),
      start_ts INTEGER NOT NULL,
      end_ts INTEGER,
      note TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS entries_start ON entries(start_ts);
    CREATE INDEX IF NOT EXISTS entries_user ON entries(user_id, start_ts);
    CREATE TABLE IF NOT EXISTS entry_edits (
      id INTEGER PRIMARY KEY,
      entry_id INTEGER NOT NULL REFERENCES entries(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      at INTEGER NOT NULL,
      changes TEXT NOT NULL,
      reason TEXT NOT NULL
    );
  `);

  // Migraciones: bases de datos creadas con versiones anteriores.
  if (!db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'parent_id')) {
    db.exec('ALTER TABLE tasks ADD COLUMN parent_id INTEGER REFERENCES tasks(id)');
  }

  // Nombre corto opcional: solo lo usan las casillas de Inicio, donde el nombre largo no cabe.
  if (!db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'short_name')) {
    db.exec('ALTER TABLE tasks ADD COLUMN short_name TEXT');
  }

  if (!db.prepare('PRAGMA table_info(entries)').all().some((c) => c.name === 'client_id')) {
    db.exec('ALTER TABLE entries ADD COLUMN client_id TEXT');
  }
  // Identificador que genera el móvil al apuntar: un reintento no duplica el registro.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS entries_client ON entries(user_id, client_id) WHERE client_id IS NOT NULL');

  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) {
    const names = users.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 2);
    while (names.length < 2) names.push(`Persona ${names.length + 1}`);
    names.forEach((name, i) =>
      db.prepare('INSERT INTO users (name, color) VALUES (?, ?)').run(name, COLORS[i]),
    );
  }
  if (db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n === 0) {
    const insert = db.prepare('INSERT INTO tasks (emoji, name, default_min, sort, parent_id, short_name) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [emoji, name, min, sort, short] of DEFAULT_TASKS) insert.run(emoji, name, min, sort, null, short ?? null);
    for (const [emoji, name, sort, children, short] of DEFAULT_GROUPS) {
      const parent = Number(insert.run(emoji, name, 20, sort, null, short ?? null).lastInsertRowid);
      children.forEach(([e, n, min], i) => insert.run(e, n, min, i, parent, null));
    }
  }
  return db;
}
