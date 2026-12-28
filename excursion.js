import { analyserPower, db } from './playback.js';

const TWO_PI = 2 * Math.PI;
const TONE_FREQ_TAU = .015;
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const positive = value => Math.max(0, finite(value));
const wrap = cycles => ((cycles % 1) + 1) % 1;

// Match the existing OscillatorNode frequency.setTargetAtTime(..., .015)
// automation integral using its AudioContext clock. This is a visual phase
// reference, not a measured physical speaker position.
export function toneMotionAt(state, clock) {
  if (!state || !Number.isFinite(clock)) return null;
  const dt = Math.max(0, clock - state.at);
  const transition = Math.exp(-dt / TONE_FREQ_TAU);
  const diff = state.startHz - state.targetHz;
  return {
    cycles: state.cycles + state.targetHz * dt + diff * TONE_FREQ_TAU * (1 - transition),
    hz: state.targetHz + diff * transition
  };
}
export function retargetToneMotion(state, clock, hz) {
  const targetHz = clamp(finite(hz, 33), 20, 60), at = positive(clock);
  const now = toneMotionAt(state, at);
  return { at, cycles: now?.cycles || 0, startHz: now?.hz || targetHz, targetHz };
}

// Slow/stroboscopic animation is locked to the source clock rather than RAF.
// Changing the display speed retains the displayed phase at that instant.
export function visualPhase(state, cycles, divisor, key) {
  if (!Number.isFinite(cycles) || !(divisor > 0)) return null;
  if (!state || state.key !== key || cycles < state.cycles) {
    return { key, cycles, divisor, phase: wrap(cycles / divisor) };
  }
  const phase = wrap(state.phase + (cycles - state.cycles) / state.divisor);
  return { key, cycles, divisor, phase };
}

function bassFilter(type, frequency, rate) {
  const omega = TWO_PI * frequency / rate, cos = Math.cos(omega);
  const alpha = Math.sin(omega) / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (type === 'high' ? (1 + cos) : (1 - cos)) / (2 * a0);
  const b1 = (type === 'high' ? -2 : 2) * b0;
  const a1 = -2 * cos / a0, a2 = (1 - alpha) / a0;
  let z1 = 0, z2 = 0;
  return sample => {
    const y = b0 * sample + z1;
    z1 = b1 * sample - a1 * y + z2;
    z2 = b0 * sample - a2 * y;
    return y;
  };
}

// A trailing ~45ms RMS of the actual 14–125 Hz waveform. Warm the low-band
// filters with a preceding window to avoid a new-filter spike each frame.
// Neither full-band loudness nor FFT smoothing drives the live cone.
export function lowBandRms(samples, rate) {
  if (!samples?.length || !Number.isFinite(rate) || rate < 1000) return 0;
  const count = Math.min(samples.length, Math.ceil(rate * .045));
  const warm = Math.min(samples.length, Math.ceil(rate * .15));
  const high = bassFilter('high', 14, rate);
  const low1 = bassFilter('low', 125, rate), low2 = bassFilter('low', 125, rate);
  let sum = 0;
  for (let i = samples.length - warm; i < samples.length; i++) {
    const y = low2(low1(high(finite(samples[i]))));
    if (i >= samples.length - count) sum += y * y;
  }
  return Math.sqrt(sum / count);
}
export function liveBassRms(nodes, rate, cache = new WeakMap()) {
  let total = 0, count = 0;
  for (const node of nodes || []) {
    const analyser = node?.analyser;
    const size = analyser?.fftSize;
    if (!Number.isSafeInteger(size) || size < 32 || size > 32768 ||
        typeof analyser.getFloatTimeDomainData !== 'function') continue;
    try {
      let samples = cache.get(analyser);
      if (!samples || samples.length !== size) {
        samples = new Float32Array(size);
        cache.set(analyser, samples);
      }
      analyser.getFloatTimeDomainData(samples);
      const rms = lowBandRms(samples, rate);
      total += rms * rms;
      count++;
    } catch { /* Disconnected or unavailable analyser: use labelled fallback. */ }
  }
  return count ? Math.sqrt(total / count) : null;
}
export function envelopeStrength(rms, volume = 1) {
  const level = positive(rms) * clamp(finite(volume, 1), 0, 1);
  if (!level) return 0;
  return clamp((20 * Math.log10(level) + 66) / 52, 0, 1) ** 1.5;
}
export function toneStrength(rms) {
  return Math.sqrt(clamp(positive(rms) * Math.SQRT2 / .9, 0, 1));
}
function smoothEnvelope(now, target, elapsed) {
  const dt = clamp(finite(elapsed), 0, .2);
  const tau = target > now ? .018 : .075;
  return target + (now - target) * Math.exp(-dt / tau);
}

