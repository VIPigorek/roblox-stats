import { createAnalyser, db, frequencyPower } from './playback.js';

export function setupMicrophone({ frequency, onFrame, onStop }) {
  const get = id => document.getElementById(`mic-${id}`);
  const toggle = get('toggle');
  const status = get('status');
  const panel = get('panel');
  const level = get('level');
  const reference = get('reference');
  const calibrate = get('calibrate');
  const reset = get('reset');
  const capture = get('capture');
  const clear = get('clear');
  const list = get('points');
  const points = new Map();
  let context;
  let stream;
  let frame;
  let generation = 0;
  let pending = false;
  let offset = null;
  let latest = null;
  let lastFrame = 0;
  let lastFrequency;
  let frequencyChangedAt;

  function format(value) {
    const adjusted = value + (offset ?? 0);
    return Number.isFinite(adjusted) ? `${adjusted.toFixed(1)} ${offset === null ? 'dBFS' : 'дБ SPL (оценка)'}` : '—';
  }

  function renderPoints() {
    const rows = [...points].sort(([a], [b]) => a - b).map(([hz, value]) => {
      const row = document.createElement('li');
      row.textContent = `${hz} Гц · ${format(value)}`;
      return row;
    });
    list.replaceChildren(...rows);
    clear.hidden = !points.size;
    reset.hidden = offset === null;
  }

  function stop(message = 'Замер остановлен.') {
    generation += 1;
    pending = false;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    if (context && context.state !== 'closed') void context.close();
    stream = null;
    context = null;
    offset = null;
    latest = null;
    lastFrequency = null;
    points.clear();
    renderPoints();
    level.textContent = '—';
    toggle.textContent = 'Включить замер с микрофона';
    toggle.setAttribute('aria-pressed', 'false');
    status.textContent = message;
    panel.hidden = true;
    onStop();
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = 'Для замера открой сайт по HTTPS или на localhost в браузере с доступом к микрофону.';
      return;
    }
    const request = ++generation;
    pending = true;
    toggle.textContent = 'Отменить запрос микрофона';
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      context = new AudioContext();
      await context.resume();
      if (request !== generation) return;
      const input = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
      });
      if (request !== generation) {
        input.getTracks().forEach(track => track.stop());
        return;
      }
      stream = input;
      pending = false;
      const inputTrack = input.getAudioTracks()[0];
      inputTrack.addEventListener('ended', () => stop('Микрофон отключён.'));
      const source = context.createMediaStreamSource(stream);
      const node = createAnalyser(context, source);
      const mute = context.createGain();
      mute.gain.value = 0;
      node.analyser.connect(mute).connect(context.destination);
      const samples = new Float32Array(node.analyser.fftSize);
      const binWidth = context.sampleRate / node.analyser.fftSize;
      toggle.textContent = 'Остановить замер';
      toggle.setAttribute('aria-pressed', 'true');
      status.textContent = 'Выставь частоту тестового тона и записывай по одной точке для каждой частоты. Микрофон влияет на форму АЧХ.';
      panel.hidden = false;
      const draw = timestamp => {
        frame = requestAnimationFrame(draw);
        if (timestamp - lastFrame < 110) return;
        lastFrame = timestamp;
        const hz = frequency();
        if (hz !== lastFrequency) {
          lastFrequency = hz;
          frequencyChangedAt = timestamp;
        }
        node.analyser.getFloatFrequencyData(node.bins);
        node.analyser.getFloatTimeDomainData(samples);
        const tone = db(frequencyPower(node.bins, binWidth, hz - 3, hz + 3) * (2 / 0.3046));
        const rms = db(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length);
        latest = timestamp - frequencyChangedAt > 950 && tone > -90 ? { hz, tone } : null;
        capture.disabled = calibrate.disabled = !latest;
        level.textContent = `${hz} Гц: ${format(tone)} · общий уровень: ${Number.isFinite(rms) ? rms.toFixed(1) : '−∞'} dBFS`;
        onFrame(node, binWidth);
      };
      frame = requestAnimationFrame(draw);
    } catch (error) {
      if (request !== generation) return;
      const message = error.name === 'NotAllowedError' ? 'Разреши доступ к микрофону в браузере.'
        : error.name === 'NotFoundError' ? 'Микрофон не найден.' : `Не удалось начать замер: ${error.message}`;
      stop(message);
    }
  }

  toggle.addEventListener('click', () => {
    if (stream || pending) stop();
    else void start();
  });
  capture.addEventListener('click', () => {
    if (!latest || latest.hz !== frequency()) return;
    points.set(latest.hz, latest.tone);
    renderPoints();
  });
  calibrate.addEventListener('click', () => {
    if (!latest || latest.hz !== frequency()) return;
    if (!reference.value || !reference.checkValidity()) {
      reference.reportValidity();
      reference.focus();
      return;
    }
    offset = Number(reference.value) - latest.tone;
    status.textContent = `Калибровка привязана к ${latest.hz} Гц. На других частотах погрешность зависит от микрофона.`;
    renderPoints();
  });
  reset.addEventListener('click', () => {
    offset = null;
    status.textContent = 'Калибровка сброшена. Уровень отображается в dBFS.';
    renderPoints();
  });
  clear.addEventListener('click', () => {
    points.clear();
    renderPoints();
  });

  return {
    get active() { return Boolean(stream); },
    stop() { if (stream || pending) stop(); }
  };
}
