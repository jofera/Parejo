// Parejo: interfaz sin dependencias ni paso de build.
// Principio de diseño: apuntar una tarea es elegir tarea → duración → Guardar, y lo habitual va preseleccionado.

const $app = document.getElementById('app');
const $layer = document.getElementById('layer');

/* ---------- utilidades ---------- */
// Iconos en SVG en línea. `h()` crea elementos con createElement, que no sirve para SVG, así que el
// markup (constante, nunca con datos) entra por innerHTML.
const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
};
function icon(name, cls = '') {
  const el = h('span', { class: cls, 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return el;
}

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* sin almacenamiento */ } },
};

// Sin zoom con pellizco (Safari ignora user-scalable=no).
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault());

const S = {
  me: Number(store.get('me')) || null,
  tab: 'home',
  users: [], tasks: [], notes: {}, active: [], settings: {}, week: null, today: [], order: null, home: null,
  skew: 0, histKind: 'week', histOpen: null, histTask: null, rankPeriod: 'week', rankOpen: new Set(), renderToken: 0,
  offline: false, snapAt: null, update: false,
  // Ajustes: la sección abierta (null = portada) y qué grupos están desplegados en Tareas.
  morePage: null, openGroups: new Set(), openArchived: false, sortMode: false, taskQuery: '',
};

// Si el servidor no responde (sin red, fuera de casa, NAS apagado) el error lleva `offline: true`.
async function api(path, { method = 'GET', body } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  const offline = () => Object.assign(new Error('Sin conexión con el servidor.'), { offline: true });
  let res, data;
  try {
    res = await fetch(path, {
      method,
      headers: { 'content-type': 'application/json', ...(S.me ? { 'x-user': String(S.me) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
    data = await res.json().catch(() => ({}));
  } catch { throw offline(); } finally { clearTimeout(timer); }
  if ([502, 503, 504].includes(res.status)) throw offline();
  if (!res.ok) throw new Error(data.error || 'Algo ha fallado. Inténtalo de nuevo.');
  return data;
}

// Lecturas de solo consulta (historial, ranking): se guarda la última respuesta buena
// para poder verlas sin conexión. Los datos dependen de quién eres, por eso la clave lleva S.me.
async function apiCached(path) {
  const key = `c${S.me}:${path}`;
  try {
    const data = await api(path);
    store.set(key, JSON.stringify({ at: Date.now(), data }));
    return data;
  } catch (e) {
    if (!e.offline) throw e;
    let hit = null;
    try { hit = JSON.parse(store.get(key) || 'null'); } catch { hit = null; }
    if (!hit) throw e;
    S.offline = true;
    S.snapAt = Math.min(S.snapAt || hit.at, hit.at);
    return hit.data;
  }
}

const pad = (n) => String(n).padStart(2, '0');
const dateStr = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeStr = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const parseLocal = (date, time) => { const [y, m, d] = date.split('-').map(Number); const [hh, mm] = time.split(':').map(Number); return new Date(y, m - 1, d, hh, mm).getTime(); };
const midnight = (ms = Date.now()) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const serverNow = () => Date.now() + S.skew;

function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60), r = m % 60;
  return r ? `${hh} h ${r} min` : `${hh} h`;
}
function dayLabel(ms) {
  const diff = Math.round((midnight() - midnight(ms)) / 864e5);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  return new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'short' }).format(ms);
}
function periodLabel(kind, p, i) {
  if (kind === 'day') {
    if (i === 0) return 'Hoy';
    if (i === 1) return 'Ayer';
    return new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'short' }).format(p.from);
  }
  if (kind === 'week') {
    if (i === 0) return 'Esta semana';
    if (i === 1) return 'Semana pasada';
    const f = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });
    return `${f.format(p.from)} – ${f.format(p.to - 864e5)}`;
  }
  if (kind === 'month') return new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' }).format(p.from);
  return String(new Date(p.from).getFullYear());
}

const user = (id) => S.users.find((u) => u.id === id);
const other = () => S.users.find((u) => u.id !== S.me);
const task = (id) => S.tasks.find((t) => t.id === id) || { emoji: '🏠', name: 'Tarea' };
const childrenOf = (id) => S.tasks.filter((t) => t.parent_id === id);
const isGroup = (t) => childrenOf(t.id).length > 0;
const parentOf = (t) => (t.parent_id ? S.tasks.find((x) => x.id === t.parent_id) : null);
const fullName = (t) => { const p = parentOf(t); return p ? `${p.name} › ${t.name}` : t.name; };
const liveChildren = (g) => childrenOf(g.id).filter((c) => !c.archived);
// Inicio: tareas sueltas y grupos (un grupo sin subtareas visibles no se muestra).
const topTasks = () => S.tasks.filter((t) => !t.archived && !t.parent_id && (!isGroup(t) || liveChildren(t).length));
// Nombre en las casillas: el corto si lo hay (el completo se ve en la hoja y en Ajustes).
const tileName = (t) => t.short_name || t.name;
// Las casillas de Inicio: el orden de uso que manda el servidor (lo más usado por esta persona primero);
// el manual (`sort`) solo desempata y sigue mandando en Ajustes → Tareas y en la hoja «Más tareas».
const HOME_TILES = 9;
function homeTasks() {
  const todas = S.home
    ? [...topTasks()].sort((x, y) => {
        const i = S.home.indexOf(x.id), j = S.home.indexOf(y.id);
        return (i < 0 ? 1e9 + x.sort : i) - (j < 0 ? 1e9 + y.sort : j);
      })
    : topTasks();
  return todas.slice(0, HOME_TILES);
}
// Tareas en las que se puede apuntar: las que no son grupos.
const leafTasks = () => S.tasks.filter((t) => !t.archived && !isGroup(t) && !parentOf(t)?.archived);
const buzz = () => navigator.vibrate?.(15);

/* ---------- toast y hojas ---------- */
// El aviso es un banner dentro del flujo (arriba de #app): empuja el contenido en vez de taparlo.
let toastTimer, toastState = null;
function toastNode() {
  if (!toastState) return null;
  const { msg, action } = toastState;
  return h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'bubble' }, h('span', null, msg),
      action && h('button', { onclick: () => { hideToast(); action.fn(); } }, action.label)));
}
function paintToast() {
  $app.querySelector('#toast')?.remove();
  const n = toastNode();
  if (n) $app.prepend(n);
}
function toast(msg, action, ms = 6000) {
  clearTimeout(toastTimer);
  toastState = { msg, action };
  paintToast();
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { clearTimeout(toastTimer); toastState = null; paintToast(); }
const fail = (e) => toast(e.message || String(e), null, 4500);

// Hojas inferiores. Se cierran con ✕, tocando fuera, deslizando hacia abajo, con Escape o con
// «atrás» en Android: abrir una hoja añade una entrada al historial y cerrarla la quita.
let skipPop = false;
function closeSheet() {
  if (!$layer.firstChild) return;
  $layer.replaceChildren();
  if (history.state?.sheet) { skipPop = true; history.back(); }
}
window.addEventListener('popstate', () => {
  if (skipPop) { skipPop = false; return; }
  $layer.replaceChildren();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

function sheet(build) {
  hideToast();
  const close = closeSheet;
  const el = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'grab' }),
    h('button', { class: 'x', 'aria-label': 'Cerrar', onclick: close }, '✕'),
    build(close));
  swipeToClose(el, close);
  if (!history.state?.sheet || skipPop) history.pushState({ sheet: true }, '');
  const backdrop = h('div', { class: 'backdrop', onclick: close });
  backdrop.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  $layer.replaceChildren(backdrop, el);
  return close;
}

