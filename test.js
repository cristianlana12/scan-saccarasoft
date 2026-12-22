// Pruebas de la lógica pura: node test.js
const assert = require('assert');
const c = require('./public/core.js');

// La homografía lleva cada esquina a su destino.
const sq = [[0, 0], [100, 0], [100, 100], [0, 100]], quad = [[10, 20], [300, 5], [280, 400], [0, 390]];
const h = c.homography(sq, quad);
sq.forEach(([x, y], i) => {
  const w = h[6] * x + h[7] * y + 1;
  assert(Math.abs((h[0] * x + h[1] * y + h[2]) / w - quad[i][0]) < 1e-6);
  assert(Math.abs((h[3] * x + h[4] * y + h[5]) / w - quad[i][1]) < 1e-6);
});

// Enderezar con las esquinas de la imagen completa devuelve la misma imagen.
const W = 6, H = 4, data = new Uint8ClampedArray(W * H * 4);
for (let i = 0; i < W * H; i++) data.set([i * 10, 255 - i * 10, 50, 255], i * 4);
const out = c.warp({ data, width: W, height: H }, [[0, 0], [W, 0], [W, H], [0, H]], W, H);
for (let i = 0; i < data.length; i++) assert(Math.abs(out[i] - data[i]) <= 1, `pixel ${i}`);

// El tamaño de salida respeta el límite de pixeles.
const big = c.outputSize([[0, 0], [5000, 0], [5000, 7000], [0, 7000]]);
assert(big.w * big.h <= c.MAX_PIXELS * 1.001 && Math.abs(big.w / big.h - 5 / 7) < 0.01);

// Modo documento: papel gris con sombra -> blanco; tinta -> negro.
const D = 64, doc = new Uint8ClampedArray(D * D * 4);
for (let y = 0; y < D; y++) for (let x = 0; x < D; x++) {
  const ink = x >= 30 && x < 33 && y >= 20 && y < 40;
  const v = ink ? 30 : 150 - x; // fondo con degradado (sombra)
  doc.set([v, v, v, 255], (y * D + x) * 4);
}
c.enhance(doc, D, D, 'doc');
assert.strictEqual(doc[(5 * D + 5) * 4], 255, 'el fondo queda blanco');
assert.strictEqual(doc[(5 * D + 60) * 4], 255, 'la sombra queda blanca');
assert.strictEqual(doc[(30 * D + 31) * 4], 0, 'la tinta queda negra');

// Los trazos claros también salen oscuros.
const pale = new Uint8ClampedArray(D * D * 4);
for (let p = 0; p < D * D; p++) { const ink = p % D === 30; pale.set(ink ? [140, 150, 185, 255] : [200, 200, 200, 255], p * 4); }
c.enhance(pale, D, D, 'doc');
assert(pale[(30 * D + 30) * 4] < 60 && pale[(30 * D + 50) * 4] === 255, 'la lapicera clara queda oscura');

// Una sombra de borde marcado desaparece y lo escrito dentro de ella sigue oscuro.
const S = 200, shade = new Uint8ClampedArray(S * S * 4);
for (let p = 0; p < S * S; p++) {
  const x = p % S, k = Math.min(1, Math.max(0.5, 0.5 + (x - 95) / 20)), v = (x === 40 || x === 160 ? 90 : 210) * k;
  shade.set([v, v, v, 255], p * 4);
}
c.enhance(shade, S, S, 'doc');
for (let x = 3; x < S - 3; x++) {
  const v = shade[(100 * S + x) * 4];
  assert(x === 40 || x === 160 ? v < 60 : v > 235, `sombra en x=${x}: ${v}`);
}

// En papel amarillento, el papel sale blanco, el texto negro y la firma sigue azul.
const letter = new Uint8ClampedArray(S * S * 4);
for (let p = 0; p < S * S; p++) {
  const x = p % S;
  letter.set(x === 60 || x === 61 ? [45, 42, 38, 255] : x === 140 || x === 141 ? [50, 65, 140, 255] : [215, 205, 180, 255], p * 4);
}
c.enhance(letter, S, S, 'doc');
const at = (x) => [...letter.slice((100 * S + x) * 4, (100 * S + x) * 4 + 3)];
assert.deepStrictEqual(at(100), [255, 255, 255], 'papel blanco');
assert(Math.max(...at(60)) < 20, `texto negro: ${at(60)}`);
assert(at(140)[2] > 120 && at(140)[0] < 40, `firma azul: ${at(140)}`);

// Ajuste a 5 MB: elige la mayor calidad que cabe y falla si no hay forma.
const fake = async (side, q, gray) => ({ bytes: { length: side * side * q * (gray ? 0.5 : 1) }, side, q, gray });
(async () => {
  let r = await c.fitToBudget(fake, 1000 * 1000 * 0.7, 1000);
  assert.deepStrictEqual([r.q, r.gray], [0.7, false]);
  r = await c.fitToBudget(fake, 1000 * 1000 * 0.15, 1000);
  assert.deepStrictEqual([r.q, r.gray], [0.4, true]);
  r = await c.fitToBudget(fake, 1000 * 1000 * 0.1, 1000);
  assert(r.bytes.length <= 100000 && r.side < 1000);
  await assert.rejects(c.fitToBudget(fake, 1, 1000));
  assert(c.pageBudget(10) * 10 < c.MAX_BYTES);
  console.log('OK: todas las pruebas pasaron');
})();
