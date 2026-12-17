'use strict';
// Small QR Code encoder (ISO/IEC 18004, byte mode, error correction level M), written for TD: no network and
// no third-party code. Used by the TD Simulator window to show the lab authenticator key as a scannable code.
// API: TDQR.encode(text) -> {size, modules: boolean[][]} (modules[y][x], true = dark)
//      TDQR.svg(text, document) -> an <svg> element (white quiet zone of 4 modules, one dark path).
(function (root) {
  // Per version 1..40 (index 0 unused), error correction level M: codewords per block and number of blocks.
  const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
  const BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
  const FORMAT_M = 0; // level M has format bits 00
  const bit = (value, index) => ((value >>> index) & 1) !== 0;

  function rawModules(version) {
    let result = (16 * version + 128) * version + 64;
    if (version >= 2) {
      const align = Math.floor(version / 7) + 2;
      result -= (25 * align - 10) * align - 55;
      if (version >= 7) result -= 36;
    }
    return result;
  }
  const dataCodewords = version => Math.floor(rawModules(version) / 8) - ECC_PER_BLOCK[version] * BLOCKS[version];

  // Reed-Solomon over GF(2^8) with the QR polynomial 0x11D.
  function multiply(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; }
    return z;
  }
  function divisor(degree) {
    const result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    let rootValue = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < result.length; j++) {
        result[j] = multiply(result[j], rootValue);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      rootValue = multiply(rootValue, 0x02);
    }
    return result;
  }
  function remainder(data, poly) {
    const result = poly.map(() => 0);
    for (const value of data) {
      const factor = value ^ result.shift();
      result.push(0);
      poly.forEach((coefficient, index) => { result[index] ^= multiply(coefficient, factor); });
    }
    return result;
  }
  function withErrorCorrection(data, version) {
    const blocks = BLOCKS[version], eccLength = ECC_PER_BLOCK[version], raw = Math.floor(rawModules(version) / 8);
    const shortBlocks = blocks - raw % blocks, shortLength = Math.floor(raw / blocks), poly = divisor(eccLength);
    const parts = [];
    for (let i = 0, k = 0; i < blocks; i++) {
      const block = data.slice(k, k + shortLength - eccLength + (i < shortBlocks ? 0 : 1));
      k += block.length;
      const ecc = remainder(block, poly);
      if (i < shortBlocks) block.push(0);
      parts.push(block.concat(ecc));
    }
    const result = [];
    for (let i = 0; i < parts[0].length; i++) parts.forEach((block, j) => { if (i !== shortLength - eccLength || j >= shortBlocks) result.push(block[i]); });
    return result;
  }

  function encode(text) {
    const bytes = Array.from(typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(String(text)) : Buffer.from(String(text), 'utf8'));
    let version = 1;
    for (; version <= 40; version++) if (4 + (version <= 9 ? 8 : 16) + bytes.length * 8 <= dataCodewords(version) * 8) break;
    if (version > 40) throw new Error('Text too long for a QR code.');
    const bits = [], append = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
    append(0b0100, 4); append(bytes.length, version <= 9 ? 8 : 16);
    for (const value of bytes) append(value, 8);
    const capacity = dataCodewords(version) * 8;
    append(0, Math.min(4, capacity - bits.length));
    append(0, (8 - bits.length % 8) % 8);
    for (let pad = 0xEC; bits.length < capacity; pad ^= 0xEC ^ 0x11) append(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    const codewords = withErrorCorrection(data, version);

    const size = version * 4 + 17;
    const modules = Array.from({length: size}, () => new Array(size).fill(false));
    const fixed = Array.from({length: size}, () => new Array(size).fill(false));
    const set = (x, y, dark) => { modules[y][x] = dark; fixed[y][x] = true; };
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const finder = (x, y) => {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy;
        if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, distance !== 2 && distance !== 4);
      }
    };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    if (version > 1) {
      const count = Math.floor(version / 7) + 2, step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
      const positions = [6];
      for (let position = size - 7; positions.length < count; position -= step) positions.splice(1, 0, position);
      positions.forEach((x, i) => positions.forEach((y, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === count - 1) || (i === count - 1 && j === 0)) return;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }));
    }
    const format = mask => {
      const value = (FORMAT_M << 3) | mask;
      let rest = value;
      for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
      const word = ((value << 10) | rest) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, bit(word, i));
      set(8, 7, bit(word, 6)); set(8, 8, bit(word, 7)); set(7, 8, bit(word, 8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(word, i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(word, i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(word, i));
      set(8, size - 8, true);
    };
    format(0);
    if (version >= 7) {
      let rest = version;
      for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1F25);
      const word = (version << 12) | rest;
      for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, bit(word, i)); set(b, a, bit(word, i)); }
    }
    let index = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vertical = 0; vertical < size; vertical++) for (let j = 0; j < 2; j++) {
        const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vertical : vertical;
        if (!fixed[y][x] && index < codewords.length * 8) { modules[y][x] = bit(codewords[index >>> 3], 7 - (index & 7)); index++; }
      }
    }
    const masks = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
      (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
    const applyMask = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && masks[mask](x, y)) modules[y][x] = !modules[y][x]; };
    // Penalty (runs, 2x2 blocks, balance): any mask is valid; the lowest penalty reads best.
    const penalty = () => {
      let score = 0, dark = 0;
      for (let a = 0; a < size; a++) for (const line of [i => modules[a][i], i => modules[i][a]]) {
        let run = 1;
        for (let i = 1; i <= size; i++) {
          if (i < size && line(i) === line(i - 1)) run++;
          else { if (run >= 5) score += run - 2; run = 1; }
        }
      }
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        if (modules[y][x]) dark++;
        if (x + 1 < size && y + 1 < size && modules[y][x] === modules[y][x + 1] && modules[y][x] === modules[y + 1][x] && modules[y][x] === modules[y + 1][x + 1]) score += 3;
      }
      return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    };
    let best = 0, lowest = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(mask); format(mask);
      const score = penalty();
      if (score < lowest) { lowest = score; best = mask; }
      applyMask(mask);
    }
    applyMask(best); format(best);
    return {size, version, mask: best, modules};
  }

  function svg(text, doc) {
    const {size, modules} = encode(text), border = 4, total = size + border * 2, ns = 'http://www.w3.org/2000/svg';
    const element = doc.createElementNS(ns, 'svg');
    element.setAttribute('viewBox', '0 0 ' + total + ' ' + total);
    element.setAttribute('shape-rendering', 'crispEdges');
    element.setAttribute('role', 'img');
    const background = doc.createElementNS(ns, 'rect');
    background.setAttribute('width', String(total)); background.setAttribute('height', String(total)); background.setAttribute('fill', '#fff');
    const path = doc.createElementNS(ns, 'path');
    const parts = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (modules[y][x]) parts.push('M' + (x + border) + ' ' + (y + border) + 'h1v1h-1z');
    path.setAttribute('d', parts.join(''));
    path.setAttribute('fill', '#000');
    element.append(background, path);
    element.dataset.modules = String(size);
    return element;
  }
  const api = {encode, svg};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TDQR = api;
})(typeof window !== 'undefined' ? window : globalThis);