// Arrastrar la hoja hacia abajo (estando arriba del todo) la cierra; si no se arrastra lo bastante, vuelve.
function swipeToClose(el, close) {
  let y0 = null, dy = 0;
  el.addEventListener('touchstart', (e) => {
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
    y0 = el.scrollTop <= 0 && !field && e.touches.length === 1 ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  // No pasivo para poder cortar el gesto: si no, iOS lo pasa a la pantalla de detrás y la desplaza.
  el.addEventListener('touchmove', (e) => {
    const scrolls = el.scrollHeight > el.clientHeight;
    if (y0 == null) { if (!scrolls) e.preventDefault(); return; }
    dy = Math.max(0, e.touches[0].clientY - y0);
    if (dy > 0 || !scrolls) e.preventDefault();
    if (dy > 6) { el.style.transition = 'none'; el.style.transform = `translateY(${dy}px)`; }
  }, { passive: false });
  el.addEventListener('touchend', () => {
    if (y0 == null) return;
    y0 = null;
    if (dy > 90) { close(); return; }
    el.style.transition = 'transform .18s ease';
    el.style.transform = '';
  });
}

/* ---------- sin conexión ---------- */
// Lo que se apunta sin llegar al servidor se guarda en el móvil (`outbox`) y se envía solo cuando
// vuelve la conexión: al abrir la app, al recuperar la red o en el refresco periódico. Cada envío
// lleva su `client_id` (el servidor ignora un reintento) y el instante real del toque (`at`).
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
const outbox = {
  all() { try { return JSON.parse(store.get('outbox') || '[]'); } catch { return []; } },
  save(list) { if (list.length) store.set('outbox', JSON.stringify(list)); else store.del('outbox'); },
  mine() { return this.all().filter((o) => o.user === S.me); },
  add(op) { this.save([...this.all(), op]); },
  remove(id) { this.save(this.all().filter((o) => o.id !== id)); },
};

// Registros pendientes como si fueran del servidor (para verlos en «Hoy» y sumarlos al balance).
function pendingEntries() {
  return outbox.mine().map((o) => {
    if (o.kind === 'stop') return { id: `p${o.id}`, pending: true, op: o.id, user_id: o.user, task_id: o.task, start: o.start, end: o.body.at, timed: true, note: o.body.note || null };
    const b = o.body;
    let start, end;
    if (b.from && b.to) { const d = b.day || dateStr(b.at); start = parseLocal(d, b.from); end = parseLocal(d, b.to); }
    else if (b.day && b.day !== dateStr(b.at)) { start = parseLocal(b.day, '12:00'); end = start + b.minutes * 60000; }
    else { end = b.at; start = end - b.minutes * 60000; }
    return { id: `p${o.id}`, pending: true, op: o.id, user_id: o.user, task_id: b.task, start, end, timed: !!(b.from && b.to), note: b.note || null };
  });
}

// Lo terminado hoy, incluido lo pendiente de enviar. Un apunte que ya está en el servidor y sigue
// además en la cola del móvil (pasa si se corta la respuesta justo después de guardarlo allí) se
// cuenta una sola vez: si no, saldría repetido en la lista y sumaría doble en el reparto del día.
const entryKey = (e) => `${e.user_id}|${e.task_id}|${e.start}|${e.end}`;
function todayDone() {
  const hechos = S.today.filter((e) => e.end);
  const ya = new Set(hechos.map(entryKey));
  const pendientes = pendingEntries().filter((p) => p.start >= midnight() && !ya.has(entryKey(p)));
  return [...pendientes, ...hechos];
}
function todayTotals() {
  const totals = {};
  for (const e of todayDone()) totals[e.user_id] = (totals[e.user_id] || 0) + (e.end - e.start);
  return totals;
}

// Lo que aún no ha salido del móvil y cae dentro de un periodo (el `from`/`to` de /api/history).
// `known` son los registros ya descargados de ese periodo: con ellos se descarta el apunte que está
// a la vez en la cola y en el servidor, igual que hace todayDone().
function pendingIn(period, known = null) {
  const ya = new Set((known || []).map(entryKey));
  return pendingEntries().filter((p) => p.start >= period.from && p.start < period.to && !ya.has(entryKey(p)));
}
function periodTotals(period, known = null) {
  const totals = { ...period.totals };
  for (const p of pendingIn(period, known)) totals[p.user_id] = (totals[p.user_id] || 0) + (p.end - p.start);
  return totals;
}

let flushing = false;
async function flush() {
  if (flushing || !S.me) return false;
  flushing = true;
  let sent = false;
  try {
    for (const op of outbox.mine()) {
      try {
        await api(op.kind === 'stop' ? '/api/timer/stop' : '/api/entries/quick', { method: 'POST', body: op.body });
        outbox.remove(op.id);
        sent = true;
      } catch (e) {
        if (e.offline) break;
        outbox.remove(op.id); // el servidor lo rechaza: reintentar no lo arreglaría
        if (op.kind !== 'stop') toast(`No se pudo enviar «${op.label}»: ${e.message}`, null, 9000);
      }
    }
  } finally { flushing = false; }
  return sent;
}

// Copia de la última pantalla para poder consultarla sin conexión.
function saveSnapshot() {
  S.snapAt = Date.now();
  store.set('snap', JSON.stringify({ me: S.me, at: S.snapAt, users: S.users, tasks: S.tasks, notes: S.notes, settings: S.settings, today: S.today, active: S.active.filter((a) => a.user_id === S.me) }));
}
function loadSnapshot() {
  try {
    const snap = JSON.parse(store.get('snap') || 'null');
    if (!snap || snap.me !== S.me) return false;
    Object.assign(S, { users: snap.users, tasks: snap.tasks, notes: snap.notes, settings: snap.settings, active: snap.active, snapAt: snap.at });
    S.order = S.tasks.map((t) => t.id);
    S.home = null; // el orden de Inicio se recalcula al abrir la app, no en cada refresco
    S.today = snap.today.filter((e) => e.start >= midnight());
    return true;
  } catch { return false; }
}

/* ---------- datos ---------- */
async function refresh() {
  const from = midnight();
  const [b, today] = await Promise.all([
    api('/api/bootstrap'),
    api(`/api/entries?from=${from}&to=${Date.now() + 36e5}`),
  ]);
  S.skew = b.now - Date.now();
  S.users = b.users;
  S.active = b.active;
  S.notes = b.notes || {};
  S.settings = b.settings;
  if (!S.order) S.order = b.tasks.map((t) => t.id); // el orden por uso solo cambia al abrir la app
  if (!S.home) S.home = b.home || null; // idem para la rejilla de Inicio
  const pos = (t) => { const i = S.order.indexOf(t.id); return i < 0 ? 1e9 + t.id : i; };
  S.tasks = [...b.tasks].sort((x, y) => pos(x) - pos(y));
  S.today = today.entries;
  S.offline = false;
  saveSnapshot();
  prefetch();
}

// Con conexión, deja guardadas las vistas de consulta para poder abrirlas sin ella.
// Como mucho cada 10 minutos, y sin esperar: si algo falla, no pasa nada.
function prefetch() {
  if (Date.now() - (S.prefetchAt || 0) < 6e5) return;
  S.prefetchAt = Date.now();
  const paths = [
    '/api/history?kind=week&n=12', '/api/history?kind=month&n=12', '/api/history?kind=year&n=5',
    ...['week', 'month', 'year', 'all'].map((p) => `/api/ranking?period=${p}`),
  ];
  for (const p of paths) apiCached(p).catch(() => {});
}

// Actualiza y, si hay conexión, envía lo pendiente. Sin conexión no molesta: solo lo indica arriba.
async function sync() {
  try {
    await refresh();
    if (await flush()) await refresh();
  } catch (e) {
    if (!e.offline) throw e;
    S.offline = true;
  }
}

async function reload() {
  try { await sync(); await render(); } catch (e) { fail(e); }
}

/* ---------- componentes ---------- */
function splitBar(totals, extra = '') {
  const [a, b] = S.users;
  const ta = totals[a.id] || 0, tb = totals[b.id] || 0, tot = ta + tb;
  const pa = tot ? (ta / tot) * 100 : 50;
  // `data-zero` saca del flex el tramo vacío: si no, el hueco de 3 px quedaría flotando en un extremo.
  // La marca del 50 % solo tiene sentido con minutos de las dos personas.
  const ambos = ta > 0 && tb > 0;
  return h('div', { class: `split ${tot ? '' : 'empty'} ${extra}`, role: 'img', 'aria-label': tot ? `${a.name} ${Math.round(pa)} %, ${b.name} ${100 - Math.round(pa)} %` : 'Sin datos' },
    h('div', { class: 'seg', 'data-zero': pa < 0.5 ? '1' : '0', style: `width:${pa}%;background:${a.color}` }),
    h('div', { class: 'seg', 'data-zero': 100 - pa < 0.5 ? '1' : '0', style: `width:${100 - pa}%;background:${b.color}` }),
    ambos && h('i', { class: 'mid' }));
}

function whoLine(totals, { hero = false } = {}) {
  const tot = S.users.reduce((s, u) => s + (totals[u.id] || 0), 0);
  const [a, b] = S.users;
  const ta = totals[a.id] || 0, tb = totals[b.id] || 0;
  // El porcentaje solo se enseña cuando hay minutos de las dos personas: con una a cero, «0 %» o un
  // «100 %» de la otra no informan de nada. En el hero, además, un cero se lee «Sin apuntar».
  const conPct = tot > 0 && ta > 0 && tb > 0;
  // Se redondea el porcentaje de la primera persona y la otra recibe el complemento: redondeando cada
  // uno por su cuenta, 75 y 45 min salían 63 % y 38 % (101 %) y parecía que la app no sabía sumar.
  const primero = conPct ? Math.round((ta / tot) * 100) : null;
  const pct = (u) => (u.id === a.id ? primero : 100 - primero);
  const cell = (u) => h('div', null,
    h('div', { class: 'n' }, h('span', { class: 'dot', style: `background:${u.color}` }), u.id === S.me ? `${u.name} (tú)` : u.name),
    h('div', { class: 't' }, hero && !(totals[u.id] || 0)
      ? 'Sin apuntar'
      : `${fmtDur(totals[u.id] || 0)}${conPct ? ` · ${pct(u)} %` : ''}`));
  return h('div', { class: 'who' }, cell(a), cell(b));
}

// «Ana 0 min · Luis 35 min» se lee mal: al que no tiene minutos en esa tarea no se le nombra.
function whoDur(totals) {
  return S.users.filter((u) => (totals[u.id] || 0) > 0).map((u) => `${u.name} ${fmtDur(totals[u.id])}`).join(' · ');
}

function verdict(totals) {
  const mine = totals[S.me] || 0, theirs = totals[other().id] || 0, tot = mine + theirs;
  if (!tot) return 'Todavía no hay nada apuntado hoy';
  if (Math.abs(mine - theirs) / tot <= S.settings.balanced) return 'Estáis equilibrados 👌';
  return `Diferencia de ${fmtDur(Math.abs(mine - theirs))}`;
}

function entryRow(e, { showUser = true } = {}) {
  const t = task(e.task_id), u = user(e.user_id), mine = e.user_id === S.me;
  const children = [
    h('span', { class: 'em' }, t.emoji),
    h('span', { class: 'main' },
      h('b', null, fullName(t)),
      h('span', null, [e.pending ? '⏳ pendiente de enviar' : '', showUser ? u.name : '', e.timed ? `${timeStr(e.start)}–${timeStr(e.end)}` : '', e.note ? `“${e.note}”` : '', e.edits ? 'editado' : ''].filter(Boolean).join(' · ') || '\u00a0')),
    h('span', { class: 'dur' }, fmtDur(e.end - e.start)),
    mine && h('span', { class: 'edit', 'aria-hidden': 'true' }, '✎'),
  ];
  if (e.pending) return h('button', { class: 'row pending', 'aria-label': `Pendiente: ${t.name}`, onclick: () => pendingSheet(e) }, children);
  return mine
    ? h('button', { class: 'row', 'aria-label': `Editar ${t.name}`, onclick: () => editSheet(e) }, children)
    : h('div', { class: 'row' }, children);
}

/* ---------- registrar ---------- */
function minLabel(m) {
  if (m < 60) return [String(m), 'min'];
  const hh = Math.floor(m / 60), r = m % 60;
  return [r ? `${hh} h ${r}` : `${hh} h`, ''];
}

const dayText = (day) => dayLabel(parseLocal(day, '12:00')).toLowerCase();

// `opts`: { note, from, to } (horas 'HH:MM'; si hay horas, `minutes` no se usa).
async function quickLog(t, minutes, day, opts = {}) {
  const body = { task: t.id, day, at: serverNow(), client_id: uid() };
  if (opts.from && opts.to) { body.from = opts.from; body.to = opts.to; } else body.minutes = minutes;
  if (opts.note) body.note = opts.note;
  return send(t, body);
}

// Envía el registro; si no hay conexión lo deja en el móvil para enviarlo después.
async function send(t, body) {
  const label = `${t.emoji} ${fullName(t)}`;
  try {
    const { entry } = await api('/api/entries/quick', { method: 'POST', body });
    const minutes = Math.round((entry.end - entry.start) / 60000);
    buzz();
    await refresh(); await render();
    const when = body.day && body.day !== dateStr(serverNow()) ? ` · ${dayText(body.day)}` : '';
    toast(`✓ ${label}${entry.note ? ` (${entry.note})` : ''} · ${fmtDur(minutes * 60000)}${when}`, {
      label: 'Deshacer',
      fn: () => api(`/api/entries/${entry.id}/undo`, { method: 'POST' }).then(reload).catch(fail),
    });
  } catch (e) {
    if (!e.offline) return fail(e);
    const op = { id: uid(), user: S.me, kind: 'quick', body, label };
    outbox.add(op);
    S.offline = true;
    buzz();
    await render();
    const pe = pendingEntries().find((x) => x.op === op.id);
    toast(`⏳ ${label} · ${fmtDur(pe.end - pe.start)}. Guardado en el móvil: se enviará al volver la conexión.`, {
      label: 'Deshacer',
      fn: () => { outbox.remove(op.id); render(); },
    }, 9000);
  }
}

// Un registro pendiente aún no está en el servidor: se puede enviar ya o descartar.
function pendingSheet(e) {
  const t = task(e.task_id);
  sheet((close) => [
    h('h2', null, `${t.emoji} ${fullName(t)}`),
    h('p', { class: 'hint' }, `${fmtDur(e.end - e.start)} · todavía no se ha enviado al servidor. Se enviará solo cuando haya conexión.`),
    h('div', { class: 'stack', style: 'margin-top:14px' },
      h('button', { class: 'btn', onclick: () => { close(); reload(); } }, 'Intentar enviar ahora'),
      h('button', { class: 'btn ghost danger', onclick: () => { outbox.remove(e.op); close(); render(); } }, 'Descartar este registro')),
  ]);
}

// Hoja de una tarea: día, duración (la habitual viene marcada), comentario y Guardar.
// La duración libre vive en el chip «Otros»: al elegirlo aparece un contador editable (±5 min).
const CUSTOM_KEY = 'parejo.customMin';
const loadCustom = (id) => { try { return JSON.parse(localStorage.getItem(CUSTOM_KEY) || '{}')[id] || null; } catch { return null; } };
const saveCustom = (id, m) => { try { const o = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '{}'); o[id] = m; localStorage.setItem(CUSTOM_KEY, JSON.stringify(o)); } catch { /* sin almacenamiento */ } };

function taskSheet(t) {
  const today = dateStr(serverNow());
  const yesterday = dateStr(serverNow() - 864e5);
  let day = today;
  let minutes = t.default_min || null;
  let otros = false;
  const base = [10, 15, 30, 45, 60, 90, 120];
  // 7 fijas + «Otros» = 4 columnas × 2 filas
  const mins = [...new Set([t.default_min, ...base].filter(Boolean))].sort((a, b) => a - b).slice(0, 7);

  sheet((close) => {
    const err = h('p', { class: 'err' });
    const dateIn = h('input', { type: 'date', value: today, max: today, 'aria-label': 'Día', onchange: () => pick('otro') });
    const dateWrap = h('div', { hidden: true }, dateIn);
    const chips = {};
    const pick = (mode) => {
      day = mode === 'hoy' ? today : mode === 'ayer' ? yesterday : (dateIn.value || today);
      for (const [k, el] of Object.entries(chips)) el.setAttribute('aria-pressed', String(k === mode));
      dateWrap.hidden = mode !== 'otro';
    };
    for (const [k, label] of [['hoy', 'Hoy'], ['ayer', 'Ayer'], ['otro', 'Otro día']]) {
      chips[k] = h('button', { class: 'chip', 'aria-pressed': String(k === 'hoy'), onclick: () => pick(k) }, label);
    }

    const btns = {};
    // El campo del contador es la fuente de verdad visible: siempre enseña los minutos que se van a
    // guardar. Elegir un chip lo rellena; escribir o usar ± deja los chips sin seleccionar, para que no
    // haya dos estados contradictorios.
    const mark = () => {
      for (const [k, el] of Object.entries(btns)) el.setAttribute('aria-pressed', String(!otros && Number(k) === minutes));
      otrosBtn.setAttribute('aria-pressed', String(otros));
    };
    const setMinutes = (m, free = false) => {
      minutes = m; otros = free;
      stepIn.value = m == null ? '' : String(m);
      mark();
    };

    const stepIn = h('input', {
      type: 'number', inputmode: 'numeric', min: '1', max: '720', 'aria-label': 'Duración en minutos',
      oninput: () => {
        const raw = stepIn.value.trim();
        if (!raw) { minutes = null; otros = true; mark(); return; }
        const m = Math.round(Number(raw));
        if (m >= 1) { minutes = Math.min(720, m); otros = true; mark(); }
      },
      onkeydown: (ev) => { if (ev.key === 'Enter') save(); },
    });
    const stepBy = (d) => {
      const from = Number(stepIn.value) || minutes || t.default_min || 15;
      setMinutes(Math.min(720, Math.max(1, from + d)), true);
    };
    const stepBtn = (label, d, aria) => {
      const b = h('button', { type: 'button', class: 'step', 'aria-label': aria }, label);
      let hold = null, rep = null;
      const stop = () => { clearTimeout(hold); clearInterval(rep); hold = rep = null; };
      b.addEventListener('pointerdown', (ev) => {
        ev.preventDefault(); stepBy(d);
        hold = setTimeout(() => { rep = setInterval(() => stepBy(d), 120); }, 400);
      });
      for (const e of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(e, stop);
      b.addEventListener('click', (ev) => ev.preventDefault());
      return b;
    };
    // Contador ± siempre a la vista (la vía manual nunca se esconde), con el campo editable.
    const stepper = h('div', { class: 'stepper' },
      stepBtn('−', -5, 'Restar 5 minutos'), stepIn, h('span', { class: 'unit' }, 'min'), stepBtn('+', 5, 'Sumar 5 minutos'));
    const otrosBtn = h('button', { class: 'otros', 'aria-pressed': 'false', onclick: () => {
      const v = loadCustom(t.id) || minutes || t.default_min || 15;
      setMinutes(v, true);
      stepIn.focus();
    } }, 'Otros');

    const choose = (m) => { setMinutes(m, false); err.textContent = ''; };

    const note = h('input', { type: 'text', maxlength: '200', autocomplete: 'off', placeholder: 'p. ej. cena, lasaña…', 'aria-label': 'Comentario' });
    const suggestions = (S.notes[t.id] || []).map((n) => h('button', { class: 'chip', onclick: () => { note.value = n; } }, n));

    function save() {
      if (!(minutes >= 1)) { err.textContent = 'Elige cuánto has tardado.'; return; }
      if (otros) saveCustom(t.id, minutes);
      close(); quickLog(t, minutes, day, { note: note.value.trim() });
    }

    const minBtns = mins.map((m) => {
      const [big, small] = minLabel(m);
      btns[m] = h('button', { class: m === t.default_min ? 'habit' : '', 'aria-pressed': String(m === minutes), onclick: () => choose(m) },
        big, small && ` ${small}`, m === t.default_min && h('small', null, 'habitual'));
      return btns[m];
    });
    setMinutes(minutes, false);

    return [
      h('h2', null, `${t.emoji} ${fullName(t)}`),
      h('div', { class: 'dayctl', style: 'margin-top:12px' }, chips.hoy, chips.ayer, chips.otro),
      h('div', { style: 'margin-top:10px' }, dateWrap),
      h('h3', null, '¿Cuánto has tardado?'),
      h('div', { class: 'mins' }, minBtns, otrosBtn),
      stepper,
      h('div', { class: 'form', style: 'margin-top:12px' },
        h('label', null, 'Comentario (opcional)', note),
        suggestions.length ? h('div', { class: 'chips' }, suggestions) : null),
      err,
      h('button', { class: 'btn', style: 'width:100%;margin-top:12px', onclick: save }, 'Guardar'),
    ];
  });
}

// Hoja «Más tareas»: las de primer nivel que no caben en Inicio, con buscador. El buscador es global
// (incluye lo de Inicio y las subtareas) para no dejar callejones sin salida. Es una hoja de registro,
// no de gestión: sin chevrons ni «N partes». Tocar una tarea la apunta; un grupo abre «¿Qué parte has
// hecho?», así que un toque equivocado no apunta nada.
function moreTasksSheet() {
  let texto = '';
  sheet(() => {
    const live = S.tasks.filter((t) => !t.archived && !(t.parent_id && parentOf(t)?.archived));
    const enInicio = new Set(homeTasks().map((t) => t.id));
    const resto = topTasks().filter((t) => !enInicio.has(t.id)).sort((x, y) => x.sort - y.sort);
    const q = () => norm(texto.trim());

    const fila = (t, sub) => h('button', { class: 'srow', onclick: () => (isGroup(t) ? groupSheet(t) : taskSheet(t)) },
      h('span', { class: 'em' }, t.emoji),
      h('span', { class: 'main' }, h('b', null, t.name), sub ? h('span', null, sub) : null));

    const rows = () => {
      if (!q()) return resto.map((t) => fila(t));
      // Orden de pantalla: primero las de primer nivel (en su orden manual) y sus subtareas detrás.
      const orden = (t) => (parentOf(t) ? parentOf(t).sort * 1000 + 500 + t.sort : t.sort * 1000);
      return live
        .filter((t) => norm(t.name).includes(q()) && (isGroup(t) ? liveChildren(t).length : true))
        .sort((x, y) => orden(x) - orden(y))
        .map((t) => fila(t, parentOf(t)?.name));
    };

    const list = h('div', { class: 'slist' });
    const vacio = h('div', { class: 'empty', hidden: true },
      h('div', { class: 'ec' }, icon('search')),
      h('h3', null, 'Sin resultados'),
      h('p', null, ''));
    // Con los chevrones fuera de Inicio, esta línea es la única pista de que un grupo despliega.
    const pista = h('div', { class: 'hint' }, 'Las que no ves en Inicio. Los grupos abren sus partes.');
    const paint = () => {
      const nodes = rows();
      list.replaceChildren(...nodes);
      list.hidden = !nodes.length;
      vacio.hidden = !!nodes.length;
      vacio.querySelector('p').textContent = `Ninguna tarea coincide con «${texto.trim()}».`;
      pista.hidden = !!q();
    };
    const clear = h('button', { class: 'clear', 'aria-label': 'Borrar la búsqueda', onclick: () => { input.value = ''; texto = ''; clear.hidden = true; paint(); input.focus(); } }, '✕');
    clear.hidden = true;
    const input = h('input', {
      type: 'search', placeholder: 'Buscar en todas las tareas', 'aria-label': 'Buscar en todas las tareas', autocomplete: 'off',
      oninput: (ev) => { texto = ev.target.value; clear.hidden = !ev.target.value; paint(); },
    });

    paint();
    return [
      h('div', { class: 'sheethead' }, h('h2', null, 'Más tareas')),
      h('div', { class: 'search' }, icon('search', 'mi'), input, clear),
      pista, list, vacio,
    ];
  });
}

function groupSheet(g) {
  sheet(() => [
    h('h2', null, `${g.emoji} ${g.name}`),
    h('p', { class: 'hint' }, '¿Qué parte has hecho?'),
    h('div', { class: 'grid', style: 'margin-top:12px' }, liveChildren(g).map((c) =>
      h('button', { class: 'tile', onclick: () => taskSheet(c) }, h('span', { class: 'em' }, c.emoji), h('span', { class: 'name' }, tileName(c))))),
  ]);
}

function taskSelect(selectedId) {
  const list = leafTasks();
  const cur = S.tasks.find((t) => t.id === selectedId);
  if (cur && !list.includes(cur)) list.push(cur); // tarea oculta o que ahora es un grupo: se conserva la actual
  return h('select', { id: 'f-task' }, list.map((t) =>
    h('option', { value: t.id, selected: t.id === selectedId }, `${t.emoji} ${fullName(t)}`)));
}

// Motivo que se anota si no se escribe ninguno, según lo que se ha cambiado.
const AUTO_REASON = { task: 'Me equivoqué de tarea', time: 'Horas corregidas', minutes: 'Duración incorrecta', day: 'Día incorrecto', note: 'Comentario' };
const changeText = (key, c) => {
  if (key === 'task') return `Tarea: ${task(c.from).name} → ${task(c.to).name}`;
  if (key === 'minutes') return `Duración: ${fmtDur(c.from * 60000)} → ${fmtDur(c.to * 60000)}`;
  if (key === 'note') return `Comentario: ${c.from ? `“${c.from}”` : '(vacío)'} → ${c.to ? `“${c.to}”` : '(vacío)'}`;
  if (key === 'time') return `Horas: ${c.from || 'sin horas'} → ${c.to}`;
  if (key === 'day') return `Día: ${dayText(c.from)} → ${dayText(c.to)}`;
  if (key === 'start') return `Inicio: ${dayLabel(c.from)} ${timeStr(c.from)} → ${dayLabel(c.to)} ${timeStr(c.to)}`; // registros antiguos
  if (key === 'end') return `Fin: ${timeStr(c.from)} → ${timeStr(c.to)}`; // registros antiguos
  return 'Registro eliminado';
};

// Editar un registro. Pensada para caber en el móvil sin scroll: las horas solo se muestran si el
// registro las tiene o se piden, el motivo es opcional (si no se escribe, se deduce de lo cambiado)
// y el historial de cambios se abre en la misma hoja en lugar del formulario.
function editSheet(e) {
  sheet((close) => {
    const err = h('p', { class: 'err' });
    const curMin = Math.round((e.end - e.start) / 60000);
    const curDay = dateStr(e.start);
    const sel = taskSelect(e.task_id);
    const mins = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '720', value: curMin });
    const date = h('input', { type: 'date', value: curDay, max: dateStr(serverNow()) });
    const noteIn = h('input', { type: 'text', maxlength: '200', autocomplete: 'off', value: e.note || '', placeholder: 'Opcional' });
    const reason = h('input', { type: 'text', placeholder: 'Opcional', maxlength: '300', autocomplete: 'off' });

    let confirmDelete = false;
    const del = h('button', { class: 'btn danger', onclick: async () => {
      if (!confirmDelete) { confirmDelete = true; del.textContent = '¿Seguro?'; return; }
      try {
        await api(`/api/entries/${e.id}`, { method: 'DELETE', body: { reason: reason.value.trim() || 'Registro eliminado' } });
        close(); await reload(); toast('Registro eliminado');
      } catch (x) { err.textContent = x.message; }
    } }, '🗑 Eliminar');

    const save = h('button', { class: 'btn', onclick: async () => {
      err.textContent = '';
      const body = {};
      if (Number(sel.value) !== e.task_id) body.task = Number(sel.value);
      if (noteIn.value.trim() !== (e.note || '')) body.note = noteIn.value;
      if (Math.round(Number(mins.value)) !== curMin) body.minutes = Number(mins.value);
      if (date.value && date.value !== curDay) body.day = date.value;
      const changed = Object.keys(body);
      if (!changed.length) { err.textContent = 'No has cambiado nada.'; return; }
      body.reason = reason.value.trim() || changed.map((k) => AUTO_REASON[k]).join(' · ');
      save.disabled = true;
      try { await api(`/api/entries/${e.id}`, { method: 'PATCH', body }); close(); await reload(); toast('✓ Cambio guardado'); }
      catch (x) { err.textContent = x.message; save.disabled = false; }
    } }, 'Guardar cambios');

    const form = h('div', { class: 'form', style: 'margin-top:12px' },
      h('label', null, 'Tarea', sel),
      h('label', null, 'Comentario', noteIn),
      h('div', { class: 'two' }, h('label', null, 'Duración (minutos)', mins), h('label', null, 'Día', date)),
      h('label', null, 'Motivo del cambio', reason),
      err,
      h('div', { class: 'actions' }, save, del));

    // Historial de cambios: se carga aparte y se ve en lugar del formulario.
    const histList = h('div');
    const hist = h('div', { hidden: true, style: 'margin-top:12px' },
      histList,
      h('button', { class: 'btn ghost', style: 'margin-top:14px', onclick: () => { hist.hidden = true; form.hidden = false; } }, '← Volver'));
    const histLink = h('button', { class: 'link', hidden: true, onclick: () => { form.hidden = true; hist.hidden = false; } });
    form.append(histLink);
    api(`/api/entries/${e.id}/edits`).then(({ edits }) => {
      if (!edits.length) return;
      histLink.textContent = `Ver cambios (${edits.length})`;
      histLink.hidden = false;
      histList.append(...edits.map((x) => h('div', { class: 'hist-item' },
        h('div', { class: 'when' }, `${user(x.user_id).name} · ${dayLabel(x.at)} ${timeStr(x.at)}`),
        Object.entries(x.changes).map(([k, c]) => h('div', null, changeText(k, c))),
        h('div', null, h('em', null, `“${x.reason}”`)))));
    }).catch(() => {});

    return [h('h2', null, `${task(e.task_id).emoji} Editar registro`), form, hist];
  });
}

