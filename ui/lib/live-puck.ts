/**
 * Puck on Home, alive: his eyes follow the pointer, his body leans after them, he blinks, and he hops when clicked.
 * Amp's app draws Puck in WebGL from per-avatar 3D assets that only ampcode.com may load (docs/intent-and-direction.md,
 * Puck), so Cue animates the flat avatar image instead. It finds the eyes in the picture and moves the real pupils.
 * The gaze timing follows Amp's own: it eases toward the pointer, wanders when the pointer is still, and snaps without
 * blinks, wandering, body motion or hop when the reader prefers reduced motion. Loaded on demand, so Home's first paint is
 * unchanged.
 */

import { SHUT, type MouthShape } from './mouth.ts';

export type Eye = { x: number; y: number; r: number; iris: { x: number; y: number; r: number }; sclera: string; lid: string };

/** An eye's colours as `r g b`, so a drawing can add an alpha. */
const channels = (c: number[]) => c.map(Math.round).join(' ');

/**
 * The two eyes in an avatar's pixels, in image pixels, or null when the picture has no clear pair. An eye is a round,
 * bright, low-colour patch with a dark iris inside it, in the upper part of the figure; the pair sits side by side.
 */
export function findEyes(px: Uint8ClampedArray, w: number, h: number): [Eye, Eye] | null {
  const W = Math.min(160, w), s = W / w, H = Math.round(h * s);
  // A box-averaged copy at analysis size: luminance, saturation, opacity.
  const L = new Float32Array(W * H), S = new Float32Array(W * H), A = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let yy = Math.floor(y / s); yy < Math.min(h, Math.floor((y + 1) / s)); yy++)
      for (let xx = Math.floor(x / s); xx < Math.min(w, Math.floor((x + 1) / s)); xx++) {
        const i = (yy * w + xx) * 4; r += px[i]; g += px[i + 1]; b += px[i + 2]; a += px[i + 3]; n++;
      }
    if (!n) continue;
    r /= n; g /= n; b /= n; a /= n;
    const k = y * W + x, mx = Math.max(r, g, b);
    L[k] = 0.299 * r + 0.587 * g + 0.114 * b; S[k] = mx ? (mx - Math.min(r, g, b)) / mx : 0; A[k] = a > 200 ? 1 : 0;
  }
  const body = [...L.filter((_, k) => A[k])].sort((a, b) => a - b);
  if (body.length < W * H * 0.1) return null;
  const bright = Math.max(150, body[Math.floor(body.length / 2)] + 45);
  const isBright = (k: number) => A[k] === 1 && L[k] > bright && S[k] < 0.4;
  // Connected bright patches in the top 70%.
  const seen = new Uint8Array(W * H), blobs: { x0: number; x1: number; y0: number; y1: number; n: number }[] = [];
  for (let k0 = 0; k0 < W * Math.floor(H * 0.7); k0++) {
    if (seen[k0] || !isBright(k0)) continue;
    const b = { x0: W, x1: 0, y0: H, y1: 0, n: 0 }, stack = [k0];
    seen[k0] = 1;
    while (stack.length) {
      const k = stack.pop()!, x = k % W, y = (k - x) / W;
      b.n++; b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const n = ny * W + nx;
        if (nx >= 0 && nx < W && ny >= 0 && ny < H * 0.7 && !seen[n] && isBright(n)) { seen[n] = 1; stack.push(n); }
      }
    }
    blobs.push(b);
  }
  const eyes = blobs.map((b) => {
    const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1, r = (bw + bh) / 4;
    return { ...b, cx: (b.x0 + b.x1 + 1) / 2, cy: (b.y0 + b.y1 + 1) / 2, r, round: bw / bh };
  }).filter((e) => e.r > W * 0.025 && e.r < W * 0.13 && e.round > 0.6 && e.round < 1.65 && e.n / (Math.PI * e.r * e.r) > 0.3);
  let best: [typeof eyes[0], typeof eyes[0]] | null = null, score = 0;
  for (const a of eyes) for (const b of eyes) {
    if (a.cx >= b.cx) continue;
    const dx = b.cx - a.cx, big = Math.max(a.r, b.r);
    // Level, side by side, and either side of the figure's middle, as every Puck's are.
    if (Math.abs(a.cy - b.cy) > big * 0.6 || Math.abs((a.cx + b.cx) / 2 - W / 2) > W * 0.11 || Math.max(a.r, b.r) / Math.min(a.r, b.r) > 1.6 || dx < 2.2 * big || dx > W * 0.6) continue;
    if (a.n + b.n > score) { score = a.n + b.n; best = [a, b]; }
  }
  if (!best) return null;
  const mean = (pick: (x: number, y: number) => boolean, x0: number, y0: number, x1: number, y1: number) => {
    const c = [0, 0, 0, 0];
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y1); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x++) {
      const i = (y * w + x) * 4;
      if (px[i + 3] > 200 && pick(x, y)) { c[0] += px[i]; c[1] += px[i + 1]; c[2] += px[i + 2]; c[3]++; }
    }
    return c[3] ? [c[0] / c[3], c[1] / c[3], c[2] / c[3]] : null;
  };
  // The iris: the dark pixels inside an eye's circle.
  const irisIn = (cx: number, cy: number, r: number) => {
    let n = 0, ix = 0, iy = 0;
    for (let yy = Math.floor(cy - r); yy <= cy + r; yy++) for (let xx = Math.floor(cx - r); xx <= cx + r; xx++) {
      const k = yy * W + xx;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H || Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy) > r * 0.9 || !A[k] || L[k] > bright - 25) continue;
      n++; ix += xx + 0.5; iy += yy + 0.5;
    }
    return n ? { x: ix / n, y: iy / n, r: Math.sqrt(n / Math.PI) } : null;
  };
  // Both eyes are the same size in Puck's art. A bright patch that runs into a highlight is too big; the smaller one holds.
  const rr = Math.max(best[0].r, best[1].r) / Math.min(best[0].r, best[1].r) > 1.2 ? Math.min(best[0].r, best[1].r) : 0;
  const out = best.map((e) => {
    let cx = e.cx, cy = e.cy, er = rr || e.r, ir = irisIn(cx, cy, er);
    // A centre far from its iris came from a merged patch: the eye sits around the iris instead.
    if (ir && Math.hypot(ir.x - cx, ir.y - cy) > er * 0.4) { cx = ir.x; cy = ir.y; ir = irisIn(cx, cy, er); }
    if (!ir || ir.r < er * 0.28 || ir.r > er * 0.75 || Math.hypot(ir.x - cx, ir.y - cy) + ir.r > er * 1.05) return null;
    const x = cx / s, y = cy / s, r = er / s;
    const iris = { x: ir.x / s, y: ir.y / s, r: Math.min(0.72 * r, (ir.r / s) * 1.05) };
    const lum = (cx: number, cy: number) => { const i = (Math.round(cy) * w + Math.round(cx)) * 4; return 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; };
    const sclera = mean((cx, cy) => Math.hypot(cx - x, cy - y) < r * 0.85 && Math.hypot(cx - iris.x, cy - iris.y) > iris.r * 1.2 && lum(cx, cy) > bright, x - r, y - r, x + r, y + r);
    const lid = mean((cx, cy) => { const d = Math.hypot(cx - x, cy - y); return d > r * 1.25 && d < r * 1.6 && cy < y - r * 0.8; }, x - r * 1.6, y - r * 1.6, x + r * 1.6, y);
    return sclera && lid ? { x, y, r, iris, sclera: channels(sclera), lid: channels(lid) } : null;
  });
  return out[0] && out[1] && Math.max(out[0].iris.r, out[1].iris.r) / Math.min(out[0].iris.r, out[1].iris.r) < 1.45 ? [out[0], out[1]] : null;
}

