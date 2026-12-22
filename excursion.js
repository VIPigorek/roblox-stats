import { analyserPower, db } from './playback.js';

const CENTER = 280;
const TWO_PI = 2 * Math.PI;

function ellipse(ctx, x, y, rx, ry, fill, stroke) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TWO_PI);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

function metal(ctx, y, radius, depth, accent = false) {
  const gradient = ctx.createLinearGradient(CENTER - radius, y, CENTER + radius, y + depth);
  gradient.addColorStop(0, accent ? '#724028' : '#242b29');
  gradient.addColorStop(.28, accent ? '#d89763' : '#6a7771');
  gradient.addColorStop(.55, accent ? '#99542d' : '#323a38');
  gradient.addColorStop(1, accent ? '#583221' : '#151a19');
  return gradient;
}

function cylinder(ctx, top, bottom, radius, depth, copper = false) {
  const shade = metal(ctx, top, radius, depth, copper);
  ctx.beginPath();
  ctx.moveTo(CENTER - radius, top);
  ctx.lineTo(CENTER - radius, bottom);
  ctx.ellipse(CENTER, bottom, radius, depth, 0, Math.PI, 0, true);
  ctx.lineTo(CENTER + radius, top);
  ctx.closePath();
  ctx.fillStyle = shade;
  ctx.fill();
  ellipse(ctx, CENTER, top, radius, depth, shade, copper ? '#d6935c' : '#77827a');
}

function diaphragm(ctx, y, scale, excursion) {
  ellipse(ctx, CENTER, y, 162, 162 * scale, metal(ctx, y, 162, 162 * scale), '#839185');
  for (let index = 0; index < 8; index += 1) {
    const angle = TWO_PI * (index + 0.5) / 8;
    ellipse(ctx, CENTER + 153 * Math.cos(angle), y + 153 * scale * Math.sin(angle), 3.2, 2.4, '#060a09', '#a8b4a0');
  }
  const rubber = ctx.createLinearGradient(CENTER, y - 146 * scale, CENTER, y + 146 * scale);
  rubber.addColorStop(0, '#58645a');
  rubber.addColorStop(.23, '#212925');
  rubber.addColorStop(.66, '#343c36');
  rubber.addColorStop(1, '#101613');
  ellipse(ctx, CENTER, y - excursion * 0.12, 144, 144 * scale, rubber, '#354138');
  ellipse(ctx, CENTER, y - excursion * 0.25, 117, 117 * scale, '#101512');
  const cone = ctx.createLinearGradient(CENTER - 70, y - 85 * scale - excursion, CENTER + 70, y + 98 * scale);
  cone.addColorStop(0, '#526057');
  cone.addColorStop(.5, '#141b17');
  cone.addColorStop(1, '#3c4740');
  ellipse(ctx, CENTER, y - excursion * 0.46, 111, 111 * scale, cone);
  const domeY = y + 13 * scale - excursion;
  const dome = ctx.createRadialGradient(CENTER - 18, domeY - 17 * scale, 2, CENTER, domeY, 62);
  dome.addColorStop(0, '#7b8e79');
  dome.addColorStop(.4, '#3b4940');
  dome.addColorStop(1, '#111813');
  ellipse(ctx, CENTER, domeY, 60, 53 * scale, dome, '#556455');
  ellipse(ctx, CENTER, domeY, 12, 12 * scale, '#b8e2812c');
}

function drawBody(ctx, excursion) {
  const y = 110;
  const scale = 0.43;
  ellipse(ctx, CENTER, 267, 171, 19, '#080d0bd0');
  cylinder(ctx, 207, 248, 86, 20);
  cylinder(ctx, 198, 214, 90, 22);
  cylinder(ctx, 155 - excursion * .45, 196 - excursion * .45, 57, 14, true);
  for (const angle of [2.78, 2.22, 1.57, .92, .36]) {
    const x = Math.cos(angle);
    const z = Math.sin(angle);
    ctx.beginPath();
    ctx.moveTo(CENTER + 151 * x - 13, y + 60 * z);
    ctx.lineTo(CENTER + 151 * x + 13, y + 60 * z);
    ctx.lineTo(CENTER + 122 * x + 13, 174 + 43 * z);
    ctx.lineTo(CENTER + 86 * x + 9, 203 + 22 * z);
    ctx.lineTo(CENTER + 86 * x - 9, 203 + 22 * z);
    ctx.lineTo(CENTER + 117 * x - 12, 178 + 43 * z);
    ctx.closePath();
    ctx.fillStyle = metal(ctx, y, 146, 85);
    ctx.fill();
    ctx.strokeStyle = '#7b8a7c';
    ctx.stroke();
  }
  diaphragm(ctx, y, scale, excursion);
}