/* ---------- vistas ---------- */
function homeView() {
  const me = user(S.me);
  const totals = todayTotals();

  const nodes = [
    h('div', { class: 'top' }, h('h1', null, `Hola, ${me.name}`), h('span', { class: 'sub' }, new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'short' }).format(Date.now()))),
  ];

  // El reparto del día; el de la semana y el detalle de lo apuntado están en Historial. Sin minutos de
  // nadie (la cola del móvil cuenta: `todayTotals` la incluye) no se pinta barra ni veredicto, solo una línea.
  const hayMinutos = S.users.some((u) => (totals[u.id] || 0) > 0);
  nodes.push(hayMinutos
    ? h('section', { class: 'card balance' },
        h('div', { class: 'eyebrow' }, 'Reparto de hoy'),
        splitBar(totals), whoLine(totals, { hero: true }), h('div', { class: 'verdict' }, verdict(totals)))
    : h('section', { class: 'card balance empty-hero' },
        h('div', { class: 'eyebrow' }, 'Reparto de hoy'),
        h('div', { class: 'eh-main' }, 'Apunta lo que hagas y verás cómo va el reparto.')));

  // Nueve casillas, sin chevrons ni recuentos: Inicio es para apuntar, no para gestionar. Un grupo abre
  // «¿Qué parte has hecho?».
  const todas = homeTasks();
  const tile = (t) => h('button', { class: 'tile', onclick: () => (isGroup(t) ? groupSheet(t) : taskSheet(t)),
    ...(t.short_name ? { 'aria-label': t.name } : {}) },
    h('span', { class: 'plate' }, t.emoji),
    h('span', { class: 'name' }, tileName(t)));

  nodes.push(h('section', { class: 'quick' },
    h('div', { class: 'h3' }, '¿Qué has hecho?'),
    h('div', { class: 'grid' }, todas.map(tile)),
    topTasks().length > todas.length ? h('button', { class: 'allbtn', onclick: () => moreTasksSheet() }, 'Ver más tareas') : null));

  return h('div', { class: 'view' }, nodes);
}