export function setupExcursion(toneSignal) {
  const panel = document.getElementById('excursion');
  const canvas = document.getElementById('excursion-canvas');
  let speaker;
  let loading = null;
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
    requestDraw();
  });
  const meter = document.getElementById('excursion-hz');
  const source = document.getElementById('excursion-source');
  const demo = document.getElementById('excursion-demo');
  const views = [...panel.querySelectorAll('[data-speaker-view]')];
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const hasObserver = 'IntersectionObserver' in window;
  let view = 'body';
  let trackSignal;
  let demoEnabled = false;
  let animation = 0, lastTime = 0;
  let visible = !hasObserver;
  let displayPhase = null, trackClock = null;
  let amplitude = 0, movement = 0;
  let demoAt = 0;
  const waveformCache = new WeakMap();
  const hold = document.getElementById('hold-motion');
  const slow = document.getElementById('slow-motion');
  const zoom = document.getElementById('speaker-zoom');
  const holding = () => hold.getAttribute('aria-pressed') === 'true';
  const slower = () => slow.getAttribute('aria-pressed') === 'true';
  const canDraw = () => panel.open && visible && !document.hidden;
  function cancelFrame() {
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
    lastTime = 0;
  }
  function requestDraw() {
    if (!animation && canDraw() && speaker) animation = requestAnimationFrame(draw);
  }
  async function ensureSpeaker() {
    if (!canDraw() || loading) return;
    if (speaker) { requestDraw(); return; }
    loading = import('./speaker.js');
    try {
      const { createSpeaker } = await loading;
      if (!canDraw()) return;
      speaker ||= createSpeaker(canvas, low);
      speaker.view(view);
      requestDraw();
    } catch (error) {
      console.error(error);
      source.textContent = 'Для 3D нужен WebGL 2. Проверь аппаратное ускорение браузера.';
    } finally { loading = null; }
  }
  if (hasObserver) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible) cancelFrame();
      else void ensureSpeaker();
    }).observe(canvas);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelFrame();
    else void ensureSpeaker();
  });
  reducedMotion.addEventListener?.('change', requestDraw);
  slow.textContent = slower() ? 'Замедленный ход: вкл.' : 'Замедленный ход';
  for (const button of [hold, slow]) {
    button.addEventListener('click', () => {
      const active = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(active));
      if (button === hold) hold.textContent = active ? 'Продолжить' : 'Стоп-кадр';
      else button.textContent = active ? 'Замедленный ход: вкл.' : 'Замедленный ход';
      requestDraw();
    });
  }
  zoom.addEventListener('input', () => {
    document.getElementById('zoom-value').textContent = zoom.value + '%';
    requestDraw();
  });
  document.getElementById('reset-camera').addEventListener('click', () => {
    zoom.value = '100';
    zoom.dispatchEvent(new Event('input'));
    speaker?.view(view);
    requestDraw();
  });

  function selectMotion(time, tone, elapsed) {
    const slowMode = slower(), divisor = slowMode ? 32 : 8;
    if (demoEnabled) {
      const hz = clamp(finite(tone?.hz, 33), 20, 60);
      const cycles = Math.max(0, (time - demoAt) / 1000) * hz;
      displayPhase = visualPhase(displayPhase, cycles, divisor, demo);
      trackClock = null;
      amplitude = smoothEnvelope(amplitude, .78, elapsed);
      return { hz, strength: .78, stroke: 15 * amplitude * Math.sin(TWO_PI * displayPhase.phase),
        title: 'Демо без звука · ×' + divisor };
    }
    if (tone?.playing) {
      const phase = toneMotionAt(tone.motion, tone.clock);
      const hz = phase?.hz ?? clamp(finite(tone.hz, 33), 20, 60);
      const measured = liveBassRms(tone.nodes, tone.sampleRate, waveformCache);
      const strength = measured === null ? clamp(finite(tone.strength), 0, 1) : toneStrength(measured);
      const cycles = phase?.cycles ?? positive(tone.clock) * hz;
      displayPhase = visualPhase(displayPhase, cycles, divisor, tone.clockKey || tone);
      trackClock = null;
      amplitude = smoothEnvelope(amplitude, strength, elapsed);
      return { hz, strength, stroke: 15 * amplitude * Math.sin(TWO_PI * (displayPhase?.phase || 0)),
        title: (measured === null ? 'Тон · расчетный уровень' : 'Тон · сигнал') + ' · ×' + divisor };
    }
    if (trackSignal && time - trackSignal.updatedAt <= 300 && trackSignal.active()) {
      const signal = trackSignal, volume = clamp(finite(signal.volume(), 1), 0, 1);
      const measured = liveBassRms(signal.nodes, signal.sampleRate, waveformCache);
      const strength = measured === null ? clamp(signal.strength * volume, 0, 1) : envelopeStrength(measured, volume);
      amplitude = smoothEnvelope(amplitude, strength, elapsed);
      if (!slowMode) {
        displayPhase = null;
        trackClock = null;
        // An envelope pulse is honest at display frame rates: don't render a
        // 20–120 Hz carrier as if it were the true instantaneous excursion.
        return { hz: signal.hz, strength, stroke: 15 * amplitude,
          title: signal.title + (measured === null ? ' · спектральный уровень' : ' · огибающая баса') };
      }
      // Optional illustrative slower carrier, still with the live envelope.
      // Its timing follows the audio clock; its phase is not a measurement.
      const clock = finite(signal.clock(), time / 1000);
      if (!trackClock || trackClock.key !== signal.key || clock < trackClock.clock) {
        trackClock = { key: signal.key, clock, cycles: 0, hz: signal.hz };
      } else {
        trackClock.cycles += (clock - trackClock.clock) * (trackClock.hz + signal.hz) * .5;
        trackClock.clock = clock;
        trackClock.hz = signal.hz;
      }
      displayPhase = visualPhase(displayPhase, trackClock.cycles, 32, signal.key);
      return { hz: signal.hz, strength, stroke: 15 * amplitude * Math.sin(TWO_PI * (displayPhase?.phase || 0)),
        title: signal.title + ' · условная фаза ×32' };
    }
    displayPhase = null;
    trackClock = null;
    amplitude = smoothEnvelope(amplitude, 0, elapsed);
    if (amplitude < .002) amplitude = 0;
    return { hz: 0, strength: 0, stroke: movement * Math.exp(-elapsed / .06), title: 'Ожидание сигнала' };
  }

  function draw(time) {
    animation = 0;
    if (!canDraw() || !speaker) return;
    if (low && lastTime && time - lastTime < 1000 / 30 - .5) {
      requestDraw();
      return;
    }
    const elapsed = lastTime ? clamp((time - lastTime) / 1000, 0, .2) : 1 / 60;
    lastTime = time;
    const signal = selectMotion(time, toneSignal(), elapsed);
    const text = signal.hz && signal.strength > .001 ? Math.round(signal.hz) + ' Гц' : '—';
    if (meter.textContent !== text) meter.textContent = text;
    const title = signal.title + (reducedMotion.matches ? ' · движение отключено' : holding() ? ' · стоп-кадр' : '');
    if (source.textContent !== title) source.textContent = title;
    if (reducedMotion.matches) movement = 0;
    else if (!holding()) movement = Math.abs(signal.stroke) < .02 ? 0 : clamp(signal.stroke, -15, 15);
    speaker.render(movement, Number(zoom.value) / 100);
    requestDraw();
  }

  panel.addEventListener('toggle', () => {
    cancelFrame();
    if (panel.open) void ensureSpeaker();
    else {
      demoEnabled = false;
      trackSignal = null;
      displayPhase = null;
      trackClock = null;
      movement = amplitude = 0;
      demo.setAttribute('aria-pressed', 'false');
      demo.textContent = 'Демо';
      meter.textContent = '—';
      source.textContent = 'Ожидание сигнала';
    }
  });
  document.getElementById('excursion-open').addEventListener('click', () => {
    panel.open = true;
    panel.querySelector('summary').focus();
    panel.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    void ensureSpeaker();
  });
  views.forEach(button => button.addEventListener('click', () => {
    if (view === 'leads' || button.dataset.speakerView === 'leads') {
      zoom.value = button.dataset.speakerView === 'leads' ? '175' : '100';
      zoom.dispatchEvent(new Event('input'));
    }
    view = button.dataset.speakerView;
    speaker?.view(view);
    views.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    requestDraw();
  }));
  demo.addEventListener('click', () => {
    demoEnabled = !demoEnabled;
    demoAt = performance.now();
    displayPhase = null;
    demo.setAttribute('aria-pressed', String(demoEnabled));
    demo.textContent = demoEnabled ? 'Стоп' : 'Демо';
    requestDraw();
  });
  // An initially opened, visible layout must not depend on a toggle event
  // emitted before these listeners were attached. Observer still gates WebGL.
  if (panel.open) void ensureSpeaker();

  return {
    get active() { return panel.open; },
    update(nodes, width, after, timing = {}) {
      if (!panel.open || !nodes?.length || !(width > 0)) return;
      const start = Math.ceil(15 / width), end = Math.floor(120 / width);
      let peak = -Infinity, hz = 0;
      for (let bin = start; bin <= end; bin++) {
        const frequency = bin * width;
        const power = analyserPower(nodes, width, frequency - width * .45, frequency + width * .45);
        if (power > peak) { peak = power; hz = frequency; }
      }
      const bass = db(analyserPower(nodes, width, 15, 120));
      const strength = clamp((bass + 74) / 51, 0, 1) ** 1.6;
      trackSignal = {
        nodes, hz, strength: finite(strength),
        title: timing.title || (after ? 'Трек · после' : 'Трек · до'),
        sampleRate: finite(timing.sampleRate, width * (nodes[0]?.analyser?.fftSize || 32768)),
        clock: typeof timing.clock === 'function' ? timing.clock : () => performance.now() / 1000,
        volume: typeof timing.volume === 'function' ? timing.volume : () => 1,
        active: typeof timing.active === 'function' ? timing.active : () => true,
        key: timing.key || nodes, updatedAt: performance.now()
      };
      requestDraw();
    },
    idle() { trackSignal = null; requestDraw(); }
  };
}
