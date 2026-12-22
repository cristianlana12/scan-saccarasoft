import { getStore } from '@netlify/blobs';
import { getUser, verifyRequestOrigin } from '@netlify/identity';
import { cuenta, HttpError, mercadoPago } from '../lib/cuenta.mjs';

export const config = { path: '/api/*' };

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export default async (req) => {
  try {
    if (req.method !== 'GET') {
      try { verifyRequestOrigin(req); } catch { throw new HttpError(403, 'Origen no permitido'); }
    }
    const user = await getUser();
    if (!user?.id) throw new HttpError(401, 'Entra a tu cuenta para seguir');
    const c = cuenta({
      store: getStore('cuentas'),
      mp: mercadoPago(process.env.MP_ACCESS_TOKEN),
      price: Number(process.env.PRICE_ARS),
      siteUrl: process.env.URL,
      userId: user.id,
      exempt: !!user.roles?.includes('exento'), // rol que se asigna en Netlify > Identity; el usuario no puede cambiarlo
    });
    const body = req.method === 'POST' ? (await req.json().catch(() => null)) ?? {} : {};
    switch (`${req.method} ${new URL(req.url).pathname}`) {
      case 'GET /api/estado': return json(await c.status());
      case 'POST /api/escaneo': return json(await c.scan(body.id, body.terms));
      case 'POST /api/suscripcion': return json(await c.subscribe(body.email));
      case 'POST /api/cancelar': return json(await c.cancel());
      default: throw new HttpError(404, 'No existe');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, status: e.data }, e.status);
    console.error(e);
    return json({ error: 'Ocurrió un error. Prueba otra vez.' }, 500);
  }
};
