const $ = (s) => document.querySelector(s);
const pages = []; // { blob, w, h, url }
let src = null, preview = null, quad = null, drag = -1, view = null, pdfFile = null, pdfUrl = null;

// ---------- utilidades de imagen ----------
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const free = (c) => { if (c) c.width = c.height = 0; }; // Safari en iOS no libera la memoria del canvas sin esto

function newCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// Carga una imagen (respetando la rotación de la foto) en un canvas, reduciéndola si hace falta.
async function toCanvas(blob, maxSide = Infinity, maxPixels = MAX_PIXELS) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const s = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
    const c = newCanvas(Math.round(w * s), Math.round(h * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function scaled(c, longSide) {
  const s = longSide / Math.max(c.width, c.height);
  const out = newCanvas(Math.round(c.width * s), Math.round(c.height * s));
  out.getContext('2d').drawImage(c, 0, 0, out.width, out.height);
  return out;
}

function grayCopy(c) {
  const out = newCanvas(c.width, c.height), ctx = out.getContext('2d');
  ctx.drawImage(c, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  enhance(img.data, c.width, c.height, 'gray');
  ctx.putImageData(img, 0, 0);
  return out;
}

const toBlob = (c, q) => new Promise((res, rej) =>
  c.toBlob((b) => (b ? res(b) : rej(new Error('No se pudo guardar la imagen'))), 'image/jpeg', q));

// ---------- interfaz general ----------
function setBusy(text) {
  const b = $('#busy');
  $('#busytext').textContent = text || '';
  if (text && !b.open) b.showModal();
  if (!text && b.open) b.close();
}

// Envuelve los manejadores: muestra el error en vez de dejar la app trabada.
const guard = (fn) => async (...args) => {
  try { await fn(...args); } catch (e) { console.error(e); alert(e.message || 'Ocurrió un error'); } finally { setBusy(null); }
};

function clearResult() {
  $('#result').hidden = true;
  if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  pdfFile = pdfUrl = null;
}

function renderPages() {
  const list = $('#pages');
  list.replaceChildren(...pages.map((p, i) => {
    const li = document.createElement('li');
    const img = document.createElement('img');
    img.src = p.url; img.alt = `Página ${i + 1}`;
    const del = document.createElement('button');
    del.textContent = '✕'; del.setAttribute('aria-label', `Borrar página ${i + 1}`);
    del.onclick = () => { URL.revokeObjectURL(p.url); pages.splice(i, 1); clearResult(); renderPages(); };
    li.append(img, del);
    return li;
  }));
  $('#empty').hidden = pages.length > 0;
  $('#make').disabled = pages.length === 0;
}

// ---------- términos ----------
const TERMS_VERSION = '2026-12-22'; // al cambiar el texto de los términos, cambiar esta fecha: se vuelven a pedir
let scanId = null; // identifica el escaneo para que un reintento no se cobre dos veces
let pendingInput = null; // botón (cámara o galería) que se tocó antes de aceptar

function acceptedTerms() {
  const a = JSON.parse(localStorage.getItem('terms') || 'null');
  return a?.version === TERMS_VERSION ? a : null;
}

function openTerms() {
  const a = acceptedTerms();
  $('#termsaccept').hidden = !!a;
  $('#termsclose').textContent = a ? 'Cerrar' : 'Ahora no';
  $('#termsinfo').textContent = `Versión ${TERMS_VERSION}` + (a ? ` · Aceptada el ${new Date(a.date).toLocaleDateString('es')}` : '');
  $('#terms').showModal();
  $('#termstext').scrollTop = 0;
}

// Antes de abrir la cámara: términos, cuenta, escaneos disponibles y plan para varias hojas.
function requireAccess(e) {
  if (!acceptedTerms()) {
    pendingInput = e.currentTarget;
    openTerms();
  } else if (!user) openAccount('Entra o crea tu cuenta gratis para escanear.');
  else if (!plan) { openAccount(); refreshPlan(); }
  else if (plan.used >= plan.limit) openAccount(LIMIT_TEXT());
  else if (!plan.paid && pages.length) openAccount('El plan gratis hace PDF de una hoja. Para agregar más, suscríbete; o borra la página actual para escanear otra.');
  else return;
  e.preventDefault();
}

const onAccept = guard(() => {
  localStorage.setItem('terms', JSON.stringify({ version: TERMS_VERSION, date: new Date().toISOString() }));
  const input = pendingInput;
  $('#terms').close();
  input?.click(); // sigue con lo que la persona quería hacer
});

// ---------- cuenta y plan ----------
let user = null, plan = null, recovering = false;
const LIMIT_TEXT = () => plan.paid
  ? `Ya usaste los ${plan.limit} escaneos de este mes. Se renuevan el día 1.`
  : `Ya usaste tus ${plan.limit} escaneos gratis. Suscríbete para seguir.`;

// La librería deja la sesión en cookies que se borran al cerrar el navegador; se extienden a 30 días.
function keepSession() {
  for (const c of document.cookie.split('; ')) {
    if (/^nf_(jwt|refresh)=./.test(c)) document.cookie = `${c}; path=/; secure; samesite=lax; max-age=2592000`;
  }
}

async function api(path, body) {
  await Identity.refreshSession();
  let res;
  try {
    res = await fetch(`/api/${path}`, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { throw new Error('Sin conexión. Revisa internet y prueba otra vez.'); }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401) { user = plan = null; renderAccount(); }
  throw Object.assign(new Error(data.error || 'Ocurrió un error. Prueba otra vez.'), { httpStatus: res.status, plan: data.status });
}

const refreshPlan = guard(async () => {
  if (!user) return;
  plan = await api('estado');
  const justPaid = plan.paid && $('#paylink').href;
  if (justPaid) $('#paylink').removeAttribute('href');
  renderAccount(justPaid ? 'Plan mensual activado. Ya puedes agregar varias hojas.' : '');
});

function renderAccount(notice = '') {
  const money = (n) => `$${n.toLocaleString('es-AR')} ARS`;
  $('#userbtn').textContent = !user ? 'Entrar o crear cuenta' : plan ? `${plan.paid ? 'Plan mensual' : 'Gratis'} · ${plan.used} de ${plan.limit} escaneos` : 'Tu cuenta';
  $('#accountnotice').textContent = notice; $('#accountnotice').hidden = !notice;
  $('#newpassform').hidden = !recovering;
  $('#loginform').hidden = !!user || recovering;
  $('#plan').hidden = !user || recovering;
  $('#planemail').textContent = user?.email ?? '';
  $('#planname').textContent = !plan ? 'Consultando tu plan…' : plan.paid ? 'Plan mensual' : 'Plan gratis';
  $('#planusage').textContent = plan ? `Usaste ${plan.used} de ${plan.limit} escaneos${plan.paid ? ' este mes' : ''}.` : '';
  $('#planrenew').textContent = !plan?.paid ? ''
    : plan.exempt ? 'Sin costo: esta cuenta no paga el plan mensual.'
    : plan.renews ? `Se renueva cada mes por ${money(plan.amount)}.`
    : `Cancelado. Puedes usarlo hasta el ${new Date(plan.until).toLocaleDateString('es')}.`;
  $('#cancelsub').hidden = !plan?.renews;
  $('#subscribeform').hidden = !plan || plan.paid || !!$('#paylink').href;
  $('#paylink').hidden = !plan || plan.paid || !$('#paylink').href;
  $('#planprice').textContent = plan?.amount ? `${money(plan.amount)} por mes. Se cobra automáticamente cada mes hasta que canceles, y puedes cancelar aquí cuando quieras.` : 'Todavía no está disponible.';
  for (const el of $('#subscribeform').elements) el.disabled = !plan?.amount;
}

function openAccount(notice) {
  renderAccount(notice);
  if (!$('#account').open) $('#account').showModal();
}

const loggedIn = async (u, notice) => {
  user = u; plan = null;
  $('#password').value = '';
  $('#mpemail').value = u.email;
  renderAccount(notice);
  await refreshPlan();
  if (notice) renderAccount(notice);
};

const onLogin = guard(async (e) => {
  e.preventDefault();
  setBusy('Entrando…');
  let u;
  try { u = await Identity.login($('#email').value.trim(), $('#password').value); } catch (err) {
    throw new Error(err.status === 400 || err.status === 401 || /password|grant|confirm/i.test(err.message)
      ? 'No pudimos entrar. Revisa el correo y la contraseña, y que hayas confirmado tu cuenta desde el correo que te enviamos.'
      : 'No pudimos conectar con el servicio de cuentas. Prueba otra vez.');
  }
  await loggedIn(u);
  $('#account').close();
});

const onSignup = guard(async () => {
  if (!$('#email').reportValidity()) return;
  if ($('#password').value.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  setBusy('Creando tu cuenta…');
  let u;
  try { u = await Identity.signup($('#email').value.trim(), $('#password').value); } catch (err) {
    console.error(err);
    const status = err.cause?.status;
    throw new Error(status >= 400 && status < 500 && status !== 404
      ? 'No pudimos crear la cuenta. Si ya tienes una con ese correo, toca Entrar.'
      : 'El servicio de cuentas no está disponible. Prueba otra vez más tarde.');
  }
  if (u.confirmedAt) await loggedIn(u);
  else renderAccount('Te enviamos un correo para confirmar la cuenta. Abre el enlace y después entra aquí.');
});

const onForgot = guard(async () => {
  if (!$('#email').reportValidity()) return;
  setBusy('Enviando correo…');
  try { await Identity.requestPasswordRecovery($('#email').value.trim()); } catch (err) { console.error(err); }
  renderAccount('Si ese correo tiene una cuenta, te llegará un enlace para cambiar la contraseña.');
});

const onNewPassword = guard(async (e) => {
  e.preventDefault();
  setBusy('Guardando…');
  await Identity.updateUser({ password: $('#newpass').value });
  $('#newpass').value = '';
  recovering = false;
  await loggedIn(user, 'Contraseña actualizada.');
});

const onSubscribe = guard(async (e) => {
  e.preventDefault();
  setBusy('Preparando el pago…');
  $('#paylink').href = (await api('suscripcion', { email: $('#mpemail').value.trim() })).url;
  // Se abre en otra pestaña para no perder las páginas escaneadas; al volver se actualiza el plan.
  renderAccount('Autoriza el pago en Mercado Pago y después vuelve a esta pantalla.');
});

const onCancelSub = guard(async () => {
  if (!confirm('¿Cancelar la suscripción? No habrá más cobros y conservas el plan hasta terminar el mes pagado.')) return;
  setBusy('Cancelando…');
  plan = await api('cancelar', {});
  $('#paylink').removeAttribute('href');
  renderAccount('Suscripción cancelada.');
});

const onLogout = guard(async () => {
  await Identity.logout();
  user = plan = null;
  $('#paylink').removeAttribute('href');
  renderAccount();
});

const startAccount = guard(async () => {
  Identity.onAuthChange((event, u) => {
    keepSession();
    if (event === 'logout') { user = plan = null; renderAccount(); } else if (u && !user && document.hidden) loggedIn(u); // entró en otra pestaña
  });
  let back = null;
  try { back = await Identity.handleAuthCallback(); } catch (err) {
    console.error(err);
    history.replaceState(null, '', location.pathname);
    openAccount('El enlace venció o ya se usó. Entra con tu cuenta o pide otro.');
  }
  user = back?.user ?? await Identity.getUser();
  if (!user) return renderAccount();
  recovering = back?.type === 'recovery';
  if (recovering) return openAccount('Elige tu nueva contraseña.');
  await loggedIn(user);
  if (back?.type === 'confirmation') openAccount('Cuenta confirmada. Ya puedes escanear.');
});

// ---------- recorte ----------
const onPick = guard(async (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // permite elegir la misma foto otra vez
  if (!file) return;
  setBusy('Abriendo foto…');
  scanId = crypto.randomUUID();
  src = await toCanvas(file, 4000);
  const ix = src.width * 0.06, iy = src.height * 0.06;
  quad = [[ix, iy], [src.width - ix, iy], [src.width - ix, src.height - iy], [ix, src.height - iy]];
  $('#crop').hidden = false;
  layoutView();
});

function layoutView() {
  const c = $('#view'), r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  c.width = r.width * dpr; c.height = r.height * dpr;
  const s = Math.min(r.width / src.width, r.height / src.height);
  view = { s, ox: (r.width - src.width * s) / 2, oy: (r.height - src.height * s) / 2, dpr };
  free(preview);
  preview = scaled(src, Math.max(src.width, src.height) * s * dpr); // dibujar la foto completa en cada movimiento es lento
  draw();
}

function draw() {
  const c = $('#view'), ctx = c.getContext('2d'), { s, ox, oy, dpr } = view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.drawImage(preview, ox, oy, src.width * s, src.height * s);
  const pts = quad.map(([x, y]) => [ox + x * s, oy + y * s]);
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = '#00f2fe22'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#00f2fe'; ctx.stroke();
  for (const [x, y] of pts) {
    ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffffcc'; ctx.fill(); ctx.strokeStyle = '#040711'; ctx.stroke();
  }
}

function onDown(e) {
  const { s, ox, oy } = view;
  let best = 44; // radio táctil en px
  drag = -1;
  quad.forEach(([x, y], i) => {
    const d = Math.hypot(ox + x * s - e.offsetX, oy + y * s - e.offsetY);
    if (d < best) { best = d; drag = i; }
  });
  if (drag >= 0) e.target.setPointerCapture(e.pointerId);
}

function onMove(e) {
  if (drag < 0) return;
  const { s, ox, oy } = view;
  quad[drag] = [
    Math.min(Math.max((e.offsetX - ox) / s, 0), src.width),
    Math.min(Math.max((e.offsetY - oy) / s, 0), src.height),
  ];
  draw();
}

function closeCrop() {
  $('#crop').hidden = true;
  free(src); free(preview);
  src = preview = null;
}

const onUsePage = guard(async () => {
  setBusy('Procesando página…');
  await nextPaint();
  const { w, h } = outputSize(quad);
  const data = warp(src.getContext('2d').getImageData(0, 0, src.width, src.height), quad, w, h);
  enhance(data, w, h, document.querySelector('input[name=filter]:checked').value);
  const out = newCanvas(w, h);
  out.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
  const blob = await toBlob(out, 0.92);
  free(out);
  try { plan = await api('escaneo', { id: scanId, terms: TERMS_VERSION }); } catch (e) {
    if (e.httpStatus === 401) return openAccount('Tu sesión venció. Entra otra vez y vuelve a tocar "Usar página".');
    if (e.httpStatus !== 402) throw e;
    plan = e.plan;
    return openAccount(LIMIT_TEXT());
  }
  renderAccount();
  pages.push({ blob, w, h, url: URL.createObjectURL(blob) });
  closeCrop();
  clearResult();
  renderPages();
});

// ---------- PDF ----------
function buildPdf(images) {
  const { jsPDF } = window.jspdf;
  let doc;
  images.forEach((im, i) => {
    const o = im.w > im.h ? 'l' : 'p';
    if (doc) doc.addPage('a4', o); else doc = new jsPDF({ orientation: o, unit: 'pt', format: 'a4' });
    const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
    const s = Math.min(pw / im.w, ph / im.h);
    doc.addImage(im.bytes, 'JPEG', (pw - im.w * s) / 2, (ph - im.h * s) / 2, im.w * s, im.h * s, `p${i}`, 'NONE');
  });
  return doc.output('blob');
}

const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

async function compressPage(page, budget) {
  const base = await toCanvas(page.blob, A4_LONG_SIDE);
  let gray = null;
  try {
    return await fitToBudget(async (side, q, useGray) => {
      const from = useGray ? (gray ||= grayCopy(base)) : base;
      const c = side < Math.max(from.width, from.height) ? scaled(from, side) : from;
      const r = { bytes: await bytesOf(await toBlob(c, q)), w: c.width, h: c.height };
      if (c !== from) free(c);
      return r;
    }, budget, Math.max(base.width, base.height));
  } finally {
    free(base); free(gray);
  }
}

async function makePdf(mode) {
  if (mode === 'hq') {
    setBusy('Creando PDF…');
    return buildPdf(await Promise.all(pages.map(async (p) => ({ bytes: await bytesOf(p.blob), w: p.w, h: p.h }))));
  }
  let budget = pageBudget(pages.length);
  for (let attempt = 0; attempt < 4; attempt++) {
    const imgs = [];
    for (const [i, p] of pages.entries()) {
      setBusy(`Comprimiendo página ${i + 1} de ${pages.length}…`);
      imgs.push(await compressPage(p, budget));
    }
    const pdf = buildPdf(imgs);
    if (pdf.size <= MAX_BYTES) return pdf;
    budget = Math.floor(budget * 0.85);
  }
  throw new Error('No se pudo dejar el PDF en 5 MB. Prueba con menos páginas.');
}

const onMake = guard(async () => {
  clearResult();
  if (!window.jspdf) throw new Error('No se cargó el generador de PDF. Revisa la conexión y recarga la página.');
  const mode = document.querySelector('input[name=mode]:checked').value;
  const pdf = await makePdf(mode);
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  const name = `escaneo-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.pdf`;
  pdfFile = new File([pdf], name, { type: 'application/pdf' });
  pdfUrl = URL.createObjectURL(pdfFile);
  const a = $('#download');
  a.href = pdfUrl; a.download = name;
  $('#share').hidden = !navigator.canShare?.({ files: [pdfFile] });
  $('#resinfo').textContent = `Listo: ${pages.length} página${pages.length > 1 ? 's' : ''}, ${(pdf.size / 1024 / 1024).toFixed(2)} MB`;
  $('#result').hidden = false;
});

// Compartir necesita un toque directo del usuario, por eso va en su propio botón.
const onShare = guard(async () => {
  try {
    await navigator.share({ files: [pdfFile], title: pdfFile.name });
  } catch (e) {
    if (e.name !== 'AbortError') throw e;
  }
});

// ---------- conexiones ----------
$('#cam').onclick = $('#gal').onclick = requireAccess;
$('#readterms').onclick = openTerms;
$('#termsclose').onclick = () => $('#terms').close();
$('#terms').onclose = () => { pendingInput = null; };
$('#termsaccept').onclick = onAccept;
$('#busy').oncancel = (e) => e.preventDefault();
$('#userbtn').onclick = () => openAccount();
$('#accountclose').onclick = () => $('#account').close();
$('#loginform').onsubmit = onLogin;
$('#signup').onclick = onSignup;
$('#forgot').onclick = onForgot;
$('#newpassform').onsubmit = onNewPassword;
$('#subscribeform').onsubmit = onSubscribe;
$('#cancelsub').onclick = onCancelSub;
$('#logout').onclick = onLogout;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && $('#paylink').href) refreshPlan(); // al volver de Mercado Pago
});
$('#cam').onchange = onPick;
$('#gal').onchange = onPick;
$('#view').onpointerdown = onDown;
$('#view').onpointermove = onMove;
$('#view').onpointerup = $('#view').onpointercancel = () => { drag = -1; };
$('#cancel').onclick = closeCrop;
$('#ok').onclick = onUsePage;
$('#make').onclick = onMake;
$('#share').onclick = onShare;
document.querySelectorAll('input[name=mode]').forEach((r) => (r.onchange = clearResult));
window.addEventListener('resize', () => { if (src) layoutView(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
renderPages();
startAccount();
