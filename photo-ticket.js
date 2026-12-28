/* La photo d'un ticket : isoler le papier, aplatir l'éclairage, trouver la
 * pente des lignes, repérer le logo. Tout se passe dans le téléphone. */
(function () {
  "use strict";

  function newCanvas(w, h) { var c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function freeCanvas(c) { if (c) { c.width = 0; c.height = 0; } }

  function boxBlur(a, w, h, r) {
    var t = new Float32Array(a.length), out = new Float32Array(a.length), x, y, s, n;
    for (y = 0; y < h; y++) {
      s = 0; n = 0;
      for (x = 0; x < Math.min(r, w); x++) { s += a[y * w + x]; n++; }
      for (x = 0; x < w; x++) {
        if (x + r < w) { s += a[y * w + x + r]; n++; }
        if (x - r - 1 >= 0) { s -= a[y * w + x - r - 1]; n--; }
        t[y * w + x] = s / n;
      }
    }
    for (x = 0; x < w; x++) {
      s = 0; n = 0;
      for (y = 0; y < Math.min(r, h); y++) { s += t[y * w + x]; n++; }
      for (y = 0; y < h; y++) {
        if (y + r < h) { s += t[(y + r) * w + x]; n++; }
        if (y - r - 1 >= 0) { s -= t[(y - r - 1) * w + x]; n--; }
        out[y * w + x] = s / n;
      }
    }
    return out;
  }
  function extreme(a, w, h, r, max) {
    var t = new Float32Array(a.length), out = new Float32Array(a.length), x, y, k, v, q;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      v = a[y * w + x];
      for (k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { q = a[y * w + k]; if (max ? q > v : q < v) v = q; }
      t[y * w + x] = v;
    }
    for (x = 0; x < w; x++) for (y = 0; y < h; y++) {
      v = t[y * w + x];
      for (k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { q = t[k * w + x]; if (max ? q > v : q < v) v = q; }
      out[y * w + x] = v;
    }
    return out;
  }
  // Le seuil qui sépare le mieux le clair du foncé.
  function threshold(a) {
    var H = new Float64Array(256), i, s = 0, wb = 0, sb = 0, best = -1, th = 128;
    for (i = 0; i < a.length; i++) { H[a[i] | 0]++; s += a[i] | 0; }
    for (i = 0; i < 256; i++) {
      wb += H[i];
      if (!wb) continue;
      var wf = a.length - wb;
      if (!wf) break;
      sb += i * H[i];
      var d = sb / wb - (s - sb) / wf, v = wb * wf * d * d;
      if (v > best) { best = v; th = i; }
    }
    return th;
  }

  // Le papier : la plus grande zone claire et peu colorée de la photo.
  function findPaper(img, W, H) {
    var sc = 420 / Math.max(W, H), w = Math.max(1, Math.round(W * sc)), h = Math.max(1, Math.round(H * sc)), i;
    var c = newCanvas(w, h), x = c.getContext("2d", { willReadFrequently: true });
    x.imageSmoothingQuality = "high";
    x.drawImage(img, 0, 0, w, h);
    var d = x.getImageData(0, 0, w, h).data, m = new Float32Array(w * h);
    freeCanvas(c);
    for (i = 0; i < m.length; i++) m[i] = Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    m = extreme(extreme(m, w, h, 6, true), w, h, 6, false);
    var th = threshold(m), lab = new Int32Array(m.length), best = 0, bestN = 0, n = 0, st = [];
    function push(p) { if (m[p] > th && !lab[p]) { lab[p] = n; st.push(p); } }
    for (i = 0; i < m.length; i++) if (m[i] > th && !lab[i]) {
      n++;
      var cnt = 0;
      push(i);
      while (st.length) {
        var p = st.pop(), px = p % w;
        cnt++;
        if (px) push(p - 1);
        if (px < w - 1) push(p + 1);
        if (p >= w) push(p - w);
        if (p + w < m.length) push(p + w);
      }
      if (cnt > bestN) { bestN = cnt; best = n; }
    }
    var share = bestN / m.length, box = { x: 0, y: 0, w: W, h: H };
    if (share <= 0.1 || share >= 0.97) return { box: box, mask: null, cut: true };
    var L = new Int32Array(h), R = new Int32Array(h), top = 1e9, bot = -1, lef = 1e9, rig = -1;
    for (i = 0; i < h; i++) { L[i] = 1e9; R[i] = -1; }
    for (i = 0; i < m.length; i++) if (lab[i] === best) {
      var yy = i / w | 0, xx = i % w;
      if (xx < L[yy]) L[yy] = xx;
      if (xx > R[yy]) R[yy] = xx;
      top = Math.min(top, yy); bot = Math.max(bot, yy); lef = Math.min(lef, xx); rig = Math.max(rig, xx);
    }
    return { box: { x: lef / sc, y: top / sc, w: Math.min(W - lef / sc, (rig - lef + 1) / sc), h: Math.min(H - top / sc, (bot - top + 1) / sc) }, mask: { L: L, R: R, h: h, sc: sc }, cut: bot >= h - 2 };
  }

  // Gris, éclairage aplati, et tout ce qui dépasse du papier devient blanc.
  function flatten(img, paper, scale) {
    var box = paper.box, w = Math.round(box.w * scale), h = Math.round(box.h * scale);
    var c = newCanvas(w, h), ctx = c.getContext("2d", { willReadFrequently: true });
    w = c.width; h = c.height;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, box.x, box.y, box.w, box.h, 0, 0, w, h);
    var D = ctx.getImageData(0, 0, w, h).data, f = new Uint8ClampedArray(w * h), i, x, y;
    for (i = 0; i < f.length; i++) f[i] = D[i * 4] * 0.3 + D[i * 4 + 1] * 0.59 + D[i * 4 + 2] * 0.11;
    D = null;
    freeCanvas(c);
    var k = Math.max(1, Math.round(Math.max(w, h) / 500)), bw = Math.ceil(w / k), bh = Math.ceil(h / k), b = new Float32Array(bw * bh);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var q = (y / k | 0) * bw + (x / k | 0);
      if (f[y * w + x] > b[q]) b[q] = f[y * w + x];
    }
    b = boxBlur(extreme(extreme(b, bw, bh, 5, true), bw, bh, 5, false), bw, bh, 6);
    for (y = 0; y < h; y++) {
      var fy = Math.min(bh - 1.001, Math.max(0, y / k - 0.5)), iy = fy | 0, ay = fy - iy, dn = iy + 1 < bh ? bw : 0;
      for (x = 0; x < w; x++) {
        var fx = Math.min(bw - 1.001, Math.max(0, x / k - 0.5)), ix = fx | 0, ax = fx - ix, p = iy * bw + ix, r = ix + 1 < bw ? 1 : 0;
        var B = (b[p] * (1 - ax) + b[p + r] * ax) * (1 - ay) + (b[p + dn] * (1 - ax) + b[p + dn + r] * ax) * ay;
        f[y * w + x] = f[y * w + x] / Math.max(30, B) * 255;
      }
    }
    var M = paper.mask;
    if (M) for (y = 0; y < h; y++) {
      var my = Math.round((box.y + y / scale) * M.sc), l = 1e9, rr = -1;
      for (var t = -2; t <= 2; t++) {
        var z = my + t;
        if (z >= 0 && z < M.h && M.R[z] >= 0) { l = Math.min(l, M.L[z]); rr = Math.max(rr, M.R[z]); }
      }
      var from = ((l + 1) / M.sc - box.x) * scale, to = (rr / M.sc - box.x) * scale;
      for (x = 0; x < w; x++) if (x < from || x > to) f[y * w + x] = 255;
    }
    return { f: f, w: w, h: h };
  }

  // La hauteur des lettres : celle des taches noires les plus courantes.
  function letterHeight(P) {
    var f = P.f, w = P.w, h = P.h, on = new Uint8Array(f.length), i, hs = [], st = [];
    for (i = 0; i < f.length; i++) on[i] = f[i] < 165 ? 1 : 0;
    for (i = 0; i < on.length; i++) if (on[i] === 1) {
      var a = 1e9, b = -1, l = 1e9, r = -1, c = 0;
      st.push(i); on[i] = 2;
      while (st.length) {
        var p = st.pop(), y = p / w | 0, x = p % w;
        c++;
        if (y < a) a = y; if (y > b) b = y; if (x < l) l = x; if (x > r) r = x;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var X = x + dx, Y = y + dy;
          if (X >= 0 && Y >= 0 && X < w && Y < h && on[Y * w + X] === 1) { on[Y * w + X] = 2; st.push(Y * w + X); }
        }
      }
      var bh = b - a + 1, bw = r - l + 1;
      if (bh >= 6 && bh < h / 12 && bw < bh * 2.2 && bw > bh * 0.12 && c > 8) hs.push(bh);
    }
    hs.sort(function (p, q) { return p - q; });
    return hs.length > 40 ? hs[hs.length * 0.6 | 0] : 0;
  }

  // La pente des lignes : l'angle où les lignes de texte se détachent le mieux.
  function slope(P, side) {
    var pts = [], x, y, w = side ? P.h : P.w, h = side ? P.w : P.h, k = Math.max(1, Math.round(P.w / 500));
    for (y = 1; y < h - 1; y += k) for (x = 1; x < w - 1; x += k) if (P.f[side ? x * P.w + y : y * P.w + x] < 150) pts.push(x, y);
    if (pts.length < 400) return 0;
    function score(a) {
      var t = Math.tan(a * Math.PI / 180), N = new Float32Array(Math.ceil((h + w) / k) + 2), s = 0, i;
      for (i = 0; i < pts.length; i += 2) {
        var r = ((pts[i + 1] - pts[i] * t + w * 0.25) / k) | 0;
        if (r >= 0 && r < N.length) N[r]++;
      }
      for (i = 1; i < N.length; i++) { var d = N[i] - N[i - 1]; s += d * d; }
      return s;
    }
    var best = 0, bs = -1, a, s;
    for (a = -12; a <= 12; a += 0.5) { s = score(a); if (s > bs) { bs = s; best = a; } }
    var mid = best;
    for (a = mid - 0.4; a <= mid + 0.41; a += 0.1) { s = score(a); if (s > bs) { bs = s; best = a; } }
    return best;
  }

  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("image")); };
      img.src = url;
    });
  }

  // Tout ce qui se mesure une seule fois sur la photo.
  function measurePhoto(img) {
    var W = img.naturalWidth || img.width, H = img.naturalHeight || img.height, paper = findPaper(img, W, H), b = paper.box;
    var pre = Math.min(1, 1600 / Math.max(b.w, 1), Math.sqrt(4e6 / (b.w * b.h)));
    var P = flatten(img, paper, pre);
    return { img: img, paper: paper, pre: pre, letter: letterHeight(P), angle: slope(P, false), side: slope(P, true), turn: 0 };
  }

  /* ---------------------------------------------------------- le logo
   *
   * En haut du ticket, le logo se distingue du texte par sa taille. On le
   * découpe, on n'en garde que l'encre (quelques Ko), et une fiche du même
   * magasin permettra de le reconnaître sur le ticket suivant. */
  var LINE = 18;                // hauteur de lettre, en pixels, pour chercher le logo

  // Le ticket à plat et droit, en gris.
  function straight(m, turn) {
    var b = m.paper.box, sc = m.letter ? m.pre * LINE / m.letter : 700 / b.w;
    sc = Math.max(0.2, Math.min(3, sc, Math.sqrt(3e6 / (b.w * b.h))));
    var P = flatten(m.img, m.paper, sc), w = P.w, h = P.h, i;
    var c = newCanvas(w, h), x = c.getContext("2d"), id = x.createImageData(w, h);
    for (i = 0; i < P.f.length; i++) { id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = P.f[i]; id.data[i * 4 + 3] = 255; }
    x.putImageData(id, 0, 0);
    turn = turn || 0;
    var rad = (turn + (turn % 180 ? m.side : -m.angle)) * Math.PI / 180, co = Math.abs(Math.cos(rad)), si = Math.abs(Math.sin(rad));
    var o = newCanvas(Math.ceil(w * co + h * si), Math.ceil(h * co + w * si)), z = o.getContext("2d", { willReadFrequently: true });
    z.fillStyle = "#fff"; z.fillRect(0, 0, o.width, o.height);
    z.translate(o.width / 2, o.height / 2); z.rotate(rad); z.drawImage(c, -w / 2, -h / 2);
    var D = z.getImageData(0, 0, o.width, o.height).data, g = new Float32Array(o.width * o.height);
    for (i = 0; i < g.length; i++) g[i] = 255 - D[i * 4];
    var res = { g: g, w: o.width, h: o.height, L: m.letter ? m.letter / m.pre * sc : LINE };
    // L'ombre du bord n'est pas de l'encre : on oublie une fine bande tout autour du papier.
    var M = m.paper.mask, near = Math.round(res.L * 0.8), on;
    x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.fillStyle = "#000";
    for (i = 0; i < h; i++) {
      var my = Math.min(M ? M.h - 1 : 0, Math.max(0, Math.round((b.y + i / sc) * (M ? M.sc : 0))));
      if (!M) x.fillRect(0, i, w, 1);
      else if (M.R[my] >= 0) x.fillRect((M.L[my] / M.sc - b.x) * sc, i, (M.R[my] - M.L[my] + 1) / M.sc * sc, 1);
    }
    z.drawImage(c, -w / 2, -h / 2);
    D = z.getImageData(0, 0, o.width, o.height).data; on = new Float32Array(g.length);
    for (i = 0; i < g.length; i++) on[i] = D[i * 4] > 128 ? 0 : 1;
    on = boxBlur(on, o.width, o.height, near);
    for (i = 0; i < g.length; i++) { var X = i % o.width, Y = i / o.width | 0; if (on[i] < 0.995 || (M && (X < near || Y < near || X >= o.width - near))) { if (g[i] > 80) g[i] = -1; else g[i] = 0; } }
    freeCanvas(c); freeCanvas(o);
    return res;
  }

  // Les taches d'encre, avec les lettres d'un même mot soudées entre elles.
  function blots(on, w, h, rx, ry) {
    var d = new Uint8Array(w * h), x, y, k, last, i;
    for (y = 0; y < h; y++) { last = -1e9; for (x = 0; x < w; x++) { if (on[y * w + x]) { if (x - last <= rx) for (k = Math.max(0, last); k < x; k++) d[y * w + k] = 1; last = x; d[y * w + x] = 1; } } }
    for (x = 0; x < w; x++) { last = -1e9; for (y = 0; y < h; y++) { if (d[y * w + x]) { if (y - last <= ry && y - last > 1) for (k = Math.max(0, last); k < y; k++) d[k * w + x] = 1; last = y; } } }
    var out = [], st = [];
    for (i = 0; i < d.length; i++) if (d[i] === 1) {
      var o = { x0: 1e9, y0: 1e9, x1: -1, y1: -1, ink: 0 };
      st.push(i); d[i] = 2;
      while (st.length) {
        var p = st.pop(); y = p / w | 0; x = p % w;
        if (on[p]) { o.ink++; if (x < o.x0) o.x0 = x; if (x > o.x1) o.x1 = x; if (y < o.y0) o.y0 = y; if (y > o.y1) o.y1 = y; }
        if (x && d[p - 1] === 1) { d[p - 1] = 2; st.push(p - 1); }
        if (x < w - 1 && d[p + 1] === 1) { d[p + 1] = 2; st.push(p + 1); }
        if (y && d[p - w] === 1) { d[p - w] = 2; st.push(p - w); }
        if (y < h - 1 && d[p + w] === 1) { d[p + w] = 2; st.push(p + w); }
      }
      if (o.ink > 12) { o.w = o.x1 - o.x0 + 1; o.h = o.y1 - o.y0 + 1; out.push(o); }
    }
    return out;
  }

  // Un code-barres : beaucoup de traits, tous pareils du haut en bas. Un QR : des
  // changements serrés dans les deux sens.
  function isCode(on, w, b) {
    var i, j, tx = 0, ty = 0, eq, t, rows = 9, same = 0, pairs = 0, busy = 0;
    for (j = 1; j <= rows; j++) {
      var y = Math.round(b.y0 + b.h * j / (rows + 1)), x = Math.round(b.x0 + b.w * j / (rows + 1));
      var above = Math.round(b.y0 + b.h * (j - 1) / (rows + 1));
      for (i = b.x0 + 1, t = 0, eq = 0; i <= b.x1; i++) { if (on[y * w + i] !== on[y * w + i - 1]) t++; if (on[y * w + i] === on[above * w + i]) eq++; }
      tx += t;
      if (t >= 7) busy++;
      if (j > 1 && t >= 24 && eq / b.w > 0.9 && ++pairs >= 3) return true;
      var mid = Math.round(b.y0 + b.h / 2);
      for (i = b.x0, eq = 0; i <= b.x1; i++) if (on[y * w + i] === on[mid * w + i]) eq++;
      if (t >= 7 && eq / b.w > 0.88) same++;
      for (i = b.y0 + 1, t = 0; i <= b.y1; i++) if (on[i * w + x] !== on[(i - 1) * w + x]) t++;
      ty += t;
      if (t >= 7) busy++;
    }
    if (same >= rows - 1) return true;
    // Les barres peuvent n'occuper qu'une partie du morceau, avec des chiffres autour.
    for (y = b.y0 + 6, pairs = 0; y <= b.y1; y += 6) {
      for (i = b.x0 + 1, t = 0, eq = 0; i <= b.x1; i++) { if (on[y * w + i] !== on[y * w + i - 1]) t++; if (on[y * w + i] === on[(y - 6) * w + i]) eq++; }
      pairs = t >= 30 && eq / b.w > 0.86 ? pairs + 1 : 0;
      if (pairs >= 7) return true;
    }
    tx /= rows; ty /= rows;
    return b.w / b.h > 0.85 && b.w / b.h < 1.18 && tx >= 7 && ty >= 7 && busy >= 14;
  }

  // De vraies grandes lettres ou un dessin, pas des lignes de texte serrées, ni un
  // pli du papier, ni une bande unie.
  function drawn(on, w, b, L, raw) {
    var sub = new Uint8Array(b.w * b.h), i, j, tall = 0, thin = 0, cols = 0, rich = 0, solid = false, chars = 0;
    for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) sub[j * b.w + i] = on[(b.y0 + j) * w + b.x0 + i];
    if (b.ink / (b.w * b.h) > 0.9) return false;
    blots(sub, b.w, b.h, 1, 1).forEach(function (o) { if (o.h >= (raw ? 2.2 : 1.3) * L) tall += o.ink; if (o.ink > 0.5 * b.ink && o.ink > 0.9 * o.w * o.h) solid = true; });
    if (tall < (raw ? 0.7 : 0.4) * b.ink || solid) return false;
    // Un logo pâle est fait de points ; s'il y a dessous des lettres nettes, c'était du texte.
    if (raw) {
      for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) sub[j * b.w + i] = raw[(b.y0 + j) * w + b.x0 + i];
      blots(sub, b.w, b.h, 1, 1).forEach(function (o) { if (o.h > 0.6 * L && o.h < 1.5 * L && o.w < 2 * L) chars++; });
      if (chars >= 3) return false;
      for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) sub[j * b.w + i] = on[(b.y0 + j) * w + b.x0 + i];
    }
    // Trois lignes serrées ou plus, chacune de la hauteur du texte : un paragraphe.
    if (b.ink < 0.5 * b.w * b.h) {
      var row = new Float32Array(b.h), bands = 0, up = 0, low = 0;
      for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) row[j] += sub[j * b.w + i];
      row = boxBlur(row, 1, b.h, Math.max(1, Math.round(L * 0.1)));
      for (j = 0; j < b.h; j++) {
        if (!up) { low = Math.min(low, row[j]); if (row[j] > low * 1.5 + b.w * 0.05) { up = row[j]; bands++; } }
        else { up = Math.max(up, row[j]); if (row[j] < up * 0.6) { up = 0; low = row[j]; } }
      }
      if (bands >= 3 && b.h / bands < 1.5 * L) return false;
    }
    for (i = 0; i < b.w; i++) {
      var runs = 0, ink = 0;
      for (j = 0; j < b.h; j++) if (sub[j * b.w + i]) { ink++; if (!j || !sub[(j - 1) * b.w + i]) runs++; }
      if (runs > 1) rich++;
      if (ink) { cols++; if (runs === 1 && ink < 0.4 * b.h) thin++; }
    }
    return thin < 0.8 * cols && rich > 0.15 * cols;
  }

  function findLogo(s, pale, skip) {
    var w = s.w, h = s.h, L = s.L, raw = null, g = boxBlur(s.g.map(function (v) { return v < 0 ? 0 : v; }), w, h, pale ? Math.round(L * 0.17) : 1), on = new Uint8Array(g.length), i;
    for (i = 0; i < g.length; i++) on[i] = s.g[i] >= 0 && g[i] > (pale ? 48 : 80) ? 1 : 0;
    if (pale) { raw = new Uint8Array(g.length); g = boxBlur(s.g, w, h, 1); for (i = 0; i < g.length; i++) raw[i] = s.g[i] >= 0 && g[i] > 80 ? 1 : 0; }
    var all = blots(on, w, h, Math.round(L * 0.9), Math.round(L * 0.25)), top = 1e9;
    all.forEach(function (b) { if (b.h > L * 0.5 && b.w > L * 1.5 && b.y0 < top && b.x0 > 2 && b.x1 < w - 3) top = b.y0; });
    // Une tache qui continue dans la bande du bord est une ombre, une déchirure ou un logo coupé.
    function edge(b) {
      if (b.edge == null) {
        var n = 0, x, y;
        for (y = Math.max(1, b.y0); y <= Math.min(h - 2, b.y1); y++) for (x = Math.max(1, b.x0); x <= Math.min(w - 2, b.x1); x++) if (on[y * w + x] && (s.g[y * w + x - 1] < 0 || s.g[y * w + x + 1] < 0 || s.g[(y - 1) * w + x] < 0 || s.g[(y + 1) * w + x] < 0)) n++;
        b.edge = n > 3 || b.x0 <= 2 || b.x1 >= w - 3 || b.y0 <= 1;
      }
      return b.edge;
    }
    var big = all.filter(function (b) {
      return b.h >= 1.5 * L && Math.max(b.w, b.h) >= 2.6 * L && b.w >= 1.9 * L && b.h < 22 * L && b.h < 3 * b.w && b.y0 < Math.min(top + 11 * L, h * 0.45) && !edge(b) && b.ink / (b.w * b.h) > 0.09 && !isCode(on, w, b) && drawn(on, w, b, L, raw);
    });
    if (!big.length) return null;
    function score(b) { return Math.sqrt(b.h * Math.min(b.w, 12 * L)) * (1 - 0.6 * (b.y0 - top) / (14 * L)); }
    big.sort(function (a, b) { return score(b) - score(a); });
    big = big.slice(skip || 0);
    if (!big.length) return null;
    var box = { x0: big[0].x0, y0: big[0].y0, x1: big[0].x1, y1: big[0].y1 }, grew = true;
    // Un logo en plusieurs morceaux : ce qui est aussi grand, ou à la même hauteur, juste à côté.
    while (grew) {
      grew = false;
      all.forEach(function (b) {
        if (b.used || edge(b) || (b.x0 >= box.x0 && b.x1 <= box.x1 && b.y0 >= box.y0 && b.y1 <= box.y1)) return;
        var dx = Math.max(b.x0 - box.x1, box.x0 - b.x1, 0), dy = Math.max(b.y0 - box.y1, box.y0 - b.y1, 0), H = box.y1 - box.y0;
        var beside = Math.min(b.y1, box.y1) - Math.max(b.y0, box.y0) > 0.6 * b.h && b.h > 0.35 * H && dx < 2.2 * L;
        var stacked = big.indexOf(b) !== -1 && dy < 1.1 * L && dx === 0;
        if ((beside || stacked) && !isCode(on, w, b)) {
          b.used = grew = true;
          box = { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) };
        }
      });
    }
    box.w = box.x1 - box.x0 + 1; box.h = box.y1 - box.y0 + 1;
    return box;
  }

  // L'encre seule, en transparence : le logo prend la couleur du thème, clair ou sombre.
  function cutLogo(s, b) {
    var k = Math.min(1, 176 / b.w, 112 / b.h), c = newCanvas(b.w, b.h), x = c.getContext("2d"), id = x.createImageData(b.w, b.h), i, j, hi = [], v;
    for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) hi.push(s.g[(b.y0 + j) * s.w + b.x0 + i]);
    var srt = hi.filter(function (q) { return q > 80; }).sort(function (p, q) { return p - q; }), full = Math.max(110, srt[srt.length * 0.6 | 0] || 200);
    for (i = 0; i < hi.length; i++) { v = (hi[i] - full * 0.3) / (full * 0.55); id.data[i * 4 + 3] = Math.max(0, Math.min(1, v)) * 255; }
    x.putImageData(id, 0, 0);
    var o = newCanvas(b.w * k, b.h * k), z = o.getContext("2d");
    z.imageSmoothingQuality = "high"; z.drawImage(c, 0, 0, o.width, o.height);
    // Huit niveaux suffisent, et l'image pèse trois fois moins.
    var D = z.getImageData(0, 0, o.width, o.height);
    for (i = 0; i < D.data.length; i += 4) { D.data[i] = D.data[i + 1] = D.data[i + 2] = 255; D.data[i + 3] = Math.round(D.data[i + 3] / 36.43) * 36.43; }
    z.putImageData(D, 0, 0);
    var url = o.toDataURL("image/png");
    freeCanvas(c); freeCanvas(o);
    return url;
  }

  // Le même morceau en noir sur blanc, à pleine taille, pour en lire les lettres.
  function viewLogo(s, b) {
    var pad = Math.round(s.L), c = newCanvas(b.w + 2 * pad, b.h + 2 * pad), x = c.getContext("2d"), id = x.createImageData(b.w, b.h), i, j, sum = 0;
    for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) sum += Math.max(0, s.g[(b.y0 + j) * s.w + b.x0 + i]);
    var full = sum / (b.w * b.h) > 118;
    for (j = 0; j < b.h; j++) for (i = 0; i < b.w; i++) {
      var v = Math.max(0, s.g[(b.y0 + j) * s.w + b.x0 + i]), k = (j * b.w + i) * 4;
      id.data[k] = id.data[k + 1] = id.data[k + 2] = full ? v : 255 - v; id.data[k + 3] = 255;
    }
    x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
    x.putImageData(id, pad, pad);
    return { canvas: c, full: full, line: !full && b.h < 3.2 * s.L && b.w > 2.5 * b.h, inside: insideLogo(s, b) };
  }

  /* Un nom écrit en blanc dans une forme pleine (une pastille, un bandeau) : on
     garde les lignes où l'encre alterne avec le blanc, et on les retourne. */
  function insideLogo(s, b) {
    var i, j, at = function (x, y) { return Math.max(0, s.g[(b.y0 + y) * s.w + b.x0 + x]); }, rows = [], best = null, cur = null;
    for (j = 0; j < b.h; j++) {
      var n = 0, on = false, dark = 0;
      for (i = 0; i < b.w; i++) { var v = at(i, j); if (v > 60) dark++; if (on ? v < 60 : v > 100) { on = !on; n++; } }
      rows.push(n >= 6 && dark > 0.25 * b.w && dark < 0.92 * b.w);
    }
    for (j = 0; j <= b.h; j++) {
      if (rows[j] || cur && (rows[j + 1] || rows[j + 2])) { if (!cur) cur = { y0: j }; cur.y1 = j; }
      else if (cur) { if (!best || cur.y1 - cur.y0 > best.y1 - best.y0) best = cur; cur = null; }
    }
    if (!best || best.y1 - best.y0 < 0.6 * s.L) return null;
    var m = Math.round((best.y1 - best.y0) * 0.12), y0 = Math.max(0, best.y0 - m), y1 = Math.min(b.h - 1, best.y1 + m), h = y1 - y0 + 1;
    // Le fond de la forme, pour que les bords clairs hors de la forme ne passent pas pour des lettres.
    var pad = Math.round(h * 0.5), c = newCanvas(b.w + 2 * pad, h + 2 * pad), x = c.getContext("2d"), id = x.createImageData(b.w, h);
    for (j = 0; j < h; j++) {
      var l = 0, e = b.w - 1;
      while (l < b.w && at(l, y0 + j) < 80) l++;
      while (e > l && at(e, y0 + j) < 80) e--;
      for (i = 0; i < b.w; i++) { var k = (j * b.w + i) * 4, q = i < l || i > e ? 255 : Math.min(255, at(i, y0 + j) * 1.5); id.data[k] = id.data[k + 1] = id.data[k + 2] = q; id.data[k + 3] = 255; }
    }
    x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
    x.putImageData(id, pad, pad);
    return c;
  }

  // « skip » : le premier morceau n'était pas un logo (le titre « FACTURE », une carte bancaire), on prend le suivant.
  function logoOf(blob, turn, skip) {
    return loadImage(blob).then(function (img) {
      var m = measurePhoto(img), b = m.paper.box;
      if (!turn && b.w > b.h * 1.25) return null;   // ticket en travers : on ne sait pas où est le haut
      var s = straight(m, turn), box = findLogo(s, false, skip) || !skip && findLogo(s, true);
      return box ? { url: cutLogo(s, box), view: viewLogo(s, box), box: box, L: s.L, w: s.w, h: s.h } : null;
    });
  }


  /* L'empreinte d'un logo : son encre ramenée à un carré de 48 points. Deux
   * photos du même logo se superposent presque ; deux logos différents, non. */
  var SIDE = 48;
  function logoPrint(url) {
    return new Promise(function (resolve) {
      var im = new Image();
      im.onerror = function () { resolve(null); };
      im.onload = function () {
        var w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
        if (!w || !h) return resolve(null);
        var c = newCanvas(w, h), x = c.getContext("2d", { willReadFrequently: true });
        x.drawImage(im, 0, 0);
        var D = x.getImageData(0, 0, w, h).data, a = new Float32Array(w * h), i, j, cx = new Float32Array(w), cy = new Float32Array(h), all = 0;
        freeCanvas(c);
        for (i = 0; i < a.length; i++) { a[i] = D[i * 4 + 3] / 255; cx[i % w] += a[i]; cy[i / w | 0] += a[i]; all += a[i]; }
        if (!all) return resolve(null);
        // Les bords à 1 % de l'encre : un grain isolé ne décale pas le cadre.
        function ends(t) { var s = 0, p = 0, q = t.length - 1; while (p < q && (s += t[p]) < all * 0.01) p++; s = 0; while (q > p && (s += t[q]) < all * 0.01) q--; return [p, q + 1]; }
        var X = ends(cx), Y = ends(cy), W = X[1] - X[0], H = Y[1] - Y[0], v = new Float32Array(SIDE * SIDE), n = new Float32Array(SIDE * SIDE);
        // Chaque point est la moyenne de sa case, ou la valeur la plus proche si l'image est petite.
        for (j = 0; j < SIDE; j++) for (i = 0; i < SIDE; i++) {
          var x0 = X[0] + W * i / SIDE, x1 = Math.max(x0 + 1, X[0] + W * (i + 1) / SIDE), y0 = Y[0] + H * j / SIDE, y1 = Math.max(y0 + 1, Y[0] + H * (j + 1) / SIDE);
          for (var y = y0 | 0; y < y1 && y < h; y++) for (var z = x0 | 0; z < x1 && z < w; z++) { v[j * SIDE + i] += a[y * w + z]; n[j * SIDE + i]++; }
        }
        for (i = 0; i < v.length; i++) v[i] /= n[i] || 1;
        resolve({ ratio: W / H, v: boxBlur(v, SIDE, SIDE, 1) });
      };
      im.src = url;
    });
  }
  // Ressemblance de 0 à 1, en essayant de petits décalages.
  function logoLike(p, q) {
    if (!p || !q || Math.abs(Math.log(p.ratio / q.ratio)) > 0.3) return 0;
    var best = 0, sx, sy, dx, dy, i, j, M = 3;
    for (sx = -1; sx <= 1; sx++) for (sy = -1; sy <= 1; sy++) for (dy = -2; dy <= 2; dy++) for (dx = -2; dx <= 2; dx++) {
      var a = 0, b = 0, aa = 0, bb = 0, ab = 0, n = 0, kx = 1 + sx * 0.05, ky = 1 + sy * 0.06;
      for (j = M; j < SIDE - M; j++) {
        var J = Math.round((j - SIDE / 2) * ky + SIDE / 2) + dy;
        if (J < 0 || J >= SIDE) continue;
        for (i = M; i < SIDE - M; i++) {
          var I = Math.round((i - SIDE / 2) * kx + SIDE / 2) + dx;
          if (I < 0 || I >= SIDE) continue;
          var u = p.v[j * SIDE + i], t = q.v[J * SIDE + I];
          a += u; b += t; aa += u * u; bb += t * t; ab += u * t; n++;
        }
      }
      var r = (ab - a * b / n) / Math.sqrt(Math.max(1e-6, aa - a * a / n) * Math.max(1e-6, bb - b * b / n));
      if (r > best) best = r;
    }
    return best;
  }

  window.__lapsePhotoKit = { newCanvas: newCanvas, freeCanvas: freeCanvas, boxBlur: boxBlur, flatten: flatten, loadImage: loadImage, measurePhoto: measurePhoto };
  window.__lapseLogo = { of: logoOf, print: logoPrint, like: logoLike };
})();