async function historyView() {
  const cuantos = S.histKind === 'day' ? 14 : S.histKind === 'year' ? 5 : 12;
  const { periods } = await apiCached(`/api/history?kind=${S.histKind}&n=${cuantos}`);
  let detail = null;
  const open = periods.find((p) => p.from === S.histOpen);
  if (open) {
    try { detail = (await apiCached(`/api/entries?from=${open.from}&to=${open.to}&limit=20000`)).entries.filter((e) => e.end); } catch (e) {
      if (!e.offline) throw e;
      detail = []; // periodo que no se había abierto antes de perder la conexión
    }
  }

  const seg = h('div', { class: 'seg-ctl', role: 'group', 'aria-label': 'Periodo' },
    [['day', 'Días'], ['week', 'Semanas'], ['month', 'Meses'], ['year', 'Años']].map(([k, label]) =>
      h('button', { 'aria-pressed': String(S.histKind === k), onclick: () => { S.histKind = k; S.histOpen = null; S.histTask = null; render(); } }, label)));

  // Lo que está en la cola del móvil también cuenta en la cabecera: si no, el día diría menos minutos
  // que el reparto de Inicio. Con el periodo abierto, `detail` permite descontar el apunte que está a
  // la vez en cola y servidor.
  const conTotales = periods.map((p, i) => ({ p, i, totals: periodTotals(p, p.from === S.histOpen ? detail : null) }));
  const suma = (t) => S.users.reduce((s, u) => s + (t[u.id] || 0), 0);
  // Las filas «sin datos» del final no dicen nada: se cortan y se resumen en una línea. La que esté
  // abierta se queda aunque esté vacía, que si no desaparece lo que el usuario acaba de desplegar.
  let ultima = -1;
  conTotales.forEach((f, i) => { if (suma(f.totals) || f.p.from === S.histOpen) ultima = i; });
  const visibles = conTotales.slice(0, Math.max(ultima + 1, 1));
  const sinDatos = periods.length - visibles.length;

  const rows = visibles.map(({ p, i, totals }) => {
    const isOpen = p.from === S.histOpen;
    const tot = suma(totals);
    return h('div', null,
      h('button', { class: 'period', 'aria-expanded': String(isOpen), onclick: () => { S.histOpen = isOpen ? null : p.from; S.histTask = null; render(); } },
        h('div', { class: 'head' }, h('b', null, periodLabel(S.histKind, p, i)), h('span', null, tot ? fmtDur(tot) : 'sin datos')),
        // Sin datos = sin barra y un único texto neutro («sin datos» en la cabecera): nunca una pista vacía.
        tot ? splitBar(totals) : null,
        tot ? whoLine(totals) : null),
      isOpen && tot > 0 && h('div', { class: 'period-detail' }, S.histKind === 'day' ? dayEntries(p, detail) : taskSummary([...detail, ...pendingIn(p, detail)])));
  });

  return h('div', { class: 'view' },
    h('div', { class: 'top' }, h('h1', null, 'Historial')),
    seg,
    h('section', { class: 'card' }, rows,
      sinDatos > 0 && h('p', { class: 'empty-note' },
        `Sin datos anteriores a ${periodLabel(S.histKind, visibles[visibles.length - 1].p, visibles[visibles.length - 1].i)}.`)));
}