/**
 * Where his mouth is, in image pixels: the painted crease under the nose, found as the row band darker than the skin
 * just above and below it (a slice of tomato under a burger bun is dark, but not a dip). `w` is the crease's half
 * width, so the opening fits his face. `d` is the distance between the eyes. Amp's 3D Puck opens a real mouth while
 * he talks; a picture has none, so Talk mode draws its opening here.
 */
export function findMouth(px: Uint8ClampedArray, w: number, eyes: [Eye, Eye]): { x: number; y: number; d: number; w: number; sag: number } | null {
  const cx = (eyes[0].x + eyes[1].x) / 2, ey = (eyes[0].y + eyes[1].y) / 2, d = Math.abs(eyes[1].x - eyes[0].x);
  const h = px.length / 4 / w;
  const lum = (x: number, y: number) => {
    if (x < 0 || x >= w) return NaN;
    const i = (Math.round(y) * w + Math.round(x)) * 4;
    return px[i + 3] < 200 ? NaN : 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  };
  const row = (y: number, half = d * 0.25) => {
    if (y < 0 || y >= h) return NaN;
    let sum = 0, n = 0;
    for (let x = Math.max(0, cx - half); x <= Math.min(w - 1, cx + half); x++) { const l = lum(x, y); if (l === l) { sum += l; n++; } }
    return n > half ? sum / n : NaN;
  };
  const gap = Math.max(2, d * 0.06);
  let best = { y: 0, dip: 0 };
  for (let y = Math.round(ey + d * 0.4); y <= ey + d * 0.8; y++) {
    const here = row(y), dip = Math.min(row(y - gap), row(y + gap)) - here;
    if (dip > best.dip) best = { y, dip };
  }
  // No crease below the eyes (a transparent or unusual avatar): no mouth, and Talk mode keeps the bigger bounce.
  if (best.dip < 8) return null;
  // The crease's ends: where the row stops being darker than the skin above it.
  const edge = (dir: number) => {
    let x = cx;
    for (let step = 0; step < d; step++) {
      const nx = x + dir, a = lum(nx, best.y - gap), m = Math.min(lum(nx, best.y), lum(nx, best.y - 1), lum(nx, best.y + 1));
      if (!(a - m > best.dip * 0.35)) break;
      x = nx;
    }
    return Math.abs(x - cx);
  };
  const half = Math.min(d * 0.6, Math.max(d * 0.22, (edge(-1) + edge(1)) / 2));
  // How the crease bends: the darkest row near each end, against the middle (a frown's ends sit lower).
  const corner = (dir: number) => {
    const x = cx + dir * half * 0.85;
    let at = best.y, low = Infinity;
    for (let y = Math.round(best.y - d * 0.12); y <= best.y + d * 0.12; y++) {
      if (y < 1 || y >= h - 1) continue;
      const l = (lum(x - 1, y) + lum(x, y) + lum(x + 1, y)) / 3;
      if (l < low) { low = l; at = y; }
    }
    return at;
  };
  const sag = Math.max(-half * 0.4, Math.min(half * 0.4, (corner(-1) + corner(1)) / 2 - best.y));
  return { x: cx, y: best.y, d, w: half, sag };
}