function drawCutaway(ctx, excursion) {
  const move = excursion * 1.45;
  const steel = metal(ctx, 100, 145, 110);
  ctx.fillStyle = '#74876d';
  ctx.fillRect(CENTER - 166, 112, 332, 6);
  ctx.fillStyle = '#252d29';
  ctx.fillRect(CENTER - 96, 205, 192, 51);
  ctx.fillStyle = steel;
  ctx.fillRect(CENTER - 100, 199, 200, 9);
  ctx.fillRect(CENTER - 100, 253, 200, 11);
  ctx.fillRect(CENTER - 24, 179, 48, 77);
  ctx.fillStyle = '#151d18';
  ctx.fillRect(CENTER - 36, 209, 12, 44);
  ctx.fillRect(CENTER + 24, 209, 12, 44);
  ctx.fillStyle = '#ce8851';
  ctx.fillRect(CENTER - 34, 178 - move, 7, 62);
  ctx.fillRect(CENTER + 27, 178 - move, 7, 62);
  ctx.lineJoin = 'round';
  for (const direction of [-1, 1]) {
    ctx.save();
    ctx.translate(CENTER, 0);
    ctx.scale(direction, 1);
    ctx.lineWidth = 9;
    ctx.strokeStyle = steel;
    ctx.beginPath();
    ctx.moveTo(163, 115);
    ctx.lineTo(140, 159);
    ctx.lineTo(100, 201);
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#9b6b42';
    ctx.beginPath();
    ctx.moveTo(121, 177);
    ctx.bezierCurveTo(89, 190, 60, 169 - move, 31, 186 - move);
    ctx.stroke();
    ctx.strokeStyle = '#9cb394';
    ctx.beginPath();
    ctx.moveTo(163, 111);
    ctx.bezierCurveTo(147, 84, 125, 92, 113, 111);
    ctx.lineTo(31, 179 - move);
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.moveTo(CENTER - 31, 179 - move);
  ctx.quadraticCurveTo(CENTER, 135 - move, CENTER + 31, 179 - move);
  ctx.strokeStyle = '#d1f6b3';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.lineWidth = 1;
}

export function setupExcursion(toneSignal) {
  const panel = document.getElementById('excursion');
  const canvas = document.getElementById('excursion-canvas');
  const ctx = canvas.getContext('2d');
  const meter = document.getElementById('excursion-hz');
  const source = document.getElementById('excursion-source');
  const demo = document.getElementById('excursion-demo');
  const views = [...panel.querySelectorAll('[data-speaker-view]')];
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let view = 'body';
  let trackSignal;
  let demoEnabled = false;
  let animation = 0;
  let phase = 0;
  let amplitude = 0;
  let lastTime = 0;
  let previousText;

  function draw(time) {
    if (!panel.open || !ctx) return;
    const tone = toneSignal();
    const signal = demoEnabled ? { hz: tone.hz, strength: 0.78, title: 'Демонстрация' }
      : trackSignal || (tone.playing ? { ...tone, title: 'Генератор' } : null);
    const hz = signal?.hz || 0;
    const strength = signal?.strength || 0;
    const text = hz && strength ? `${Math.round(hz)} Гц` : '—';
    if (text !== previousText) meter.textContent = previousText = text;
    const title = signal?.title || 'Ожидание сигнала';
    if (source.textContent !== title) source.textContent = title;

    const elapsed = Math.min(0.06, (time - lastTime) / 1000);
    lastTime = time;
    phase = (phase + hz * TWO_PI * elapsed / 9) % TWO_PI;
    amplitude += (strength - amplitude) * Math.min(elapsed * 12, 1);
    const movement = reducedMotion.matches ? 0 : amplitude * Math.sin(phase) * 15;
    const width = Math.max(1, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
    const height = Math.round(width * 300 / 560);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(width / 560, 0, 0, height / 300, 0, 0);
    ctx.clearRect(0, 0, 560, 300);
    if (view === 'body') drawBody(ctx, movement);
    else if (view === 'cut') drawCutaway(ctx, movement);
    else {
      ctx.save();
      ctx.translate(CENTER, 150);
      ctx.scale(.83, .83);
      ctx.translate(-CENTER, -150);
      diaphragm(ctx, 150, 1, movement * .35);
      ctx.restore();
    }
    animation = requestAnimationFrame(draw);
  }

  panel.addEventListener('toggle', () => {
    cancelAnimationFrame(animation);
    if (panel.open) animation = requestAnimationFrame(draw);
    else {
      demoEnabled = false;
      trackSignal = null;
      demo.setAttribute('aria-pressed', 'false');
      demo.textContent = 'Показать ход';
    }
  });
  document.getElementById('excursion-open').addEventListener('click', () => {
    panel.open = true;
    panel.querySelector('summary').focus();
    panel.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
  });
  views.forEach(button => button.addEventListener('click', () => {
    view = button.dataset.speakerView;
    views.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  }));
  demo.addEventListener('click', () => {
    demoEnabled = !demoEnabled;
    demo.setAttribute('aria-pressed', String(demoEnabled));
    demo.textContent = demoEnabled ? 'Остановить показ' : 'Показать ход';
  });

  return {
    get active() { return panel.open; },
    update(nodes, width, after) {
      if (!panel.open || !nodes?.length) return;
      const start = Math.ceil(15 / width);
      const end = Math.floor(120 / width);
      let peak = -Infinity;
      let hz = 0;
      for (let bin = start; bin <= end; bin += 1) {
        const frequency = bin * width;
        const power = analyserPower(nodes, width, frequency - width * .45, frequency + width * .45);
        if (power > peak) {
          peak = power;
          hz = frequency;
        }
      }
      const bass = db(analyserPower(nodes, width, 15, 120));
      const strength = Math.max(0, Math.min(1, (bass + 74) / 51)) ** 1.6;
      trackSignal = { hz, strength, title: after ? 'Трек · после' : 'Трек · до' };
    },
    idle() { trackSignal = null; }
  };
}
