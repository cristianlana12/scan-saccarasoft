// Reglas de cobro con un almacén y un Mercado Pago simulados: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cuenta } from './netlify/lib/cuenta.mjs';

let n = 0;
// El servidor local de @netlify/blobs no es atómico, así que se imitan las escrituras condicionales documentadas.
function memoryStore() {
  const entries = new Map();
  return {
    async getWithMetadata(key) { const e = entries.get(key); return e ? { data: JSON.parse(e.json), etag: e.etag } : null; },
    async setJSON(key, value, { onlyIfMatch, onlyIfNew }) {
      const e = entries.get(key);
      if (onlyIfNew ? e : e?.etag !== onlyIfMatch) return { modified: false };
      entries.set(key, { json: JSON.stringify(value), etag: `"${++n}"` });
      return { modified: true };
    },
  };
}

function setup(options) {
  const subs = {}, clock = { now: new Date('2027-01-15T12:00:00Z') };
  const mp = async (method, path, body) => {
    const id = path.split('/')[2];
    if (method === 'POST') {
      const p = { ...body, id: `mp${++n}`, init_point: `https://mp.test/${n}`, summarized: {} };
      subs[p.id] = p;
      return p;
    }
    if (method === 'PUT') Object.assign(subs[id], body);
    return structuredClone(subs[id] ?? null);
  };
  const c = cuenta({ store: memoryStore(), mp, price: 7500, siteUrl: 'https://x.test', userId: `u${++n}`, now: () => clock.now, ...options });
  const scan = (id = `escaneo-${++n}-prueba`) => c.scan(id, '2026-12-22');
  const pay = (p) => Object.assign(p, { status: 'authorized', summarized: { last_charged_date: clock.now.toISOString() } });
  return { c, subs, clock, scan, pay, last: () => Object.values(subs).at(-1) };
}

test('25 gratis en total y el 26 se rechaza', async () => {
  const { c, scan, clock } = setup();
  for (let i = 0; i < 25; i++) await scan();
  await assert.rejects(scan(), { status: 402 });
  clock.now = new Date('2027-03-01T00:00:00Z'); // no se renuevan con el mes
  await assert.rejects(scan(), { status: 402 });
  assert.equal((await c.status()).used, 25);
});

test('un reintento no descuenta dos veces y los simultáneos se cuentan todos', async () => {
  const { c, scan } = setup();
  await scan('mismo-escaneo'); await scan('mismo-escaneo');
  assert.equal((await c.status()).used, 1);
  await Promise.all([scan(), scan(), scan()]);
  assert.equal((await c.status()).used, 4);
});

test('sin términos aceptados no se escanea', async () => {
  await assert.rejects(setup().c.scan('escaneo-123456', undefined), { status: 400 });
});

test('el plan se activa al pagar, se renueva cada mes y no se puede comprar dos veces', async () => {
  const { c, scan, pay, last, clock } = setup();
  for (let i = 0; i < 25; i++) await scan();
  const { url } = await c.subscribe('a@b.com');
  assert.equal((await c.subscribe('a@b.com')).url, url, 'reutiliza la pendiente');
  await assert.rejects(scan(), { status: 402 }, 'pendiente no habilita nada');
  pay(last());
  for (let i = 0; i < 25; i++) await scan();
  await assert.rejects(scan(), { status: 402 });
  await assert.rejects(c.subscribe('a@b.com'), { status: 409 });
  clock.now = new Date('2027-02-01T00:00:00Z');
  assert.equal((await scan()).used, 1);
});

test('al cancelar se conserva el mes pagado y después vuelve al plan gratis', async () => {
  const { c, pay, last, clock } = setup();
  await c.subscribe('a@b.com'); pay(last());
  const s = await c.cancel();
  assert.deepEqual([s.paid, s.renews], [true, false]);
  clock.now = new Date('2027-02-16T00:00:00Z');
  assert.equal((await c.status()).paid, false);
  await c.subscribe('a@b.com'); // puede volver a suscribirse
});

test('cambiar el correo o venir de una pausa anula la suscripción anterior', async () => {
  const { c, subs, pay, last, clock } = setup();
  await c.subscribe('a@b.com'); await c.subscribe('otro@b.com');
  assert.deepEqual(Object.values(subs).map((p) => p.status), ['cancelled', 'pending']);
  pay(last()).status = 'paused';
  clock.now = new Date('2027-03-15T00:00:00Z');
  await c.subscribe('otro@b.com');
  assert.deepEqual(Object.values(subs).map((p) => p.status), ['cancelled', 'cancelled', 'pending']);
});

test('una cuenta exenta tiene el plan mensual sin pagar y no puede suscribirse', async () => {
  const { c, scan, clock, subs } = setup({ exempt: true });
  for (let i = 0; i < 25; i++) await scan();
  await assert.rejects(scan(), { status: 402 });
  clock.now = new Date('2027-02-01T00:00:00Z');
  const s = await scan();
  assert.deepEqual([s.paid, s.exempt, s.renews, s.used], [true, true, false, 1]);
  await assert.rejects(c.subscribe('a@b.com'), { status: 409 });
  assert.equal(Object.keys(subs).length, 0);
});
