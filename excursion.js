import { analyserPower, db } from './playback.js';

const TWO_PI = 2 * Math.PI;
export function setupExcursion(toneSignal) {
  const panel = document.getElementById('excursion');
  const canvas = document.getElementById('excursion-canvas');
  let speaker;
  const quality = document.getElementById('low-graph');
  const graphKey = 'low-end-lab.lowGraph';
  let low = false;
  try { low = localStorage.getItem(graphKey) === '1'; } catch {}
  quality.setAttribute('aria-pressed', String(low));
  quality.addEventListener('click', () => {
    low = !low;
    quality.setAttribute('aria-pressed', String(low));
    try { localStorage.setItem(graphKey, low ? '1' : '0'); } catch {}
    speaker?.quality(low);
  });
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
  let visible = true;
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      cancelAnimationFrame(animation);
      if (visible && panel.open && speaker) animation = requestAnimationFrame(draw);
    }).observe(canvas);
  }
  let previousText;
  const hold = document.getElementById('hold-motion');
  const slow = document.getElementById('slow-motion');
  const zoom = document.getElementById('speaker-zoom');
  let movement = 0;
  for (const button of [hold, slow]) {
    button.addEventListener('click', () => {
      const active = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(active));
      if (button === hold) hold.textContent = active ? 'Продолжить' : 'Стоп-кадр';
    });
  }
  zoom.addEventListener('input', () => {
    document.getElementById('zoom-value').textContent = zoom.value + '%';
  });
  document.getElementById('reset-camera').addEventListener('click', () => {
    zoom.value = '100';
    zoom.dispatchEvent(new Event('input'));
    speaker?.view(view);
  });

  function draw(time) {
    if (!panel.open || !speaker || !visible) return;
    if (low && time - lastTime < 1000 / 30 - .5) {
      animation = requestAnimationFrame(draw);
      return;
    }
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
    if (hold.getAttribute('aria-pressed') !== 'true') {
      const divisor = slow.getAttribute('aria-pressed') === 'true' ? 36 : 9;
      phase = (phase + hz * TWO_PI * elapsed / divisor) % TWO_PI;
      amplitude += (strength - amplitude) * Math.min(elapsed * 12, 1);
      movement = reducedMotion.matches ? 0 : amplitude * Math.sin(phase) * 15;
    }
    speaker.render(movement, Number(zoom.value) / 100);
    animation = requestAnimationFrame(draw);
  }

  panel.addEventListener('toggle', async () => {
    cancelAnimationFrame(animation);
    if (panel.open) {
      try {
        const { createSpeaker } = await import('./speaker.js');
        if (!panel.open) return;
        speaker ||= createSpeaker(canvas, low);
        cancelAnimationFrame(animation);
        speaker.view(view);
        animation = requestAnimationFrame(draw);
      } catch (error) {
        console.error(error);
        source.textContent = 'Для 3D нужен WebGL 2. Проверь аппаратное ускорение браузера.';
      }
    }
    else {
      demoEnabled = false;
      trackSignal = null;
      demo.setAttribute('aria-pressed', 'false');
      demo.textContent = 'Демо';
    }
  });
  document.getElementById('excursion-open').addEventListener('click', () => {
    panel.open = true;
    panel.querySelector('summary').focus();
    panel.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
  });
  views.forEach(button => button.addEventListener('click', () => {
    if (view === 'leads' || button.dataset.speakerView === 'leads') {
      zoom.value = button.dataset.speakerView === 'leads' ? '175' : '100';
      zoom.dispatchEvent(new Event('input'));
    }
    view = button.dataset.speakerView;
    speaker?.view(view);
    views.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  }));
  demo.addEventListener('click', () => {
    demoEnabled = !demoEnabled;
    demo.setAttribute('aria-pressed', String(demoEnabled));
    demo.textContent = demoEnabled ? 'Стоп' : 'Демо';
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