function entryGroups(entries) {
  const out = [];
  let last = null;
  for (const e of entries) {
    const key = dateStr(e.start);
    if (key !== last) { out.push(h('div', { class: 'day' }, dayLabel(e.start))); last = key; }
    out.push(entryRow(e));
  }
  return out;
}

// Resumen de un periodo por tarea (subtareas bajo su grupo); al tocar una se ven sus registros por día.
// Lo apuntado en un día, en orden, con lo que aún no ha salido del móvil incluido: si no, un apunte
// hecho sin conexión no aparecería en ningún sitio desde que Inicio dejó de listarlos.
function dayEntries(period, entries) {
  // Por hora; lo apuntado de otro día cae a mediodía, así que ahí desempata el orden en que se apuntó.
  const todos = [...entries, ...pendingIn(period, entries)].sort((a, b) => a.start - b.start || a.id - b.id);
  if (!todos.length) return h('p', { class: 'empty-note' }, 'Nada apuntado este día.');
  // Un bloque por persona, en el orden de S.users y sin bloque para quien no apuntó nada ese día.
  // El subtotal del bloque es la suma de sus apuntes (cola incluida), así que cuadra con la cabecera
  // del día (periodTotals) y con el reparto de Inicio.
  return h('div', { class: 'day-people' }, S.users
    .map((u) => ({ u, suyos: todos.filter((e) => e.user_id === u.id) }))
    .filter(({ suyos }) => suyos.length)
    .map(({ u, suyos }) => {
      const suyo = suyos.reduce((s, e) => s + (e.end - e.start), 0);
      return h('div', { class: 'pblock' },
        h('div', { class: 'phead' },
          h('span', { class: 'pname' },
            h('span', { class: 'rail', style: `background:${u.color}` }),
            u.id === S.me ? `${u.name} (tú)` : u.name),
          h('small', null, fmtDur(suyo))),
        // Dentro del bloque el nombre sobra: ya lo dice la cabecera.
        suyos.map((e) => entryRow(e, { showUser: false })));
    }));
}

function taskSummary(entries) {
  if (!entries.length) return h('p', { class: 'empty-note' }, 'Nada apuntado en este periodo.');
  const groups = new Map();
  for (const e of entries) {
    const key = task(e.task_id).parent_id || e.task_id;
    if (!groups.has(key)) groups.set(key, { key, totals: {}, sum: 0, entries: [] });
    const g = groups.get(key);
    const d = e.end - e.start;
    g.totals[e.user_id] = (g.totals[e.user_id] || 0) + d;
    g.sum += d;
    g.entries.push(e);
  }
  return [...groups.values()].sort((x, y) => y.sum - x.sum).map((g) => {
    const t = task(g.key);
    const isOpen = S.histTask === `${S.histOpen}:${g.key}`;
    const who = whoDur(g.totals);
    return h('div', { class: 'task-line' },
      h('button', { class: 'period', 'aria-expanded': String(isOpen), onclick: () => { S.histTask = isOpen ? null : `${S.histOpen}:${g.key}`; render(); } },
        h('div', { class: 'head' }, h('b', null, `${t.emoji} ${t.name}`), h('span', null, who)),
        splitBar(g.totals)),
      isOpen && h('div', null, entryGroups(g.entries.sort((x, y) => y.start - x.start))));
  });
}

async function rankingView() {
  const r = await apiCached(`/api/ranking?period=${S.rankPeriod}`);
  const [a, b] = S.users;
  const ta = r.totals[a.id] || 0, tb = r.totals[b.id] || 0, tot = ta + tb;

  const seg = h('div', { class: 'seg-ctl', role: 'group', 'aria-label': 'Periodo' },
    [['week', 'Semana'], ['month', 'Mes'], ['year', 'Año'], ['all', 'Total']].map(([k, label]) =>
      h('button', { 'aria-pressed': String(S.rankPeriod === k), onclick: () => { S.rankPeriod = k; S.rankOpen.clear(); render(); } }, label)));

  const podium = h('section', { class: 'card' },
    tot
      ? [splitBar(r.totals), whoLine(r.totals), h('div', { class: 'verdict' }, verdict(r.totals))]
      : h('p', { class: 'empty-note' }, 'Todavía no hay nada apuntado en este periodo.'));

  const w = r.weeks;
  const weeks = w.counted
    ? h('section', { class: 'ministats' },
        h('div', { class: 'mini' }, h('div', { class: 'mv' }, String(w.balanced)), h('div', { class: 'ml' }, 'Semanas equilibradas')),
        h('div', { class: 'mini' }, h('div', { class: 'mv' }, String(w.counted - w.balanced)), h('div', { class: 'ml' }, 'Semanas con diferencia')))
    : null;

  // Se suma por grupo (p. ej. «Colada»), con el detalle de sus subtareas debajo.
  const sumOf = (totals) => Object.values(totals).reduce((s2, v) => s2 + v, 0);
  const groups = new Map();
  for (const x of r.byTask) {
    const t = task(x.task_id);
    const key = t.parent_id || x.task_id;
    if (!groups.has(key)) groups.set(key, { key, totals: {}, parts: [] });
    const g = groups.get(key);
    for (const u of S.users) g.totals[u.id] = (g.totals[u.id] || 0) + (x.totals[u.id] || 0);
    g.parts.push({ ...x, sum: sumOf(x.totals) });
  }
  const byTask = [...groups.values()].map((g) => ({ ...g, sum: sumOf(g.totals) })).sort((x, y) => y.sum - x.sum);
  const tasks = byTask.length
    ? h('section', { class: 'card' },
        h('h2', null, 'Por tarea'),
        byTask.map((g) => {
          const t = task(g.key);
          // Las subtareas van plegadas: se abren al tocar la fila y pueden estar varias abiertas a la vez.
          // «Otros» (apuntes directos al grupo) solo se pinta si tiene minutos.
          const partes = g.parts.sort((x, y) => y.sum - x.sum).filter((p) => p.sum > 0);
          const plegable = partes.length > 1 || (partes.length === 1 && partes[0].task_id !== g.key);
          const abierto = plegable && S.rankOpen.has(String(g.key));
          const cabeza = h('div', { class: 'head' },
            h('b', null, `${t.emoji} ${t.name}`),
            h('span', null, whoDur(g.totals), plegable && h('i', { class: 'chev', 'aria-hidden': 'true' }, abierto ? '▾' : '▸')));
          const cuerpo = abierto && partes.map((p) =>
            h('div', { class: 'sub-line' },
              h('span', null, p.task_id === g.key ? 'Otros' : task(p.task_id).name),
              h('span', null, whoDur(p.totals))));
          if (!plegable) return h('div', { class: 'task-line' }, cabeza, splitBar(g.totals));
          return h('button', {
            class: 'task-line foldable', 'aria-expanded': String(abierto),
            onclick: () => {
              const k = String(g.key);
              if (S.rankOpen.has(k)) S.rankOpen.delete(k); else S.rankOpen.add(k);
              render();
            },
          }, cabeza, splitBar(g.totals), cuerpo && h('div', { class: 'sub-lines' }, cuerpo));
        }))
    : null;

  return h('div', { class: 'view' }, h('div', { class: 'top' }, h('h1', null, 'Reparto')), seg, podium, weeks, tasks);
}

