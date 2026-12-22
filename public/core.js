// Lógica pura (sin DOM) para poder probarla en Node: node test.js
const MAX_BYTES = 5 * 1024 * 1024;
// ~8.5 MP: A4 a 300 DPI. Más que esto hace fallar a Safari en iPhone por memoria.
const MAX_PIXELS = 8.5e6;
const A4_LONG_SIDE = 1754; // A4 a 150 DPI, legible y liviano

// Homografía 3x3 (h[8] = 1) que lleva from[i] -> to[i], con 4 pares de puntos.
function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    if (Math.abs(A[c][c]) < 1e-12) throw new Error('Las esquinas no forman un documento válido');
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}

// Brillo relativo al papel: hasta INK sale negro, desde PAPER sale blanco.
const INK = 0.77, PAPER = 0.92;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Tamaño de salida a partir de las esquinas [sup-izq, sup-der, inf-der, inf-izq].
function outputSize([tl, tr, br, bl], maxPixels = MAX_PIXELS) {
  const w = Math.max(dist(tl, tr), dist(bl, br)), h = Math.max(dist(tl, bl), dist(tr, br));
  const s = Math.min(1, Math.sqrt(maxPixels / (w * h)));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

// Endereza el cuadrilátero `quad` de src (ImageData) a un rectángulo W x H, con interpolación bilineal.
function warp(src, quad, W, H) {
  const h = homography([[0, 0], [W, 0], [W, H], [0, H]], quad);
  const out = new Uint8ClampedArray(W * H * 4);
  const s = src.data, sw = src.width, sh = src.height, row = sw * 4;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const py = y + 0.5;
    for (let x = 0; x < W; x++, o += 4) {
      const px = x + 0.5, w = h[6] * px + h[7] * py + 1;
      const u = Math.min(Math.max((h[0] * px + h[1] * py + h[2]) / w - 0.5, 0), sw - 1.001);
      const v = Math.min(Math.max((h[3] * px + h[4] * py + h[5]) / w - 0.5, 0), sh - 1.001);
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
      const i = (y0 * sw + x0) * 4, j = i + row;
      for (let c = 0; c < 3; c++) {
        const top = s[i + c] + (s[i + 4 + c] - s[i + c]) * fx;
        const bot = s[j + c] + (s[j + 4 + c] - s[j + c]) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

const lum = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;

// Mejora en el lugar (RGBA). mode: 'doc' (papel blanco, texto negro, firmas y sellos en color), 'color' (filtro Imagen) o 'gray' (solo para comprimir).
function enhance(d, W, H, mode) {
  if (mode === 'doc') return whiten(d, W, H);
  const n = W * H, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[lum(d, i)]++;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 254 && acc + hist[lo] < n * 0.01) acc += hist[lo++];
  acc = 0;
  while (hi > lo + 1 && acc + hist[hi] < n * 0.01) acc += hist[hi--];
  const k = 255 / (hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    if (mode === 'gray') d[i] = d[i + 1] = d[i + 2] = (lum(d, i) - lo) * k;
    else for (let c = 0; c < 3; c++) d[i + c] = (d[i + c] - lo) * k;
  }
}

// Máximo (o mínimo) de cada punto en un cuadrado de radio r, primero por filas y después por columnas.
function extreme(src, w, h, r, pick) {
  const pass = (from, size, step, lines, lineStep) => {
    const out = new Float32Array(from.length);
    for (let l = 0; l < lines; l++) for (let i = 0; i < size; i++) {
      let v = from[l * lineStep + i * step];
      for (let k = Math.max(0, i - r); k <= Math.min(size - 1, i + r); k++) v = pick(v, from[l * lineStep + k * step]);
      out[l * lineStep + i * step] = v;
    }
    return out;
  };
  return pass(pass(src, w, 1, h, w), h, w, w, 1);
}

// Brillo del papel sin lo escrito, en una copia chica de la página. Agrandar lo claro y volver a achicarlo
// borra los trazos pero conserva el borde de las sombras, así no queda una franja gris alrededor.
function paperMap(L, W, H) {
  const s = Math.max(1, Math.ceil(Math.max(W, H) / 900)), w = Math.ceil(W / s), h = Math.ceil(H / s);
  const small = new Float32Array(w * h), count = new Uint16Array(w * h);
  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) {
    const q = ((y / s) | 0) * w + ((x / s) | 0);
    small[q] += L[p]; count[q]++;
  }
  for (let q = 0; q < small.length; q++) small[q] /= count[q];
  const r = Math.max(3, Math.round(Math.max(w, h) / 80));
  const map = extreme(extreme(small, w, h, r, Math.max), w, h, r, Math.min);
  // Lo muy oscuro es tinta (un recuadro negro, una foto), no sombra: no se aclara.
  const bright = Math.max(1, map.slice().sort()[(map.length * 0.95) | 0]);
  for (let q = 0; q < map.length; q++) map[q] = Math.max(map[q], bright * 0.35);
  // Qué tan oscura es la tinta de cada zona: 1 = impresa o negra, 0 = lápiz o lapicera clara.
  const strong = extreme(small, w, h, 2, Math.min);
  for (let q = 0; q < map.length; q++) strong[q] = Math.min(Math.max((0.75 - strong[q] / map[q]) / 0.4, 0), 1);
  return { map, strong, s, w, h, bright };
}

// Color del papel respecto de su brillo: con luz cálida o fría, el papel igual tiene que salir blanco.
function paperTint(d, L, bright) {
  const sum = [0, 0, 0];
  let total = 0;
  for (let p = 0; p < L.length; p += 7) {
    if (L[p] < bright * 0.8) continue;
    total += L[p];
    for (let c = 0; c < 3; c++) sum[c] += d[p * 4 + c];
  }
  return sum.map((v) => (total ? v / total : 1));
}

// Compara cada punto con el papel que tiene debajo: quita sombras, deja el papel blanco, el texto negro
// y conserva el color de firmas, sellos, logos y resaltador.
function whiten(d, W, H) {
  const L = new Uint8Array(W * H);
  // Sin el azul cuando conviene: la lapicera azul se ve más oscura y el resaltador sigue claro.
  for (let p = 0, i = 0; p < L.length; p++, i += 4) L[p] = Math.min(lum(d, i), (d[i] + d[i + 1]) / 2);
  const { map, strong, s, w, h, bright } = paperMap(L, W, H);
  const tint = paperTint(d, L, bright);
  const soft = Math.max(W, H) > 900; // en fotos grandes, promedia 3x3 para quitar el ruido de la cámara
  const row = W * 4, src = d.slice(), n = [0, 0, 0];
  for (let y = 0, p = 0; y < H; y++) {
    const v = Math.min(Math.max((y + 0.5) / s - 0.5, 0), h - 1), y0 = v | 0, fy = v - y0, a = y0 * w, b = Math.min(y0 + 1, h - 1) * w;
    for (let x = 0; x < W; x++, p++) {
      const u = Math.min(Math.max((x + 0.5) / s - 0.5, 0), w - 1), x0 = u | 0, x1 = Math.min(x0 + 1, w - 1), fx = u - x0;
      const at = (m) => {
        const top = m[a + x0] + (m[a + x1] - m[a + x0]) * fx, bottom = m[b + x0] + (m[b + x1] - m[b + x0]) * fx;
        return top + (bottom - top) * fy;
      };
      const bg = at(map), dark = at(strong), smooth = soft && x && y && x < W - 1 && y < H - 1;
      let ink = L[p];
      if (smooth) ink = (L[p - W - 1] + L[p - W] + L[p - W + 1] + L[p - 1] + ink + L[p + 1] + L[p + W - 1] + L[p + W] + L[p + W + 1]) / 9;
      // En la sombra hay más ruido, así que se exige menos para ser blanco. La tinta fuerte se marca menos: si no, la letra engorda.
      const white = PAPER - 0.1 * Math.max(0, 1 - bg / bright) - 0.08 * dark, black = INK - 0.27 * dark;
      const light = Math.min(Math.max((ink / bg - black) / (white - black), 0), 1); // 0 = tinta, 1 = papel
      for (let c = 0; c < 3; c++) {
        const i = p * 4 + c;
        let k = src[i];
        if (smooth) k = (src[i - row - 4] + src[i - row] + src[i - row + 4] + src[i - 4] + k + src[i + 4] + src[i + row - 4] + src[i + row] + src[i + row + 4]) / 9;
        n[c] = k / (bg * tint[c]);
      }
      const hi = Math.max(n[0], n[1], n[2]), lo = Math.min(n[0], n[1], n[2]);
      const color = Math.min(Math.max((hi - lo - 0.1) / 0.12, 0), 1); // 0 = gris o negro, 1 = tiene color propio
      for (let c = 0; c < 3; c++) {
        const paper = 1 - color * (1 - n[c] / hi), stroke = color ? Math.min(color * 0.65 * (n[c] - lo) / (hi - lo), n[c]) : 0;
        d[p * 4 + c] = (light * paper + (1 - light) * stroke) * 255;
      }
    }
  }
}

// Espacio por página para que el PDF quepa en 5 MB (deja margen para la estructura del PDF).
const pageBudget = (n) => Math.floor((MAX_BYTES * 0.95 - 20000) / n);

// encode(lado, calidad, gris) -> Promise<{bytes, w, h}>. Devuelve la mejor versión que cabe en budget.
async function fitToBudget(encode, budget, longSide) {
  for (const gray of [false, true]) {
    for (const q of [0.8, 0.7, 0.6, 0.5, 0.4]) {
      const r = await encode(longSide, q, gray);
      if (r.bytes.length <= budget) return r;
    }
  }
  let side = longSide;
  for (let i = 0; i < 12 && side > 200; i++) {
    side = Math.round(side * 0.8);
    const r = await encode(side, 0.4, true);
    if (r.bytes.length <= budget) return r;
  }
  throw new Error('Hay demasiadas páginas para un PDF de 5 MB');
}

if (typeof module !== 'undefined') {
  module.exports = { MAX_BYTES, MAX_PIXELS, A4_LONG_SIDE, homography, outputSize, warp, enhance, pageBudget, fitToBudget };
}
