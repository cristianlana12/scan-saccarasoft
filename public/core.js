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

// Mejora en el lugar (RGBA). mode: 'doc' (fondo blanco, texto negro), 'color' (filtro Imagen) o 'gray' (solo para comprimir).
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

// Compara cada punto con el papel que lo rodea: quita sombras, deja el papel blanco y oscurece lo escrito.
function whiten(d, W, H) {
  const L = new Uint8Array(W * H), paper = new Uint8Array(W * H), W1 = W + 1;
  // Sin el azul cuando conviene: la lapicera azul se ve más oscura y el resaltador sigue claro.
  for (let p = 0, i = 0; p < L.length; p++, i += 4) L[p] = Math.min(lum(d, i), (d[i] + d[i + 1]) / 2);
  const I = new Uint32Array(W1 * (H + 1)); // imagen integral; 8.5 MP * 255 cabe en 32 bits
  const integrate = (src) => {
    for (let y = 0; y < H; y++) {
      let rowSum = 0;
      for (let x = 0; x < W; x++) {
        rowSum += src[y * W + x];
        I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + rowSum;
      }
    }
  };
  const mean = (x, y, r) => {
    const x1 = Math.max(0, x - r), x2 = Math.min(W, x + r + 1), y1 = Math.max(0, y - r), y2 = Math.min(H, y + r + 1);
    return (I[y2 * W1 + x2] - I[y1 * W1 + x2] - I[y2 * W1 + x1] + I[y1 * W1 + x1]) / ((x2 - x1) * (y2 - y1));
  };
  const soft = Math.round(Math.max(W, H) / 2500); // suaviza el ruido de la cámara en fotos grandes
  const r = Math.max(8, Math.round(Math.max(W, H) / 32));
  // Brillo del papel sin la tinta: así las zonas con mucho texto no salen más claras.
  integrate(L);
  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) {
    paper[p] = Math.max(L[p], mean(x, y, r));
    L[p] = mean(x, y, soft);
  }
  integrate(paper);
  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) {
    const ratio = L[p] / (mean(x, y, r) + 1);
    d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = (ratio - INK) / (PAPER - INK) * 255;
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