/* ---------- ajustes ---------- */
// `from` precarga los campos al crear (lo usa «Duplicar»): no es la tarea que se edita.
function taskEditSheet(t, presetParent = null, from = null) {
  sheet((close) => {
    const base = t || from || {};
    const err = h('p', { class: 'err' });
    const emoji = h('input', { type: 'text', value: base.emoji || '🏠', maxlength: '8', 'aria-label': 'Icono' });
    const name = h('input', { type: 'text', value: base.name || '', maxlength: '40', placeholder: 'Nombre de la tarea' });
    const min = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '240', value: base.default_min || 20 });
    const short = h('input', { type: 'text', value: base.short_name || '', maxlength: '20', placeholder: 'p. ej. Cristales' });
    const hasKids = !!t && isGroup(t);
    const parentOfNew = t ? t.parent_id : (presetParent ?? from?.parent_id ?? null);
    const parentSel = h('select', { 'aria-label': 'Dentro de', disabled: hasKids },
      h('option', { value: '' }, 'Ninguno (tarea suelta)'),
      S.tasks.filter((p) => !p.parent_id && p.id !== t?.id).map((p) =>
        h('option', { value: p.id, selected: parentOfNew === p.id }, `${p.emoji} ${p.name}`)));
    const save = async (extra = {}) => {
      try {
        const body = { emoji: emoji.value, name: name.value, default_min: Number(min.value), short_name: short.value, ...extra };
        if (!hasKids) body.parent = parentSel.value ? Number(parentSel.value) : null;
        if (t) await api(`/api/tasks/${t.id}`, { method: 'PATCH', body }); else await api('/api/tasks', { method: 'POST', body });
        close(); await reload();
      } catch (x) { err.textContent = x.message; }
    };
    return [
      h('h2', null, t ? 'Editar tarea' : presetParent ? 'Nueva subtarea' : 'Nueva tarea'),
      h('div', { class: 'form', style: 'margin-top:12px' },
        h('div', { class: 'two', style: 'grid-template-columns:90px 1fr' }, h('label', null, 'Icono', emoji), h('label', null, 'Nombre', name)),
        hasKids ? null : h('label', null, 'Duración habitual (minutos)', min),
        h('label', null, 'Nombre corto (opcional)', short),
        h('p', { class: 'hint' }, 'Es el que se ve en las casillas de Inicio si el nombre es largo. En el resto de sitios se ve el nombre completo.'),
        h('label', null, 'Dentro de (opcional)', parentSel),
        h('p', { class: 'hint' }, hasKids
          ? `Es un grupo con ${childrenOf(t.id).length} subtareas. Se apunta en cada subtarea.`
          : 'Elige un grupo para hacerla subtarea (p. ej. «Tender» dentro de «Colada»). Si el grupo elegido ya tenía registros propios, se conservan, pero a partir de ahora se apunta en sus subtareas.'),
        err,
        h('button', { class: 'btn', onclick: () => save() }, 'Guardar'),
        t && !hasKids && h('button', { class: 'btn ghost', onclick: () => { close(); taskEditSheet(null, t.parent_id, t); } }, 'Duplicar'),
        t && !hasKids && !t.archived && h('button', { class: 'btn ghost', onclick: () => { close(); taskMergeSheet(t); } }, 'Fusionar con…'),
        t && h('button', { class: 'btn danger', onclick: () => save({ archived: !t.archived }) },
          t.archived ? 'Volver a mostrar' : hasKids ? `Ocultar el grupo y sus ${liveChildren(t).length} subtareas` : 'Ocultar tarea')),
    ];
  });
}

// Fusiona `t` con otra tarea: sus registros pasan a la elegida y `t` se oculta. Nada se borra.
function taskMergeSheet(t) {
  sheet((close) => {
    const err = h('p', { class: 'err' });
    const targets = S.tasks.filter((x) => !x.archived && !isGroup(x) && x.id !== t.id);
    const cancel = h('button', { class: 'btn ghost', onclick: () => close() }, 'Cancelar');
    if (!targets.length) {
      return [h('h2', null, 'Fusionar tarea'), h('p', { class: 'hint' }, 'No hay otra tarea con la que fusionarla.'), cancel];
    }
    const sel = h('select', { 'aria-label': 'Fusionar con' },
      targets.map((x) => h('option', { value: x.id }, `${x.emoji} ${x.name}`)));
    const info = h('p', { class: 'hint' });
    const go = h('button', { class: 'btn' }, 'Fusionar');
    let moved = null;
    let confirm = false;
    const nReg = (n) => `${n} ${n === 1 ? 'registro' : 'registros'}`;
    const target = () => targets.find((x) => x.id === Number(sel.value));
    const refresh = async () => {
      confirm = false; moved = null; err.textContent = '';
      go.textContent = 'Fusionar'; go.disabled = true;
      info.textContent = 'Contando registros…';
      const want = sel.value;
      try {
        const r = await api(`/api/tasks/${t.id}/merge`, { method: 'POST', body: { into: Number(want), dryRun: true } });
        if (sel.value !== want) return; // se ha elegido otra mientras tanto
        moved = r.moved;
        info.textContent = `«${t.name}» dejará de aparecer en la lista y sus ${nReg(moved)} pasarán a «${target().name}». No se borra nada.`;
        go.disabled = false;
      } catch (x) { if (sel.value === want) { info.textContent = ''; err.textContent = x.message; } }
    };
    sel.onchange = refresh;
    go.onclick = async () => {
      if (moved === null) return;
      if (!confirm) { confirm = true; go.textContent = `¿Seguro? Se mueven ${nReg(moved)}`; return; }
      try {
        const r = await api(`/api/tasks/${t.id}/merge`, { method: 'POST', body: { into: Number(sel.value) } });
        close(); S.order = null; await reload();
        toast(`«${r.from.name}» fusionada con «${r.into.name}»: ${nReg(r.moved)} ${r.moved === 1 ? 'movido' : 'movidos'}`);
      } catch (x) { err.textContent = x.message; }
    };
    refresh();
    return [
      h('h2', null, 'Fusionar tarea'),
      h('div', { class: 'form', style: 'margin-top:12px' },
        h('label', null, 'Fusionar con', sel), info, err, go, cancel),
    ];
  });
}

/* ---------- ajustes ---------- */
// Portada de Ajustes: tres secciones cortas en vez de una lista larga con todo mezclado.
// Volver a pulsar «Ajustes» en la barra de abajo devuelve siempre a esta portada.
async function moreView() {
  if (S.morePage === 'tasks') return tasksSettingsView();
  if (S.morePage === 'people') return peopleView();
  if (S.morePage === 'avisos') return pushSettingsView();

  let ver = store.get('ver') || '';
  try { ver = (await api('/api/version')).version; store.set('ver', ver); } catch { /* sin conexión: la última conocida */ }
  const live = S.tasks.filter((t) => !t.archived);
  const roots = live.filter((t) => !t.parent_id);
  return h('div', { class: 'view' },
    h('div', { class: 'top' }, h('h1', null, 'Ajustes')),
    h('section', { class: 'card' }, h('div', { class: 'form' },
      menuRow('🗂️', 'Tareas', `${roots.length} tareas · crear, editar y ocultar`, 'tasks'),
      menuRow('👤', 'Personas', S.users.map((u) => u.name).join(' y '), 'people'),
      menuRow('🔔', 'Avisos', await pushState(), 'avisos'))),
    ver && h('p', { class: 'hint ver' }, `Versión ${ver}${S.update ? ' · hay una nueva, recarga para usarla' : ''}`));
}

const menuRow = (icon, title, sub, page) => h('button', { class: 'row menu', onclick: () => { S.morePage = page; scrollTo(0, 0); render(); } },
  h('span', { class: 'em' }, icon),
  h('span', { class: 'main' }, h('b', null, title), h('span', null, sub)),
  h('span', { class: 'chev' }, '›'));

const backBar = (title, right) => h('div', { class: 'top sub' },
  h('button', { class: 'back', 'aria-label': 'Volver a Ajustes', onclick: () => { S.morePage = null; scrollTo(0, 0); render(); } }, '‹'),
  h('h1', null, title),
  right || null);