const rgb = (c: string) => c.split(' ').map(Number);
const tone = (c: number[], k: number, a = 1) => `rgb(${c.map(v => Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)).join(' ')} / ${a})`;

/** Starts Puck. `figure` leans, `body` breathes and hops, `canvas` covers `img` and draws the moving eyes. With
 *  `mouth` (ui/lib/mouth.ts), lips drawn over his painted mouth open, spread, round and press with his voice. */
export function startLivePuck(figure: HTMLElement, body: HTMLElement, img: HTMLImageElement, canvas: HTMLCanvasElement,
  opts: { mouth?: () => MouthShape; gaze?: () => { x: number; y: number } | null } = {}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let eyes: [Eye, Eye] | null = null;
  let lips: ReturnType<typeof findMouth> | null = null;
  try {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    eyes = findEyes(px, c.width, c.height);
    if (eyes && opts.mouth) lips = findMouth(px, c.width, eyes);
  } catch {
    // An image from another origin cannot be read: Puck still leans and hops, with the eyes as painted.
  }
  figure.dataset.eyes = eyes ? 'found' : 'none';
  if (opts.mouth) figure.dataset.mouth = lips ? 'found' : 'none';
  const ctx = canvas.getContext('2d')!;
  let gaze = { x: 0, y: 0 }, target = { x: 0, y: 0 }, lean = { x: 0, y: 0 };
  let blinkAt: number | null = null, seenAt = 0, last: number | null = null, frame = 0, drawn = false;
  const timers = { blink: 0, wander: 0, hop: 0 };

  const eyeCenter = () => {
    const b = img.getBoundingClientRect(), k = b.width / img.naturalWidth;
    return eyes ? { x: b.left + ((eyes[0].x + eyes[1].x) / 2) * k, y: b.top + ((eyes[0].y + eyes[1].y) / 2) * k, w: b.width } : { x: b.left + b.width / 2, y: b.top + b.height * 0.35, w: b.width };
  };
  // Home stays mounted, hidden, behind other views: there he does nothing, and reads no layout on pointer moves.
  let visible = true;
  const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && opts.mouth) wake(); });
  const wake = () => { if (visible) frame ||= requestAnimationFrame(step); };
  const follow = (e: PointerEvent) => {
    if (!visible) return;
    const c = eyeCenter(), dx = e.clientX - c.x, dy = e.clientY - c.y, d = Math.hypot(dx, dy), a = Math.min(1, d / Math.max(160, c.w * 1.5));
    target = d < 1 ? { x: 0, y: 0 } : { x: (dx / d) * a, y: (dy / d) * a };
    seenAt = performance.now();
    wake();
  };
  const blink = () => (timers.blink = window.setTimeout(() => { blinkAt = performance.now(); wake(); blink(); }, 2500 + Math.random() * 3500));
  const wander = () => (timers.wander = window.setTimeout(() => {
    if (performance.now() - seenAt > 3000) { target = Math.random() < 0.4 ? { x: 0, y: 0 } : { x: (Math.random() - 0.5) * 1.2, y: (Math.random() - 0.5) * 0.6 }; wake(); }
    wander();
  }, 1500 + Math.random() * 2500));

  /** Strokes a path softly: the path is drawn far off the canvas and only its blurred shadow lands in place, which
   *  works where the canvas has no blur filter (WebKit). */
  function soft(path: (dx: number) => void, width: number, color: string, blur: number, k: number) {
    const off = img.naturalWidth + 1000; // past the image's right edge, whatever its size
    ctx.save();
    ctx.shadowColor = color; ctx.shadowBlur = blur * k; ctx.shadowOffsetX = off * k;
    ctx.strokeStyle = '#000'; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); path(-off); ctx.stroke();
    ctx.restore();
  }

  function lipsAt(m: MouthShape, k: number) {
    const { x, y, w: half, sag } = lips!, skin = rgb(eyes![0].lid);
    const spread = Math.max(0, m.wide), round = Math.max(0, -m.wide);
    const hw = half * (1 + 0.18 * spread - 0.38 * round + 0.05 * m.press) * (1 - 0.08 * m.open * (1 - spread));
    const up = half * 0.16 * m.open * (1 + 0.7 * round), down = half * 0.62 * m.open * (1 - 0.4 * spread + 0.15 * round);
    const lip = half * 0.03 * (1 - 0.5 * m.press);
    const n = 24, upper: [number, number][] = [], lower: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const t = -1 + (2 * i) / n, px = x + t * hw, bulge = 1 - t * t;
      const base = y + sag * ((px - x) / half) ** 2;
      upper.push([px, base - (lip + up) * bulge ** 0.75]);
      lower.push([px, base + (lip + down) * bulge ** 0.6]);
    }
    const line = (pts: [number, number][], dx = 0, dy = (_: number) => 0) => pts.forEach(([px, py], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, px + dx, py + dy(i)));
    const crease = (dx: number) => { for (let i = 0; i <= n; i++) { const px = x + (-1.1 + (2.2 * i) / n) * half; (i ? ctx.lineTo : ctx.moveTo).call(ctx, px + dx, y + sag * ((px - x) / half) ** 2); } };
    const gap = 2 * lip + up + down, g = Math.min(1, gap / (half * 0.5));
    ctx.save();
    ctx.globalAlpha = Math.min(1, Math.max(m.open / 0.08, m.press));
    // The painted crease goes under the skin, so only the drawn lips show.
    soft(crease, half * 0.12, tone(skin, 0.04, Math.min(1, 4 * g + m.press)), half * 0.06, k);
    if (m.open > 0.02) {
      // The lower lip catches light; the upper one shades the opening.
      soft((dx) => line(lower, dx, (i) => (half * 0.05 + half * 0.04 * g) * Math.sin((Math.PI * i) / n) ** 0.6), half * (0.07 + 0.03 * g), tone(skin, 0.45, 0.45 - 0.08 * g), half * 0.035, k);
      soft((dx) => line(upper, dx, () => -half * (0.025 + 0.02 * g)), half * (0.05 + 0.05 * g), tone(skin, -0.75, 0.3 + 0.2 * g), half * 0.04, k);
      ctx.beginPath(); line(upper); line([...lower].reverse()); ctx.closePath();
      const top = Math.min(...upper.map(p => p[1])), bottom = Math.max(...lower.map(p => p[1]));
      const inside = ctx.createLinearGradient(0, top, 0, bottom);
      inside.addColorStop(0, tone(skin, -0.62 - 0.15 * g)); inside.addColorStop(0.65, tone(skin, -0.7 - 0.1 * g)); inside.addColorStop(1, tone(skin, -0.42 - 0.1 * g));
      ctx.fillStyle = inside; ctx.fill();
      ctx.strokeStyle = tone(skin, -0.85, 0.6); ctx.lineWidth = Math.max(0.6 / k, half * 0.012); ctx.stroke();
    } else {
      // Pressed shut: a firmer seam.
      soft(crease, half * 0.04 * (1 + m.press), tone(skin, -0.75, 0.5 + 0.3 * m.press), half * 0.02, k);
    }
    ctx.restore();
  }

  function draw(shut: number, m: MouthShape = SHUT) {
    // Layout size, not the leaning on-screen box: the canvas leans with the image.
    const bw = img.clientWidth, dpr = devicePixelRatio || 1;
    const cw = Math.round(bw * dpr), ch = Math.round(img.clientHeight * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    // At rest with open eyes and a shut mouth, the painted face shows as it is.
    const look = eyes && (Math.abs(gaze.x) + Math.abs(gaze.y) >= 0.004 || shut >= 0.01);
    const talk = lips && eyes && (m.open > 0.01 || m.press > 0.05);
    if (!look && !talk) return (drawn = false);
    const k = (bw / img.naturalWidth) * dpr;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    if (talk) lipsAt(m, k);
    if (look) for (const e of eyes!) {
      const room = Math.max(0, e.r * 0.9 - e.iris.r);
      let ox = e.iris.x - e.x + gaze.x * room, oy = e.iris.y - e.y + gaze.y * room * 0.8;
      const d = Math.hypot(ox, oy);
      if (d > room) { ox *= room / d; oy *= room / d; }
      ctx.save();
      ctx.beginPath(); ctx.arc(e.x, e.y, e.r * 0.96, 0, Math.PI * 2); ctx.clip();
      // Cover the painted iris with the eye's own white, softly, then draw the iris where he looks now.
      const cover = ctx.createRadialGradient(e.iris.x, e.iris.y, e.iris.r * 0.9, e.iris.x, e.iris.y, e.iris.r * 1.35);
      cover.addColorStop(0, `rgb(${e.sclera})`); cover.addColorStop(1, `rgb(${e.sclera} / 0)`);
      ctx.fillStyle = cover;
      ctx.fillRect(e.iris.x - e.iris.r * 1.4, e.iris.y - e.iris.r * 1.4, e.iris.r * 2.8, e.iris.r * 2.8);
      ctx.beginPath(); ctx.arc(e.x + ox, e.y + oy, e.iris.r * 1.08, 0, Math.PI * 2); ctx.clip();
      const sr = e.iris.r * 1.2;
      ctx.drawImage(img, e.iris.x - sr, e.iris.y - sr, sr * 2, sr * 2, e.x + ox - sr, e.y + oy - sr, sr * 2, sr * 2);
      ctx.restore();
      if (shut > 0.01) {
        // The lid comes down over the eye in his skin colour.
        ctx.save();
        ctx.beginPath(); ctx.arc(e.x, e.y, e.r * 1.04, 0, Math.PI * 2); ctx.clip();
        const edge = e.y - e.r * 1.05 + e.r * 2.1 * shut;
        ctx.beginPath();
        ctx.moveTo(e.x - e.r * 1.1, e.y - e.r * 1.1);
        ctx.lineTo(e.x + e.r * 1.1, e.y - e.r * 1.1);
        ctx.lineTo(e.x + e.r * 1.1, edge - e.r * 0.15);
        ctx.quadraticCurveTo(e.x, edge + e.r * 0.3, e.x - e.r * 1.1, edge - e.r * 0.15);
        ctx.closePath();
        ctx.fillStyle = `rgb(${e.lid})`; ctx.fill();
        ctx.strokeStyle = 'rgb(0 0 0 / 0.35)'; ctx.lineWidth = Math.max(1, e.r * 0.06); ctx.stroke();
        ctx.restore();
      }
    }
    drawn = true;
  }

  function step(t: number) {
    frame = 0;
    const dt = Math.min(0.1, last === null ? 1 / 60 : (t - last) / 1000);
    last = t;
    const ease = reduced ? 1 : 1 - Math.exp(-dt * 18);
    // An owner's gaze (Talk mode while the agent works: he looks up and away, thinking) wins over the pointer.
    const held = opts.gaze?.(), goal = held ?? target, k = ease * (held ? 0.25 : 1);
    gaze = { x: gaze.x + (goal.x - gaze.x) * k, y: gaze.y + (goal.y - gaze.y) * k };
    let shut = 0;
    if (blinkAt !== null) {
      const s = (t - blinkAt) / 1000;
      shut = s < 0.07 ? s / 0.07 : Math.max(0, 1 - (s - 0.07) / 0.11);
      if (s > 0.18) blinkAt = null;
    }
    if (!reduced) {
      // The body follows the eyes more slowly, and only a little.
      const e2 = 1 - Math.exp(-dt * 5);
      lean = { x: lean.x + (gaze.x - lean.x) * e2, y: lean.y + (gaze.y - lean.y) * e2 };
      figure.style.transform = `perspective(900px) rotateY(${(lean.x * 12).toFixed(2)}deg) rotateX(${(-lean.y * 6).toFixed(2)}deg) rotate(${(lean.x * 2.5).toFixed(2)}deg)`;
    }
    draw(shut, opts.mouth?.());
    // Talking, he moves every frame; the mouth's owner stops it by unmounting him.
    const moving = Boolean(opts.mouth) || Math.abs(target.x - gaze.x) + Math.abs(target.y - gaze.y) > 0.002 || blinkAt !== null || (!reduced && Math.abs(gaze.x - lean.x) + Math.abs(gaze.y - lean.y) > 0.002);
    if (moving) wake();
    else last = null;
  }

  // A click: a crouch, a hop with his eyes up, a squashed landing and a blink.
  let hop: Animation | null = null;
  const poke = (e: MouseEvent) => {
    if (reduced || e.button !== 0) return;
    hop?.cancel();
    hop = body.animate([
      { transform: 'none', easing: 'ease-out' },
      { transform: 'scale(1.07, 0.9)', offset: 0.14, easing: 'cubic-bezier(.2,.8,.4,1)' },
      { transform: 'translateY(-18%) scale(0.95, 1.07)', offset: 0.42, easing: 'cubic-bezier(.6,0,.8,.4)' },
      { transform: 'translateY(0) scale(1.1, 0.87)', offset: 0.64, easing: 'ease-out' },
      { transform: 'scale(0.97, 1.03)', offset: 0.82, easing: 'ease-in-out' },
      { transform: 'none' },
    ], { duration: 720 });
    const before = target, at = (seenAt = performance.now());
    target = { x: target.x * 0.3, y: -0.8 };
    clearTimeout(timers.hop);
    timers.hop = window.setTimeout(() => { if (eyes) blinkAt = performance.now(); if (seenAt === at) target = before; wake(); }, 460);
    wake();
  };
  const resize = new ResizeObserver(() => { if (drawn) wake(); });

  window.addEventListener('pointermove', follow, { passive: true });
  figure.addEventListener('click', poke);
  resize.observe(img);
  seen.observe(figure);
  // A blink needs the eyes; with reduced motion he does not blink or wander, as in Amp.
  if (eyes && !reduced) blink();
  if (!reduced) wander();
  // A talking Puck draws every frame from the start, not from his first blink or glance.
  if (opts.mouth) wake();
  return () => {
    window.removeEventListener('pointermove', follow);
    figure.removeEventListener('click', poke);
    resize.disconnect();
    seen.disconnect();
    Object.values(timers).forEach(clearTimeout);
    cancelAnimationFrame(frame);
    hop?.cancel();
    figure.style.transform = '';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
}
