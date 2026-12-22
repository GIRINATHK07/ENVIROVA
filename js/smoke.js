// Envirova Smoke Detection Module
// 1. Live animated Watchtower Camera simulator with AI plume bounding box
// 2. Real image / webcam pixel-heuristic smoke plume detector (Canvas RGB/HSV analysis)

export function analyzeImageForSmoke(imgOrVideoEl, canvasEl) {
  const ctx = canvasEl.getContext('2d');
  const w = canvasEl.width = 480;
  const h = canvasEl.height = 270;
  ctx.drawImage(imgOrVideoEl, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Divide upper 72% into grid cells looking for low-saturation, mid-high brightness greyish smoke plumes
  const cols = 12;
  const rows = 8;
  const cw = w / cols;
  const ch = h / rows;

  let smokeCells = [];
  let totalSmokePixels = 0;
  const checkedPixels = w * h * 0.78;

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      let cellSmoke = 0;
      let cellTotal = 0;
      const startX = Math.floor(c * cw);
      const startY = Math.floor(r * ch);
      for (let y = startY; y < startY + ch; y += 2) {
        for (let x = startX; x < startX + cw; x += 2) {
          const i = (y * w + x) * 4;
          const R = d[i], G = d[i + 1], B = d[i + 2];
          const max = Math.max(R, G, B);
          const min = Math.min(R, G, B);
          const sat = max === 0 ? 0 : (max - min) / max;
          const luma = 0.299 * R + 0.587 * G + 0.114 * B;
          // Smoke signature: low saturation (<0.20), diffused brightness (105..228), slight grey/cool-warm balance
          const isSmokeLike = sat < 0.21 && luma >= 105 && luma <= 228 && Math.abs(R - B) < 34;
          if (isSmokeLike) cellSmoke++;
          cellTotal++;
        }
      }
      const ratio = cellSmoke / Math.max(1, cellTotal);
      totalSmokePixels += cellSmoke * 4;
      if (ratio > 0.36) smokeCells.push({ r, c, ratio });
    }
  }

  // Draw detection overlay boxes
  if (smokeCells.length > 0) {
    const minC = Math.min(...smokeCells.map((s) => s.c));
    const maxC = Math.max(...smokeCells.map((s) => s.c));
    const minR = Math.min(...smokeCells.map((s) => s.r));
    const maxR = Math.max(...smokeCells.map((s) => s.r));

    const confidence = Math.min(98, Math.max(28, Math.round((totalSmokePixels / checkedPixels) * 145 + smokeCells.length * 2.4)));
    const bx = minC * cw, by = minR * ch;
    const bw = (maxC - minC + 1) * cw;
    const bh = (maxR - minR + 1) * ch;

    ctx.strokeStyle = confidence >= 70 ? '#ef4444' : '#f59e0b';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 4]);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.setLineDash([]);

    ctx.fillStyle = confidence >= 70 ? 'rgba(239,68,68,0.88)' : 'rgba(245,158,11,0.88)';
    ctx.fillRect(bx, Math.max(0, by - 22), Math.min(200, bw + 60), 22);
    ctx.fillStyle = '#060a09';
    ctx.font = 'bold 12px "JetBrains Mono", monospace';
    ctx.fillText(`SMOKE PLUME ${confidence}%`, bx + 6, Math.max(15, by - 7));

    return {
      detected: confidence >= 50,
      confidence,
      plumeCells: smokeCells.length,
      summary: confidence >= 75 ? 'High-density smoke signature detected' : confidence >= 50 ? 'Possible haze/smoke plume detected' : 'Low-confidence grey haze (verify visually)'
    };
  }

  return {
    detected: false,
    confidence: Math.min(22, Math.round((totalSmokePixels / checkedPixels) * 45)),
    plumeCells: 0,
    summary: 'No active smoke plume signature detected'
  };
}

