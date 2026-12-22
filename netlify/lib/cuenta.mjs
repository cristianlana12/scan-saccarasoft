// Reglas de la cuenta: 25 escaneos gratis en total; con suscripción, 25 por mes calendario y PDF de varias hojas.
export const FREE_LIMIT = 25;
export const PAID_LIMIT = 25; // por mes calendario (UTC)

export class HttpError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

// Cliente mínimo de Mercado Pago.
export const mercadoPago = (token) => async (method, path, body) => {
  if (!token) throw new HttpError(503, 'El plan mensual todavía no está disponible');
  let res;
  try {
    res = await fetch(`https://api.mercadopago.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    console.error('Mercado Pago', method, e.message);
    throw new HttpError(502, 'Mercado Pago no responde. Prueba otra vez en unos minutos.');
  }
  if (method === 'GET' && res.status === 404) return null;
  if (!res.ok) {
    console.error('Mercado Pago', method, res.status, await res.text());
    throw new HttpError(502, 'Mercado Pago rechazó la operación. Prueba otra vez en unos minutos.');
  }
  return res.json();
};

// Registro por usuario: { free, month, paid, last, terms, sub: { id, email, url } }
// exempt: cuenta con el plan mensual sin pagarlo.
export function cuenta({ store, mp, price, siteUrl, userId, exempt = false, now = () => new Date() }) {
  async function read() {
    const r = await store.getWithMetadata(userId, { type: 'json', consistency: 'strong' });
    return { rec: r?.data ?? { free: 0, month: '', paid: 0 }, etag: r?.etag };
  }

  // Escribe solo si nadie cambió el registro desde que se leyó.
  const write = async (rec, etag) =>
    (await store.setJSON(userId, rec, etag ? { onlyIfMatch: etag } : { onlyIfNew: true })).modified;

  // Se le pregunta a Mercado Pago en cada consulta: así no hacen falta webhooks ni copias que queden viejas.
  async function subscription(rec) {
    const p = rec.sub && await mp('GET', `/preapproval/${rec.sub.id}`);
    if (!p) return { active: false };
    const charged = p.summarized?.last_charged_date;
    const until = charged ? new Date(charged) : null;
    until?.setUTCMonth(until.getUTCMonth() + 1);
    // Quien cancela conserva el mes que ya pagó.
    return { active: p.status === 'authorized' || until > now(), status: p.status, until, amount: p.auto_recurring?.transaction_amount };
  }

  // Si una cuenta exenta tenía una suscripción activa, se sigue mostrando para que pueda cancelarla.
  async function currentPlan(rec) {
    const sub = await subscription(rec);
    return exempt && !sub.active ? { active: true, exempt } : sub;
  }

  const month = () => now().toISOString().slice(0, 7);

  function summary(rec, sub) {
    return {
      paid: sub.active,
      exempt: !!sub.exempt,
      used: sub.active ? (rec.month === month() ? rec.paid : 0) : rec.free,
      limit: sub.active ? PAID_LIMIT : FREE_LIMIT,
      renews: sub.status === 'authorized',
      until: sub.active && sub.until ? sub.until.toISOString() : null,
      amount: sub.active ? sub.amount : price || null,
    };
  }

  async function status() {
    const { rec } = await read();
    return summary(rec, await currentPlan(rec));
  }

  // Descuenta un escaneo. Repetir el mismo id (por un reintento) no descuenta dos veces.
  async function scan(id, termsVersion) {
    if (!/^[\w-]{10,64}$/.test(id ?? '')) throw new HttpError(400, 'Escaneo no válido');
    if (!/^\d{4}-\d\d-\d\d$/.test(termsVersion ?? '')) throw new HttpError(400, 'Falta aceptar los términos');
    for (let attempt = 0; attempt < 5; attempt++) {
      const { rec, etag } = await read();
      const sub = await currentPlan(rec), s = summary(rec, sub);
      if (rec.last === id) return s;
      if (s.used >= s.limit) throw new HttpError(402, 'Llegaste al límite de escaneos', s);
      if (sub.active) { rec.month = month(); rec.paid = s.used + 1; } else rec.free++;
      rec.last = id;
      if (rec.terms?.version !== termsVersion) rec.terms = { version: termsVersion, date: now().toISOString() };
      if (await write(rec, etag)) return summary(rec, sub);
    }
    throw new HttpError(409, 'Hay otro escaneo en curso. Prueba otra vez.');
  }

  // Crea la suscripción y devuelve el enlace de Mercado Pago donde la persona la autoriza.
  async function subscribe(email) {
    if (!(price > 0)) throw new HttpError(503, 'El plan mensual todavía no está disponible');
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Revisa el correo');
    const { rec, etag } = await read();
    const old = await currentPlan(rec);
    if (old.active) throw new HttpError(409, 'Tu plan mensual sigue activo');
    if (old.status === 'pending') {
      if (rec.sub.email === email && old.amount === price) return { url: rec.sub.url };
      // Sin autorizar no cobra nada, así que un fallo al anularla no debe impedir crear la nueva.
      await mp('PUT', `/preapproval/${rec.sub.id}`, { status: 'cancelled' }).catch(() => {});
    } else if (old.status && old.status !== 'cancelled') {
      await mp('PUT', `/preapproval/${rec.sub.id}`, { status: 'cancelled' }); // evita cobrar dos suscripciones
    }
    const p = await mp('POST', '/preapproval', {
      reason: 'SaccaraScan - Plan mensual',
      external_reference: userId,
      payer_email: email,
      back_url: siteUrl,
      status: 'pending',
      auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: price, currency_id: 'ARS' },
    });
    rec.sub = { id: p.id, email, url: p.init_point };
    // Si no se pudo guardar, no se entrega el enlace: nadie puede pagar algo que no quedó registrado.
    if (!await write(rec, etag)) throw new HttpError(409, 'La cuenta cambió mientras tanto. Prueba otra vez.');
    return { url: p.init_point };
  }

  async function cancel() {
    const { rec } = await read();
    const sub = await subscription(rec);
    if (!sub.status || sub.status === 'cancelled') throw new HttpError(409, 'No hay una suscripción para cancelar');
    await mp('PUT', `/preapproval/${rec.sub.id}`, { status: 'cancelled' });
    return status();
  }

  return { status, scan, subscribe, cancel };
}