// Ajustes → Tareas: una fila por grupo, plegada; al abrirla aparecen sus subtareas y «+ Añadir subtarea».
// Con el modo ordenar activo, cada fila muestra ▲▼ para colocarla entre sus hermanas.
// El buscador filtra por nombre (sin distinguir mayúsculas ni acentos) y despliega los grupos que casan.
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function tasksSettingsView() {
  const live = S.tasks.filter((t) => !t.archived);
  const roots = live.filter((t) => !t.parent_id).sort((a, b) => a.sort - b.sort);
  const archived = S.tasks.filter((t) => t.archived);
  const kidsOf = (id) => live.filter((t) => t.parent_id === id).sort((a, b) => a.sort - b.sort);
  const query = () => S.taskQuery.trim();
  const searching = () => !S.sortMode && !!query();

  const nSub = (n) => `${n} ${n === 1 ? 'subtarea' : 'subtareas'}`;
  const grab = (t) => h('button', { class: 'grab', 'aria-label': `Mover ${t.name}` });

  const taskRow = (t, sortable = false) => h('div', { class: `row${t.parent_id ? ' child' : ''}`, 'data-id': t.id },
    h('button', { class: 'grow', onclick: () => taskEditSheet(t) },
      h('span', { class: 'em' }, t.emoji),
      h('span', { class: 'main' }, h('b', null, t.name),
        h('span', null, isGroup(t) ? nSub(kidsOf(t.id).length) : `Habitual: ${t.default_min} min`)),
      S.sortMode ? null : h('span', { class: 'edit' }, '✎')),
    sortable && grab(t));

  // Las subtareas van en su propio contenedor: así el arrastre funciona dentro del grupo
  // y no se mezcla con la lista de tareas sueltas y grupos.
  const groupBlock = (g, open, kids, total = kids.length) => [
    h('div', { class: `row group${open ? ' open' : ''}`, 'data-id': g.id, 'aria-expanded': open ? 'true' : 'false' },
      h('button', { class: 'grow', onclick: () => { if (open) S.openGroups.delete(g.id); else S.openGroups.add(g.id); render(); } },
        h('span', { class: 'em' }, g.emoji),
        h('span', { class: 'main' }, h('b', null, g.name),
          h('span', null, kids.length === total ? nSub(total) : `${kids.length} de ${total}`)),
        h('span', { class: 'chev' }, open ? '▾' : '▸')),
      S.sortMode ? grab(g) : h('button', { class: 'edit', 'aria-label': `Editar ${g.name}`, onclick: () => taskEditSheet(g) }, '✎')),
    open && h('div', { class: 'kids', 'data-sibs': '', 'data-parent': g.id }, kids.map((c) => taskRow(c, S.sortMode))),
    open && !searching() && h('button', { class: 'link left subadd', onclick: () => taskEditSheet(null, g.id) }, '+ Añadir subtarea'),
  ];

  const rows = () => {
    const q = norm(query());
    const hit = (t) => !q || norm(t.name).includes(q);
    const out = [];
    for (const t of roots) {
      if (!isGroup(t)) { if (hit(t)) out.push(taskRow(t, S.sortMode)); continue; }
      const kids = kidsOf(t.id);
      const matching = q ? kids.filter(hit) : kids;
      if (q && !hit(t) && !matching.length) continue;
      out.push(groupBlock(t, q ? true : S.openGroups.has(t.id), matching, kids.length));
    }
    if (q && !out.length) out.push(h('p', { class: 'hint' }, `Ninguna tarea coincide con «${query()}».`));
    return out;
  };

  const list = h('div', { class: 'tasklist', 'data-sibs': '', 'data-parent': '' }, rows());

  const clear = h('button', { class: 'clear', 'aria-label': 'Borrar la búsqueda', onclick: () => { S.taskQuery = ''; render(); } }, '✕');
  clear.hidden = !S.taskQuery;
  const search = h('div', { class: 'search' },
    h('input', { type: 'search', value: S.taskQuery, placeholder: 'Buscar tarea', 'aria-label': 'Buscar tarea', autocomplete: 'off',
      // Se repinta solo la lista: así el campo no pierde el foco al escribir.
      oninput: (ev) => {
        S.taskQuery = ev.target.value;
        list.replaceChildren(...rows().flat(Infinity).filter(Boolean));
        clear.hidden = !ev.target.value;
        extra.hidden = !!ev.target.value.trim();
      } }),
    clear);

  // Ocultas no tiene sentido mientras se busca.
  const extra = h('div', null,
    archived.length === 0 ? null : h('button', { class: `row group${S.openArchived ? ' open' : ''}`, 'aria-expanded': S.openArchived ? 'true' : 'false',
      onclick: () => { S.openArchived = !S.openArchived; render(); } },
      h('span', { class: 'em' }, '🗄️'),
      h('span', { class: 'main' }, h('b', null, 'Ocultas'), h('span', null, `${archived.length} ${archived.length === 1 ? 'tarea' : 'tareas'}`)),
      h('span', { class: 'chev' }, S.openArchived ? '▾' : '▸')),
    S.openArchived && archived.map((t) => taskRow(t)));
  extra.hidden = searching();

  const tools = h('div', { class: 'tools' },
    h('button', { class: 'icon', 'aria-pressed': S.sortMode ? 'true' : 'false',
      'aria-label': S.sortMode ? 'Terminar de ordenar' : 'Ordenar las tareas',
      onclick: () => { S.sortMode = !S.sortMode; S.taskQuery = ''; render(); } },
      S.sortMode ? '✓' : '↕'),
    h('button', { class: 'newlink', onclick: () => taskEditSheet(null) }, '+ Nueva'));

  const view = h('div', { class: 'view' },
    backBar('Tareas', tools),
    h('section', { class: 'card' },
      S.sortMode ? null : search,
      list,
      extra),
    h('p', { class: 'hint' }, S.sortMode
      ? 'Arrastra desde las tres rayas para colocar cada tarea donde quieras. Los grupos se ordenan aparte de sus subtareas.'
      : 'Los grupos no se apuntan: se apunta en cada subtarea.'));

  if (S.sortMode) {
    const drop = async (parent, ids) => {
      try { await api('/api/tasks/reorder', { method: 'POST', body: { parent, ids } }); S.order = null; } catch (e) { fail(e); }
      await reload();
    };
    for (const box of view.querySelectorAll('[data-sibs]')) {
      sortable(box, box.dataset.parent === '' ? null : Number(box.dataset.parent), drop);
    }
  }
  return view;
}

// Arrastrar para reordenar. HTML5 no tiene drag&drop en pantalla táctil, así que va a mano con
// pointer events: el asa levanta la fila, esta sigue al dedo y las demás se apartan al cruzarse.
function sortable(box, parent, onDrop) {
  const rowsIn = () => [...box.querySelectorAll(':scope > .row')];
  box.addEventListener('pointerdown', (ev) => {
    const handle = ev.target.closest && ev.target.closest('.grab');
    if (!handle) return;
    const row = handle.closest('.row');
    // Cada contenedor sólo atiende sus propias filas: si no, el de fuera también las cogería.
    if (!row || row.parentElement !== box) return;
    let startY = ev.clientY, moved = false;
    ev.preventDefault();
    row.classList.add('dragging');
    try { handle.setPointerCapture(ev.pointerId); } catch { /* sin captura seguimos igual */ }

    const move = (e) => {
      const dy = e.clientY - startY;
      if (Math.abs(dy) > 4) moved = true;
      row.style.transform = `translateY(${dy}px)`;
      // ¿delante de qué fila ha quedado el centro de la que arrastramos?
      const rows = rowsIn();
      const mid = row.getBoundingClientRect().top + row.offsetHeight / 2;
      const before = rows.find((r) => r !== row && r.getBoundingClientRect().top + r.offsetHeight / 2 > mid);
      if (rows.indexOf(before) === rows.indexOf(row) + 1) return; // ya está en ese hueco
      // Se mueve de verdad en el DOM y se corrige el origen: si no, la fila daría un salto.
      const antes = row.getBoundingClientRect().top;
      box.insertBefore(row, before || null);
      startY -= antes - row.getBoundingClientRect().top;
      row.style.transform = `translateY(${e.clientY - startY}px)`;
    };
    const end = async () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      row.classList.remove('dragging');
      row.style.transform = '';
      if (moved) await onDrop(parent, rowsIn().map((r) => Number(r.dataset.id)));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  });
}

function peopleView() {
  const me = user(S.me);
  // La etiqueta dice de quién es cada campo («Nombre de la persona» para los dos no aclaraba nada) y al
  // guardar se confirma con un aviso: antes solo cambiaba el texto del pie.
  const names = S.users.map((u) => h('label', null, u.id === S.me ? 'Tu nombre' : 'Nombre de la otra persona',
    h('input', {
      type: 'text', value: u.name, maxlength: '30',
      onchange: async (ev) => {
        const nombre = ev.target.value.trim();
        if (!nombre || nombre === u.name) { ev.target.value = u.name; return; }
        try {
          await api(`/api/users/${u.id}`, { method: 'PATCH', body: { name: nombre } });
          await reload();
          toast(u.id === S.me ? `Ahora te llamas ${nombre}` : `La otra persona es ${nombre}`);
        } catch (e) { ev.target.value = u.name; fail(e); }
      },
    })));
  return h('div', { class: 'view' },
    backBar('Personas'),
    h('section', { class: 'card' }, h('div', { class: 'form' }, names,
      h('p', { class: 'hint' }, `Estás usando la app como ${me.name}.`),
      h('button', { class: 'btn ghost', onclick: async () => { await pushOff().catch(() => {}); store.del('me'); S.me = null; S.order = null; start(); } }, 'No soy yo: cambiar de persona'))));
}