export class WatchtowerFeedSimulator {
  constructor(canvasId, options = {}) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.intensity = options.intensity ?? 0.85; // 0..1
    this.label = options.label || 'CAM-04 · Bandipur North';
    this.running = false;
    this.frame = 0;
    this.particles = Array.from({ length: 42 }, (_, i) => ({
      x: 210 + (Math.random() - 0.5) * 32,
      y: 185 - Math.random() * 140,
      r: 12 + Math.random() * 28,
      speed: 0.4 + Math.random() * 0.7,
      drift: 0.35 + Math.random() * 0.45,
      alpha: 0.1 + Math.random() * 0.18,
      seed: i * 1.7
    }));
  }

  start() {
    if (!this.ctx || this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.draw();
      this.frame++;
      this._raf = requestAnimationFrame(loop);
    };
    loop();
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
  }

  setIntensity(val) {
    this.intensity = Math.max(0, Math.min(1, val));
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Sky dusk gradient
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.72);
    sky.addColorStop(0, '#091418');
    sky.addColorStop(0.65, '#192b28');
    sky.addColorStop(1, '#313f30');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Distant ridges
    ctx.fillStyle = '#0f1c18';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.68);
    ctx.quadraticCurveTo(w * 0.25, h * 0.46, w * 0.52, h * 0.62);
    ctx.quadraticCurveTo(w * 0.78, h * 0.48, w, h * 0.64);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    // Smoke plume particles
    if (this.intensity > 0.12) {
      this.particles.forEach((p) => {
        p.y -= p.speed * (0.6 + this.intensity);
        p.x += p.drift * (0.65 + this.intensity * 0.6);
        p.r += 0.14;
        if (p.y < -30 || p.x > w + 40) {
          p.x = w * 0.42 + (Math.random() - 0.5) * 24;
          p.y = h * 0.68;
          p.r = 10 + Math.random() * 14;
        }
        const g = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, p.r);
        const a = p.alpha * this.intensity;
        g.addColorStop(0, `rgba(210, 218, 222, ${a})`);
        g.addColorStop(0.6, `rgba(155, 168, 174, ${a * 0.55})`);
        g.addColorStop(1, 'rgba(120, 130, 135, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      });

      // Faint ember glow at base when high intensity
      if (this.intensity > 0.55) {
        const flicker = 0.25 + Math.sin(this.frame * 0.22) * 0.12;
        const eg = ctx.createRadialGradient(w * 0.42, h * 0.71, 2, w * 0.42, h * 0.71, 32);
        eg.addColorStop(0, `rgba(255, 120, 40, ${flicker * this.intensity})`);
        eg.addColorStop(1, 'rgba(255, 80, 0, 0)');
        ctx.fillStyle = eg;
        ctx.beginPath();
        ctx.arc(w * 0.42, h * 0.71, 32, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Foreground canopy silhouette
    ctx.fillStyle = '#070e0c';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 18) {
      const treeH = h * 0.72 + Math.sin(x * 0.08) * 10 + (x % 36 === 0 ? -12 : 4);
      ctx.lineTo(x, treeH);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // AI detection bounding box
    if (this.intensity > 0.28) {
      const conf = Math.min(97, Math.round(42 + this.intensity * 54 + Math.sin(this.frame * 0.06) * 2));
      const bx = w * 0.36;
      const by = h * 0.16;
      const bw = w * 0.34 * (0.7 + this.intensity * 0.45);
      const bh = h * 0.56;
      const col = conf >= 75 ? '#ef4444' : '#f59e0b';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = col;
      ctx.fillRect(bx, by - 18, 134, 18);
      ctx.fillStyle = '#060a09';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.fillText(`SMOKE AI · ${conf}%`, bx + 6, by - 5);
    }

    // Subtle scanline HUD
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(0, 0, w, 24);
    ctx.fillStyle = this.intensity > 0.4 ? '#fca5a5' : '#6ee7b7';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(`● REC  ${this.label}`, 10, 15);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(new Date().toLocaleTimeString(), w - 82, 15);
  }
}