async function pushSettingsView() {
  return h('div', { class: 'view' }, backBar('Avisos'),
    h('section', { class: 'card' }, h('div', { class: 'form' }, ...await pushBody())));
}

/* ---------- avisos push ---------- */
// Cada móvil se suscribe a nombre de quien lo usa; el servidor avisa cuando la otra persona apunta algo.
// Requisitos: HTTPS y, en iPhone, la app añadida a la pantalla de inicio (iOS 16.4 o posterior).
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pushSub = async () => (pushSupported() ? (await navigator.serviceWorker.ready).pushManager.getSubscription() : null);
const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function pushOn() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Sin permiso no se pueden mostrar avisos. Puedes darlo en los ajustes del móvil.');
  const { key } = await api('/api/push/key');
  const pm = (await navigator.serviceWorker.ready).pushManager;
  let sub = await pm.getSubscription();
  // Si el servidor cambió de claves, la suscripción vieja ya no sirve.
  if (sub && sub.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) {
    await sub.unsubscribe(); sub = null;
  }
  sub ||= await pm.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
}
async function pushOff() {
  const sub = await pushSub();
  if (!sub) return;
  await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}
// Al abrir la app se le recuerda al servidor la suscripción (por si cambió la persona o se perdió).
async function pushResync() {
  try { const sub = await pushSub(); if (sub) await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }); } catch { /* sin conexión: otra vez será */ }
}

// Estado de los avisos en este móvil, en una palabra (para la portada del menú).
async function pushState() {
  if (!pushSupported()) return 'No disponible';
  if (Notification.permission === 'denied') return 'Bloqueados';
  try { return (await pushSub()) ? 'Activados' : 'Desactivados'; } catch { return 'Desactivados'; }
}

async function pushBody() {
  const card = (...kids) => kids;
  const o = other();
  if (!pushSupported()) {
    return card(h('p', { class: 'hint' }, !window.isSecureContext
      ? 'Los avisos necesitan abrir la app por HTTPS.'
      : isIos() && !navigator.standalone
        ? 'Para recibir avisos en iPhone, añade Parejo a la pantalla de inicio (Compartir → «Añadir a pantalla de inicio») y ábrela desde ahí.'
        : 'Este navegador no admite avisos.'));
  }
  let sub = null;
  try { sub = await pushSub(); } catch { /* sin service worker todavía */ }
  const toggle = (fn) => async (ev) => {
    ev.target.disabled = true;
    try { await fn(); } catch (e) { fail(e); } finally { render(); }
  };
  if (Notification.permission === 'denied') {
    return card(h('p', { class: 'hint' }, 'Has bloqueado los avisos de Parejo. Para activarlos, permítelos en los ajustes del móvil.'));
  }
  return sub
    ? card(h('p', { class: 'hint' }, `✓ Activados en este móvil: te avisa cuando ${o.name} apunta una tarea.`),
      h('button', { class: 'btn ghost', onclick: toggle(pushOff) }, 'Desactivar avisos'))
    : card(h('p', { class: 'hint' }, `Recibe un aviso en este móvil cuando ${o.name} apunte una tarea.`),
      h('button', { class: 'btn', onclick: toggle(pushOn) }, '🔔 Activar avisos'));
}

/* ---------- estructura ---------- */
const TABS = [['home', '🏠', 'Inicio'], ['history', '📅', 'Historial'], ['ranking', '⚖️', 'Reparto'], ['more', '⚙️', 'Ajustes']];

function nav() {
  return h('nav', { 'aria-label': 'Secciones' }, h('div', { class: 'inner' }, TABS.map(([k, ic, label]) =>
    h('button', { 'aria-current': S.tab === k ? 'page' : null, onclick: () => { if (S.tab !== k || S.morePage) { S.tab = k; S.morePage = null; scrollTo(0, 0); render(); } } },
      h('span', { class: 'halo' }, h('span', { class: 'ic' }, ic)), label))));
}

function updateBar() {
  if (!S.update) return null;
  return h('button', { class: 'statusbar update', onclick: () => location.reload() }, h('b', null, '✨ Hay una versión nueva'),
    h('small', null, 'Toca para actualizar. Lo que tengas pendiente de enviar no se pierde.'));
}

function statusBar() {
  const n = outbox.mine().length;
  if (!S.offline && !n) return null;
  const parts = [];
  if (S.offline) parts.push(`📴 Sin conexión${S.snapAt ? ` · datos de las ${timeStr(S.snapAt)}${dateStr(S.snapAt) === dateStr(Date.now()) ? '' : ` del ${dayText(dateStr(S.snapAt))}`}` : ''}`);
  if (n) parts.push(`⏳ ${n} ${n === 1 ? 'pendiente' : 'pendientes'} de enviar`);
  return h('button', { class: 'statusbar', onclick: () => reload() }, h('b', null, parts.join(' · ')),
    h('small', null, S.offline ? 'Lo que apuntes se enviará al volver. Toca para reintentar.' : 'Toca para enviar ahora.'));
}

async function render() {
  if (!S.me) return;
  const token = ++S.renderToken;
  let view, timer;
  if (S.shownTab && S.shownTab !== S.tab) {
    // Feedback inmediato: barra con la pestaña nueva; «Cargando…» solo si tarda más de ~200 ms.
    const oldNav = $app.querySelector('nav');
    if (oldNav) oldNav.replaceWith(nav());
    timer = setTimeout(() => {
      if (token !== S.renderToken) return;
      const cur = $app.querySelector('.view');
      const loading = h('div', { class: 'view' }, h('p', { class: 'hint', role: 'status' }, 'Cargando…'));
      if (cur) cur.replaceWith(loading); else $app.querySelector('nav')?.before(loading);
    }, 200);
  }
  try {
    view = await ({ home: homeView, history: historyView, ranking: rankingView, more: moreView }[S.tab])();
  } catch (e) {
    if (e.offline) S.offline = true;
    view = h('div', { class: 'view' }, h('div', { class: 'card' }, h('p', { class: 'err' }, e.offline ? 'Esta sección aún no se había abierto con conexión en este móvil. Ábrela una vez con conexión y después también se verá sin ella.' : e.message)));
  }
  clearTimeout(timer);
  if (token !== S.renderToken) return;
  S.shownTab = S.tab;
  $app.replaceChildren(...[toastNode(), updateBar(), statusBar(), view, nav()].filter(Boolean));
}

async function welcome() {
  let users;
  try { ({ users } = await api('/api/users')); } catch (e) {
    $app.replaceChildren(h('div', { class: 'welcome' }, h('h1', null, 'Sin conexión'),
      h('p', { class: 'hint' }, 'La primera vez hace falta conexión con el servidor para elegir quién eres.'),
      h('button', { class: 'who-btn', style: 'background:var(--accent)', onclick: () => start() }, 'Reintentar')));
    return;
  }
  $app.replaceChildren(h('div', { class: 'welcome' },
    h('h1', null, '¿Quién eres?'),
    h('p', { class: 'hint' }, 'Solo hace falta elegirlo una vez en este móvil.'),
    users.map((u) => h('button', { class: 'who-btn', style: `background:${u.color}`, onclick: () => { S.me = u.id; store.set('me', u.id); start(); } }, u.name))));
}

async function start() {
  if (!S.me) return welcome();
  // Se enseña enseguida la última copia guardada; si hay conexión, se actualiza en cuanto responda el servidor.
  if (loadSnapshot()) await render();
  try { await sync(); } catch (e) {
    if (/quién eres/i.test(e.message)) { S.me = null; store.del('me'); return welcome(); }
    $app.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'card' }, h('p', { class: 'err' }, e.message))));
    return;
  }
  if (S.offline && !S.tasks.length) {
    $app.replaceChildren(h('div', { class: 'welcome' }, h('h1', null, 'Sin conexión'),
      h('p', { class: 'hint' }, 'Aún no hay datos guardados en este móvil. Ábrela una vez con conexión.'),
      h('button', { class: 'who-btn', style: 'background:var(--accent)', onclick: () => start() }, 'Reintentar')));
    return;
  }
  await render();
  pushResync();
}

// Relojes en vivo y refresco periódico (también al volver a la app).
const quietRefresh = () => {
  if (!S.me || $layer.firstChild || /^(INPUT|SELECT)$/.test(document.activeElement?.tagName)) return;
  reload();
};
setInterval(quietRefresh, 45_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) quietRefresh(); });
window.addEventListener('online', () => { if (S.me) reload(); });

if ('serviceWorker' in navigator) {
  // Si ya había un service worker y toma el control otro nuevo, es que hay versión nueva:
  // no se recarga sola (podrías estar rellenando algo), se avisa para que lo decida la persona.
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !S.update) { S.update = true; render(); } });
  const reg = navigator.serviceWorker.register('/sw.js').catch(() => null);

  // El navegador solo busca un service worker nuevo al abrir la app desde cero. Al volver a primer
  // plano (o recuperar la red) se le pide que mire ya. Si el servidor no está al alcance (fuera de
  // casa, sin VPN) la comprobación falla en segundo plano sin molestar y se repite la próxima vez.
  let checking = false, lastCheck = 0;
  const checkUpdate = async () => {
    if (checking || S.update || Date.now() - lastCheck < 20_000) return;
    checking = true; lastCheck = Date.now();
    const giveUp = new Promise((resolve) => setTimeout(resolve, 15_000)); // red que no responde ni falla
    try { await Promise.race([(await reg)?.update(), giveUp]); } catch { /* sin conexión con el servidor */ } finally { checking = false; }
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
  window.addEventListener('online', checkUpdate);
  setInterval(() => { if (!document.hidden) checkUpdate(); }, 10 * 60_000);
}
start();
