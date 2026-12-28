import { mountAnalysisTools } from './analysis-tools.js';
import { Playback, SAMPLE_RATE, analyserPower, db, decodeAudio, mp3Offset, stereoChannels } from './playback.js';
import { setupMicrophone } from './microphone.js';
import { setupExcursion, retargetToneMotion } from './excursion.js';

(() => {
  'use strict';

  const MAX_MP3_BYTES = 15 * 1024 * 1024;
  const MAX_OTHER_BYTES = 128 * 1024 * 1024;
  const MAX_DURATION_SECONDS = 5 * 60;
  const DEFAULT_OUTPUT_BITRATE = 320;
  const SETTINGS_KEY = 'low-end-lab.settings';
  const HISTORY_KEY = 'low-end-lab.history';
  const THEME_KEY = 'low-end-lab.theme';
  // Complete, deterministic profiles: a previous advanced-setting session cannot leak into a preset.
  const REFERENCE_PROFILE = { reference: true, gain: 12, attenuation: 0, sustainMs: 125, mono: true, monoHz: 120, retune: 'replace', width: 100, synth: 150, remove: 100, attack: 15, release: 110, wet: 50 };
  const PRESETS = {
    light: { gain: 3, attenuation: 0, sustainMs: 0, mono: false, retune: '', width: 125 },
    medium: { gain: 6, attenuation: 0, sustainMs: 100, mono: true, retune: 'add', width: 100, synth: 85, attack: 25, release: 85, wet: 65 },
    heavy: { gain: 10, attenuation: 2, sustainMs: 250, mono: true, retune: 'replace', width: 80, synth: 130, remove: 85, attack: 20, release: 115, wet: 100 },
    reference: REFERENCE_PROFILE,
    smart: { ...REFERENCE_PROFILE, smart: true, transients: true, adaptiveTail: true },
    screwed: { ...REFERENCE_PROFILE, smart: true, screwed: true, transients: true, adaptiveTail: true }
  };
  const PRESET_NAMES = { light: 'Мягкий', medium: 'Средний', heavy: 'Мощный', reference: 'Ребасс по примеру', smart: 'Умный ребасс', screwed: 'Screwed · 86,2%' };
  const TONE_MAX_PERCENT = 90;
  const TONE_START_MAX_PERCENT = 5;
  const SPECTRUM_FREQUENCIES = [23, 26, 29, 31, 33, 35, 37, 39, 41, 46, 55, 70, 100];
  const processingBands = [
    { low: 23, high: 26 },
    { low: 26, high: 29 },
    { low: 28, high: 31 },
    { low: 29, high: 33 },
    { low: 31, high: 35 },
    { low: 33, high: 37 },
    { low: 35, high: 39 },
    { low: 37, high: 41 },
    { low: 41, high: 46 }
  ];
  const crcTable = new Uint32Array(256);
  for (let tableIndex = 0; tableIndex < crcTable.length; tableIndex += 1) {
    let crc = tableIndex;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    crcTable[tableIndex] = crc >>> 0;
  }

  const get = id => document.getElementById(id);
  const elements = {
    bandButtons: [...document.querySelectorAll('.band-option')],
    gain: document.getElementById('gain-control'),
    gainOutput: document.getElementById('gain-output'),
    attenuation: document.getElementById('attenuation-control'),
    attenuationOutput: document.getElementById('attenuation-output'),
    sustain: document.getElementById('sustain-control'),
    sustainOutput: document.getElementById('sustain-output'),
    bitrate: document.getElementById('bitrate-select'),
    formatBadge: document.querySelector('.format-badge'),
    spectrum: document.querySelector('.hero-visual'),
    spectrumStatus: document.getElementById('spectrum-status'),
    spectrumColumns: [...document.querySelectorAll('.spectrum-column')],
    downloadArchive: document.getElementById('download-archive'),
    toneFrequency: document.getElementById('tone-frequency'),
    toneFrequencyRange: document.getElementById('tone-frequency-range'),
    toneStepDown: document.getElementById('tone-step-down'),
    toneStepUp: document.getElementById('tone-step-up'),
    toneToggle: document.getElementById('tone-toggle'),
    toneVolumeRange: document.getElementById('tone-volume-range'),
    toneVolumeOutput: document.getElementById('tone-volume-output'),
    toneStatus: document.getElementById('tone-status'),
    bandRecommendation: document.getElementById('band-recommendation'),
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('file-input'),
    notice: document.getElementById('notice'),
    queue: document.getElementById('queue'),
    trackList: document.getElementById('track-list'),
    trackCount: document.getElementById('track-count'),
    trackWord: document.getElementById('track-word'),
    clearAll: document.getElementById('clear-all'),
    processAll: document.getElementById('process-all')
  };
  const tracks = [];
  let analysisTools;
  const tone = { context: null, oscillator: null, gain: null, closing: null, motion: null, analyser: null };
  const customBand = get('custom-band');
  const bandLow = get('band-low');
  const bandHigh = get('band-high');
  const fine = [...document.querySelectorAll('.fine-range')];
  const defaults = Object.fromEntries(fine.map(input => [input.id, Number(input.defaultValue)]));
  const monoBass = get('mono-bass');
  const retuneBass = get('retune-bass');
  const retuneMode = get('retune-mode');
  const referenceBass = get('reference-bass');
  const smartBass = get('smart-bass');
  const screwedBass = get('screwed-bass');
  const transientBass = get('transient-bass');
  const adaptiveTail = get('adaptive-tail');
  const PREVIEW_SECONDS = 15;
  const SCREWED_SPEED = 0.862;
  const presetButtons = [...document.querySelectorAll('[data-preset]')];
  const quickFrequencies = get('quick-frequencies');
  const frequencyButtons = Array.from({ length: 41 }, (_, index) => {
    const hz = index + 20;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-button quick-hz';
    button.dataset.hz = String(hz);
    button.textContent = String(hz);
    button.setAttribute('aria-label', hz + ' Гц');
    button.setAttribute('aria-pressed', 'false');
    quickFrequencies.append(button);
    return button;
  });
  const quickStatus = get('quick-status');
  const shareUrl = get('share-url');
  const spectrumCompare = get('spectrum-compare');
  const spectrumLegend = get('spectrum-legend');
  const downloadSeparate = get('download-separate');
  const queueSize = get('queue-size');
  let selectedBand = processingBands[4];
  let targetCenter = null;
  let isCustom = false;
  let processing = false;
  let downloading = false;
  let previewJob = null;
  let noticeTimeout;
  const history = readStorage(HISTORY_KEY, []);
  const sessions = Array.isArray(history) ? history.slice(0, 40) : [];

  for (const column of elements.spectrumColumns) {
    const after = document.createElement('i');
    after.className = 'spectrum-after';
    after.hidden = true;
    column.append(after);
  }
  const microphone = setupMicrophone({
    frequency: () => Number(elements.toneFrequencyRange.value),
    onFrame: (node, width) => drawSpectrum([{ nodes: [node], after: false }], width, 'Микрофон · низкие частоты', false),
    onStop: () => setSpectrumIdle()
  });
  const excursion = setupExcursion(() => ({
    hz: Number(elements.toneFrequencyRange.value),
    playing: Boolean(tone.oscillator && tone.context?.state === 'running'),
    strength: Math.sqrt(toneLevel() / (TONE_MAX_PERCENT / 100)),
    motion: tone.motion, clock: tone.context?.currentTime, clockKey: tone.context,
    sampleRate: tone.context?.sampleRate,
    nodes: tone.analyser ? [{ analyser: tone.analyser }] : []
  }));
  const playback = new Playback({
    onBeforePlay: () => { previewPlayback.unload(); return stopTone(); },
    onFrame: (track, branches, width) => {
      const overlay = spectrumCompare.getAttribute('aria-pressed') === 'true' && Boolean(track.outputBlob) && (!track.outputSpeed || track.outputSpeed === 1);
      const visible = overlay ? branches : branches.filter(branch => branch.after === track.after);
      if (!microphone.active) drawSpectrum(visible, width, `${track.after ? 'После' : 'До'} · ${track.file.name}`, overlay);
      if (excursion.active) {
        const branch = visible.find(branch => branch.after === track.after);
        const nodes = branch?.nodes;
        if (microphone.active) nodes?.forEach(({ analyser, bins }) => analyser.getFloatFrequencyData(bins));
        excursion.update(nodes, width, track.after, {
          key: branch, sampleRate: playback.context?.sampleRate,
          clock: () => playback.context?.currentTime,
          active: () => playback.active === track && playback.context?.state === 'running',
          volume: () => Number(track.player.volume.value) * (branch?.gain?.gain?.value ?? 1)
        });
      }
    },
    onIdle: () => {
      excursion.idle();
      if (!microphone.active) setSpectrumIdle();
    },
    onError: error => notify(`Не удалось воспроизвести трек: ${error.message}`)
  });

  const previewPlayback = new Playback({
    onBeforePlay: () => { playback.pause(); return stopTone(); },
    onFrame: (clip, branches, width) => {
      if (!microphone.active) drawSpectrum(branches, width, 'Предпрослушивание · ' + clip.file.name, false);
      if (excursion.active) {
        const branch = branches.find(item => item.after === clip.after) || branches[0];
        const nodes = branch?.nodes;
        if (microphone.active) nodes?.forEach(({ analyser, bins }) => analyser.getFloatFrequencyData(bins));
        excursion.update(nodes, width, true, {
          key: branch, title: 'Предпрослушивание', sampleRate: previewPlayback.context?.sampleRate,
          clock: () => previewPlayback.context?.currentTime,
          active: () => previewPlayback.active === clip && previewPlayback.context?.state === 'running',
          volume: () => Number(clip.player.volume.value) * (branch?.gain?.gain?.value ?? 1)
        });
      }
    },
    onIdle: () => { excursion.idle(); if (!microphone.active) setSpectrumIdle(); },
    onError: error => notify('Не удалось воспроизвести предпрослушивание: ' + error.message)
  });

  function readStorage(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  function writeStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* The app remains usable when storage is disabled. */ }
  }

  function notify(message) {
    elements.notice.textContent = message;
    elements.notice.hidden = false;
    window.clearTimeout(noticeTimeout);
    noticeTimeout = window.setTimeout(() => {
      elements.notice.hidden = true;
    }, 6500);
  }

  function formatBytes(bytes) {
    return bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(0)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function pluralizeTracks(count) {
    const lastTwo = count % 100;
    const last = count % 10;
    if (lastTwo >= 11 && lastTwo <= 14) return 'треков';
    if (last === 1) return 'трек';
    if (last >= 2 && last <= 4) return 'трека';
    return 'треков';
  }

  function updateControls() {
    const pending = tracks.some(track => !track.invalid) && tracks.every(track => track.state !== 'checking');
    const completed = tracks.filter(track => track.outputBlob);
    const completedCount = completed.length;
    const hasTracks = tracks.length > 0;
    elements.queue.hidden = !hasTracks;
    elements.trackCount.textContent = String(tracks.length);
    elements.trackWord.textContent = pluralizeTracks(tracks.length);
    updateFineControls();
    get('session-list').querySelectorAll('button').forEach(button => { button.disabled = processing; });
    elements.processAll.disabled = processing || downloading || !pending;
    elements.processAll.querySelector('span:nth-child(2)').textContent = processing
      ? 'Идёт обработка…'
      : completedCount ? 'Обработать заново' : 'Обработать в MP3';
    const inputSize = tracks.reduce((bytes, track) => bytes + track.file.size, 0);
    const outputSize = completed.reduce((bytes, track) => bytes + track.outputBlob.size, 0);
    queueSize.textContent = `Исходники: ${formatBytes(inputSize)}${outputSize ? ` · MP3: ${formatBytes(outputSize)}` : ''}`;
    elements.downloadArchive.hidden = completedCount <= 3;
    elements.downloadArchive.disabled = processing || downloading;
    downloadSeparate.hidden = !completedCount;
    downloadSeparate.disabled = processing || downloading;
    elements.downloadArchive.textContent = `↓ Скачать ZIP · ${completedCount}`;
    elements.clearAll.disabled = processing || downloading;
    elements.fileInput.disabled = processing;
    elements.dropzone.classList.toggle('is-disabled', processing);
    elements.bandButtons.forEach(button => { button.disabled = processing; });
    elements.gain.disabled = processing;
    elements.attenuation.disabled = processing;
    elements.sustain.disabled = processing;
    elements.bitrate.disabled = processing;
    for (const control of [customBand, bandLow, bandHigh, monoBass, retuneBass, retuneMode, referenceBass, get('reset-fine'), ...presetButtons, ...frequencyButtons]) {
      control.disabled = processing;
    }
    elements.toneFrequencyRange.disabled = processing;
    elements.toneStepDown.disabled = processing;
    elements.toneStepUp.disabled = processing;
    elements.toneToggle.disabled = processing;
    elements.toneVolumeRange.disabled = processing;
    elements.trackList.querySelectorAll('.track-remove').forEach(button => { button.disabled = processing || downloading; });
    updateReferenceOptions();
    for (const track of tracks) {
      if (track.previewButton) track.previewButton.disabled = processing || downloading || track.state === 'checking' || Boolean(track.invalid);
    }
    analysisTools?.refresh();
  }

  function getBandId(band) {
    return `${band.low}-${band.high}`;
  }

  function findBandForFrequency(frequency) {
    const containingBand = processingBands.find(band => frequency >= band.low && frequency <= band.high);
    if (containingBand) return { band: containingBand, isNearest: false };

    const nearestBand = processingBands.reduce((nearest, band) => {
      const distance = frequency < band.low ? band.low - frequency : frequency - band.high;
      if (distance < nearest.distance) return { band, distance };
      return nearest;
    }, { band: processingBands[0], distance: Infinity });
    return { band: nearestBand.band, isNearest: true };
  }

  function selectBand(band, frequency, isManual = false, isNearest = false, custom = false, center = null) {
    selectedBand = band;
    isCustom = custom;
    targetCenter = Number.isFinite(center) && center >= band.low && center <= band.high ? center : null;
    const bandId = getBandId(band);
    elements.bandButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(!custom && button.dataset.band === bandId));
    });
    customBand.setAttribute('aria-pressed', String(custom));
    if (custom) {
      bandLow.value = band.low;
      bandHigh.value = band.high;
    }
    const range = `${band.low}–${band.high} Hz`;
    elements.bandRecommendation.textContent = isManual
      ? `Выбрано вручную: ${range} · цель ${targetCenter ?? (band.low + band.high) / 2} Гц`
      : `${frequency} Hz → автоматически выбрана полоса ${range}${isNearest ? ' (ближайшая из списка)' : ''}`;
  }

  function updateToneFrequency(value) {
    const frequency = bounded(value, Number(elements.toneFrequencyRange.value), 20, 60);
    elements.toneFrequencyRange.value = String(frequency);
    elements.toneFrequency.value = String(frequency);
    if (tone.oscillator && tone.context) {
      const now = tone.context.currentTime;
      tone.motion = retargetToneMotion(tone.motion, now, frequency);
      tone.oscillator.frequency.setTargetAtTime(frequency, now, 0.015);
      elements.toneStatus.textContent = `Синусоидальный тон ${frequency} Hz включён. Начинай с низкой громкости.`;
    }
    const { band, isNearest } = findBandForFrequency(frequency);
    selectBand(band, frequency, false, isNearest);
    saveSettings();
  }

  function toneLevel() {
    return bounded(elements.toneVolumeRange.value, 5, 0, TONE_MAX_PERCENT) / 100;
  }

  function updateToneVolume() {
    const gainValue = toneLevel();
    const percent = Math.round(gainValue * 100);
    const dbfs = percent ? (20 * Math.log10(gainValue)).toFixed(1) : '−∞';
    elements.toneVolumeOutput.value = percent + '% · ' + dbfs + ' dBFS';
    if (tone.gain && tone.context) {
      const now = tone.context.currentTime;
      const level = tone.gain.gain;
      if (typeof level.cancelAndHoldAtTime === 'function') level.cancelAndHoldAtTime(now);
      else level.cancelScheduledValues(now);
      level.setTargetAtTime(gainValue, now, 0.02);
    }
  }

  async function stopTone(immediate = false) {
    if (!tone.context) return tone.closing;
    const { context, oscillator, gain, analyser } = tone;
    tone.motion = null;
    tone.analyser = null;
    tone.context = null;
    tone.oscillator = null;
    tone.gain = null;
    elements.toneToggle.setAttribute('aria-pressed', 'false');
    elements.toneToggle.innerHTML = '<span aria-hidden="true">▶</span> Включить тон';
    elements.toneStatus.textContent = 'Тон выключен. Начинай с низкой громкости и сравнивай отклик.';
    const completion = (async () => {
      if (oscillator && gain && !immediate && context.state === 'running') {
        const now = context.currentTime;
        const level = gain.gain;
        if (typeof level.cancelAndHoldAtTime === 'function') level.cancelAndHoldAtTime(now);
        else {
          const current = level.value;
          level.cancelScheduledValues(now);
          level.setValueAtTime(current, now);
        }
        level.linearRampToValueAtTime(0, now + 0.035);
        oscillator.stop(now + 0.04);
        await new Promise(resolve => setTimeout(resolve, 50));
      } else if (oscillator) {
        try { oscillator.stop(); } catch { /* Already stopped. */ }
      }
      oscillator?.disconnect();
      gain?.disconnect();
      analyser?.disconnect();
      if (context.state !== 'closed') {
        try { await context.close(); } catch { /* Browser already released the context. */ }
      }
    })();
    tone.closing = completion;
    try { await completion; } finally {
      if (tone.closing === completion) tone.closing = null;
    }
  }

  async function toggleTone() {
    if (tone.context) {
      await stopTone();
      return;
    }
    if (tone.closing || processing) return;
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) {
      notify('Этот браузер не поддерживает генерацию звука.');
      return;
    }
    let context;
    try {
      playback.pause();
      previewPlayback.unload();
      elements.toneVolumeRange.value = String(Math.min(TONE_START_MAX_PERCENT, Math.round(toneLevel() * 100)));
      updateToneVolume();
      context = new AudioContextConstructor();
      tone.context = context;
      await context.resume();
      if (tone.context !== context) return;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = Number(elements.toneFrequencyRange.value);
      gain.gain.value = 0;
      tone.oscillator = oscillator;
      tone.gain = gain;
      oscillator.connect(gain).connect(context.destination);
      // Read the actual signal after the gain without adding another audible
      // output connection. Browsers/mocks lacking the analyser use a labelled fallback.
      if (typeof context.createAnalyser === 'function') {
        try {
          const analyser = context.createAnalyser();
          analyser.fftSize = 4096;
          gain.connect(analyser);
          tone.analyser = analyser;
        } catch { /* Tone remains usable if visual analysis is unsupported. */ }
      }
      const now = context.currentTime;
      tone.motion = retargetToneMotion(null, now, Number(elements.toneFrequencyRange.value));
      gain.gain.setValueAtTime(0, now);
      oscillator.start(now);
      gain.gain.linearRampToValueAtTime(toneLevel(), now + 0.075);
      elements.toneToggle.setAttribute('aria-pressed', 'true');
      elements.toneToggle.innerHTML = '<span aria-hidden="true">■</span> Выключить тон';
      elements.toneStatus.textContent = `Синусоидальный тон ${elements.toneFrequency.value} Hz включён. Начинай с низкой громкости.`;
    } catch (error) {
      if (context && tone.context !== context) return;
      await stopTone();
      notify(error instanceof Error ? `Не удалось включить генератор: ${error.message}` : 'Не удалось включить генератор.');
    }
  }

  function setProgress(track, value, label) {
    track.progress = Math.max(0, Math.min(100, value));
    track.progressFill.style.width = `${track.progress}%`;
    track.progressValue.textContent = `${Math.round(track.progress)}%`;
    track.progressLabel.textContent = label;
  }

  function setTrackState(track, state) {
    track.state = state;
    track.card.dataset.state = state;
    playback.update(track);
    updateControls();
  }

  function setSpectrumIdle() {
    elements.spectrum.dataset.playing = 'false';
    elements.spectrumStatus.textContent = 'Включи трек для живого спектра';
    spectrumLegend.hidden = true;
    elements.spectrumColumns.forEach(column => {
      column.querySelector('i').style.height = '5%';
      column.querySelector('.spectrum-after').hidden = true;
    });
  }

  function drawSpectrum(branches, width, label, overlay) {
    branches.forEach(({ nodes }) => {
      nodes.forEach(({ analyser, bins }) => analyser.getFloatFrequencyData(bins));
    });
    elements.spectrum.dataset.playing = 'true';
    if (elements.spectrumStatus.textContent !== label) elements.spectrumStatus.textContent = label;
    spectrumLegend.hidden = !overlay;
    elements.spectrumColumns.forEach((column, index) => {
      const center = SPECTRUM_FREQUENCIES[index];
      const low = center - 2;
      const high = center + 2;
      const bars = column.querySelectorAll('i');
      bars[1].hidden = !overlay;
      branches.forEach(({ nodes, after }) => {
        const level = Math.max(0, Math.min(1, (db(analyserPower(nodes, width, low, high)) + 85) / 60));
        bars[overlay && after ? 1 : 0].style.height = `${5 + level * 79}%`;
      });
    });
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let index = 0; index < bytes.length; index += 1) {
      crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function safeFilename(name) {
    return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '') || 'track.mp3';
  }

  async function createZip(entries) {
    if (entries.length > 65535) throw new Error('В ZIP-архив можно добавить не более 65 535 треков.');
    const encoder = new TextEncoder();
    const payload = [];
    const directory = [];
    const usedNames = new Set();
    let offset = 0;
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
    const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

    for (const entry of entries) {
      let filename = safeFilename(entry.name);
      const extensionIndex = filename.lastIndexOf('.');
      const stem = extensionIndex > 0 ? filename.slice(0, extensionIndex) : filename;
      const extension = extensionIndex > 0 ? filename.slice(extensionIndex) : '';
      let duplicate = 2;
      while (usedNames.has(filename.toLowerCase())) {
        filename = `${stem} (${duplicate})${extension}`;
        duplicate += 1;
      }
      usedNames.add(filename.toLowerCase());

      const nameBytes = encoder.encode(filename);
      const data = new Uint8Array(await entry.blob.arrayBuffer());
      if (data.length > 0xffffffff || offset + data.length > 0xffffffff) {
        throw new Error('Размер ZIP-архива превышает ограничение формата.');
      }
      const checksum = crc32(data);
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const localView = new DataView(localHeader.buffer);
      localView.setUint32(0, 0x04034b50, true);
      localView.setUint16(4, 20, true);
      localView.setUint16(6, 0x0800, true);
      localView.setUint16(8, 0, true);
      localView.setUint16(10, dosTime, true);
      localView.setUint16(12, dosDate, true);
      localView.setUint32(14, checksum, true);
      localView.setUint32(18, data.length, true);
      localView.setUint32(22, data.length, true);
      localView.setUint16(26, nameBytes.length, true);
      localHeader.set(nameBytes, 30);
      payload.push(localHeader, entry.blob);

      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const centralView = new DataView(centralHeader.buffer);
      centralView.setUint32(0, 0x02014b50, true);
      centralView.setUint16(4, 20, true);
      centralView.setUint16(6, 20, true);
      centralView.setUint16(8, 0x0800, true);
      centralView.setUint16(10, 0, true);
      centralView.setUint16(12, dosTime, true);
      centralView.setUint16(14, dosDate, true);
      centralView.setUint32(16, checksum, true);
      centralView.setUint32(20, data.length, true);
      centralView.setUint32(24, data.length, true);
      centralView.setUint16(28, nameBytes.length, true);
      centralView.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);
      directory.push(centralHeader);
      offset += localHeader.length + data.length;
    }

    const directorySize = directory.reduce((size, header) => size + header.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, entries.length, true);
    endView.setUint16(10, entries.length, true);
    endView.setUint32(12, directorySize, true);
    endView.setUint32(16, offset, true);
    return new Blob([...payload, ...directory, end], { type: 'application/zip' });
  }

  async function triggerDownload(url, filename, blob) {
    if (window.LowEndAndroid && blob) {
      const bridge = window.LowEndAndroid;
      if (!bridge.beginDownload(filename, blob.type)) throw new Error('Не удалось создать файл.');
      try {
        for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
          const part = blob.slice(offset, offset + 256 * 1024);
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(part);
          });
          if (!bridge.writeDownload(base64)) throw new Error('Не удалось записать файл.');
        }
        if (!bridge.finishDownload(true)) throw new Error('Не удалось сохранить файл.');
      } catch (error) {
        bridge.finishDownload(false);
        throw error;
      }
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function downloadMany() {
    if (downloading || processing) return;
    downloading = true;
    updateControls();
    try {
      for (const track of tracks.filter(item => item.outputBlob)) {
        await triggerDownload(track.outputUrl, track.outputName, track.outputBlob);
      }
      if (!window.LowEndAndroid) notify('Если браузер запросит разрешение на несколько скачиваний, нажми «Разрешить».');
    } catch (error) {
      notify(error.message);
    } finally {
      downloading = false;
      updateControls();
    }
  }

  async function downloadArchive() {
    const completed = tracks.filter(track => track.outputBlob);
    if (downloading || completed.length <= 3) return;
    downloading = true;
    updateControls();
    elements.downloadArchive.textContent = 'Создаём архив…';
    try {
      const archive = await createZip(completed.map(track => ({
        blob: track.outputBlob,
        name: track.outputName
      })));
      const url = URL.createObjectURL(archive);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      await triggerDownload(url, 'LOW-END-LAB-processed-tracks.zip', archive);
      notify(`Архив готов · ${completed.length} обработанных треков`);
    } catch (error) {
      notify(error instanceof Error ? `Не удалось собрать ZIP: ${error.message}` : 'Не удалось собрать ZIP-архив.');
    } finally {
      downloading = false;
      updateControls();
    }
  }

  function createTrack(file) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const card = document.createElement('article');
    card.className = 'track-card';
    card.dataset.state = 'checking';

    const head = document.createElement('div');
    head.className = 'track-head';
    const number = document.createElement('span');
    number.className = 'track-number';
    number.textContent = String(tracks.length + 1).padStart(2, '0');
    const identity = document.createElement('div');
    identity.className = 'track-identity';
    const name = document.createElement('span');
    name.className = 'track-name';
    name.textContent = file.name;
    const meta = document.createElement('span');
    meta.className = 'track-meta';
    const format = file.name.split('.').at(-1).toUpperCase();
    meta.textContent = `${formatBytes(file.size)} · ${format} · читаем длительность…`;
    identity.append(name, meta);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'track-remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Удалить ${file.name}`);
    remove.addEventListener('click', () => removeTrack(id));
    head.append(number, identity, remove);

    const sourceRow = document.createElement('div');
    sourceRow.className = 'track-source';

    const previewRow = document.createElement('div');
    previewRow.className = 'track-preview';
    const previewButton = document.createElement('button');
    previewButton.type = 'button';
    previewButton.className = 'tool-button preview-button';
    previewButton.textContent = 'Предпрослушать 15 с';
    previewButton.setAttribute('aria-label', 'Подготовить предпрослушивание: ' + file.name);
    const previewStatus = document.createElement('span');
    previewStatus.className = 'preview-status';
    previewStatus.setAttribute('aria-live', 'polite');
    const previewReady = document.createElement('div');
    previewReady.className = 'track-source preview-ready';
    previewReady.hidden = true;
    previewRow.append(previewButton, previewStatus, previewReady);

    const progress = document.createElement('div');
    progress.className = 'track-progress';
    const progressHead = document.createElement('div');
    progressHead.className = 'track-progress-head';
    const progressLabel = document.createElement('span');
    progressLabel.textContent = 'Читаем параметры файла…';
    const progressValue = document.createElement('span');
    progressValue.className = 'track-progress-value';
    progressValue.textContent = '0%';
    progressHead.append(progressLabel, progressValue);
    const progressTrack = document.createElement('div');
    progressTrack.className = 'track-progress-track';
    const progressFill = document.createElement('span');
    progressFill.className = 'track-progress-fill';
    progressTrack.append(progressFill);
    progress.append(progressHead, progressTrack);

    card.append(head, sourceRow, previewRow, progress);
    elements.trackList.append(card);

    const track = {
      id, file, card, meta, format, progressFill, progressLabel, progressValue,
      previewButton, previewStatus, previewReady,
      outputUrl: null, outputBlob: null, outputName: null, state: 'checking'
    };
    tracks.push(track);
    playback.attach(track, sourceRow);
    previewButton.addEventListener('click', () => void generatePreview(track));
    updateControls();
    void inspectTrack(track);
  }

  function inspectTrack(track) {
    const metadata = document.createElement('audio');
    metadata.preload = 'metadata';
    const url = URL.createObjectURL(track.file);
    let read = false;
    const timeout = setTimeout(() => void finish(), 6000);
    async function finish(duration) {
      if (read) return;
      read = true;
      clearTimeout(timeout);
      URL.revokeObjectURL(url);
      metadata.removeAttribute('src');
      metadata.load();
      if (!tracks.includes(track)) return;
      try {
        const length = Number.isFinite(duration) && duration > 0
          ? duration : (await decodeAudio(track.file)).duration;
        if (!length || length > MAX_DURATION_SECONDS + 0.05) throw new Error('Длительность трека превышает 5 минут.');
        if (!tracks.includes(track)) return;
        const seconds = Math.round(length);
        const bitrate = Math.round(track.file.size * 8 / length / 1000);
        track.duration = length;
        track.inputMeta = `${track.format} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ≈ ${bitrate} кбит/с · ${formatBytes(track.file.size)}`;
        track.meta.textContent = track.inputMeta;
        setTrackState(track, 'queued');
        setProgress(track, 0, 'Готов к обработке');
      } catch (error) {
        if (!tracks.includes(track)) return;
        track.invalid = true;
        setTrackState(track, 'error');
        setProgress(track, 0, error.name === 'EncodingError'
          ? `Браузер не смог открыть ${track.format}. Проверь кодек или конвертируй файл в WAV.`
          : error.message);
      }
    }
    metadata.addEventListener('loadedmetadata', () => void finish(metadata.duration), { once: true });
    metadata.addEventListener('error', () => void finish(), { once: true });
    track.cancelInspection = () => {
      read = true;
      clearTimeout(timeout);
      URL.revokeObjectURL(url);
      metadata.removeAttribute('src');
      metadata.load();
    };
    metadata.src = url;
  }

  function removeTrack(id) {
    if (processing || downloading) return;
    const index = tracks.findIndex(track => track.id === id);
    if (index < 0) return;
    const [track] = tracks.splice(index, 1);
    if (previewJob?.owner === track) clearPreview();
    if (playback.active === track) playback.unload();
    track.cancelInspection?.();
    if (track.outputUrl) URL.revokeObjectURL(track.outputUrl);
    track.card.remove();
    tracks.forEach((item, position) => {
      item.card.querySelector('.track-number').textContent = String(position + 1).padStart(2, '0');
    });
    updateControls();
  }

  function addFiles(fileList) {
    if (processing) return;
    const files = [...fileList];
    if (!files.length) return;

    let added = 0;
    const errors = [];
    for (const file of files) {
      if (!/\.(mp3|wav|m4a|flac)$/i.test(file.name)) {
        errors.push(`${file.name}: выбери MP3, WAV, M4A или FLAC.`);
        continue;
      }
      if (file.size === 0) {
        errors.push(`${file.name}: файл пустой.`);
        continue;
      }
      const isMp3 = /\.mp3$/i.test(file.name);
      if (file.size > (isMp3 ? MAX_MP3_BYTES : MAX_OTHER_BYTES)) {
        errors.push(`${file.name}: размер превышает ${isMp3 ? 15 : 128} МБ.`);
        continue;
      }
      createTrack(file);
      added += 1;
    }

    if (errors.length) {
      const firstErrors = errors.slice(0, 3).join(' ');
      notify(`${added ? `Добавлено: ${added}. ` : ''}${firstErrors}${errors.length > 3 ? ` Ещё файлов с ошибками: ${errors.length - 3}.` : ''}`);
    } else if (added) {
      elements.notice.hidden = true;
    }
  }

  function settingsFromControls() {
    const { low, high } = selectedBand;
    const reference = retuneBass.checked && retuneMode.value === 'replace' && referenceBass.checked;
    return {
      ...Object.fromEntries(fine.map(input => [input.id, Number(input.value)])),
      band: getBandId(selectedBand), custom: isCustom, low, high,
      center: targetCenter ?? (low + high) / 2,
      gain: Number(elements.gain.value),
      attenuation: Number(elements.attenuation.value),
      sustainMs: Number(elements.sustain.value),
      bitrate: Number(elements.bitrate.value) || DEFAULT_OUTPUT_BITRATE,
      mono: monoBass.checked,
      retune: retuneBass.checked ? retuneMode.value : '',
      reference,
      smart: reference && smartBass.checked,
      screwed: reference && screwedBass.checked,
      transients: reference && transientBass.checked,
      adaptiveTail: reference && adaptiveTail.checked
    };
  }

  function updateFineControls() {
    const disabled = {
      synth: !retuneBass.checked, attack: !retuneBass.checked, release: !retuneBass.checked,
      remove: !retuneBass.checked || retuneMode.value !== 'replace',
      monoHz: !monoBass.checked, wet: Number(elements.sustain.value) === 0
    };
    for (const input of fine) {
      input.disabled = processing || Boolean(disabled[input.id]);
      let label = input.value + ' ' + input.dataset.unit;
      if (input.id === 'subsonic' && input.value === '0') label = 'Выкл.';
      if (input.id === 'monoHz' && input.value === '0') label = 'Авто';
      get(input.id + '-value').value = label;
      input.setAttribute('aria-valuetext', label);
    }
  }

  function updateReferenceOptions() {
    const referenceAvailable = retuneBass.checked && retuneMode.value === 'replace';
    const active = referenceAvailable && referenceBass.checked;
    referenceBass.disabled = processing || !referenceAvailable;
    smartBass.disabled = screwedBass.disabled = transientBass.disabled = adaptiveTail.disabled = processing || !active;
    get('reference-advanced').hidden = !active;
    if (!active) smartBass.checked = screwedBass.checked = transientBass.checked = adaptiveTail.checked = false;
  }

  function saveSettings() {
    updateFineControls();
    updateQuickControls();
    elements.gainOutput.textContent = `+${elements.gain.value}`;
    const attenuation = Number(elements.attenuation.value);
    elements.attenuationOutput.value = `${attenuation ? `−${attenuation}` : '0'} dB`;
    elements.sustainOutput.value = `${elements.sustain.value} ms`;
    elements.formatBadge.textContent = `MP3 · ${elements.bitrate.value} KBPS`;
    get('retune-options').hidden = !retuneBass.checked;
    const referenceAvailable = retuneBass.checked && retuneMode.value === 'replace';
    get('reference-option').hidden = !referenceAvailable;
    referenceBass.disabled = processing || !referenceAvailable;
    if (!referenceAvailable) referenceBass.checked = false;
    updateReferenceOptions();
    get('retune-tip').hidden = !retuneBass.checked;
    get('bass-target').textContent = retuneBass.checked
      ? `Если баса в полосе мало, добавится ${settingsFromControls().center} Гц в ритме трека.`
      : 'Включи перенастройку, если усиление почти не меняет звучание баса.';
    shareUrl.hidden = true;
    writeStorage(SETTINGS_KEY, settingsFromControls());
  }

  function bounded(value, fallback, min, max, step = 1) {
    if (value === undefined || value === null || value === '') return fallback;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max) return fallback;
    return Math.round(number / step) * step;
  }

  function bandFromId(id) {
    const match = /^(\d{2,3})-(\d{2,3})$/.exec(id);
    if (!match) return null;
    const low = Number(match[1]);
    const high = Number(match[2]);
    return low >= 20 && high <= 100 && high - low >= 2 ? { low, high } : null;
  }

  function applySettings(values) {
    const current = settingsFromControls();
    for (const input of fine) {
      input.value = bounded(values[input.id], current[input.id], +input.min, +input.max, +input.step);
    }
    const band = bandFromId(values.band);
    if (band) {
      const standard = processingBands.some(item => getBandId(item) === getBandId(band));
      const center = bounded(values.center, (band.low + band.high) / 2, band.low, band.high, 0.5);
      selectBand(band, null, true, false, !standard || values.custom === true || values.custom === '1', center);
    }
    elements.gain.value = bounded(values.gain, current.gain, 0, 12);
    elements.attenuation.value = bounded(values.attenuation, current.attenuation, 0, 12);
    elements.sustain.value = bounded(values.sustainMs, current.sustainMs, 0, 500, 25);
    if ([128, 192, 256, 320].includes(Number(values.bitrate))) elements.bitrate.value = values.bitrate;
    if ([true, false, '1', '0'].includes(values.mono)) monoBass.checked = values.mono === true || values.mono === '1';
    if (['', 'add', 'replace'].includes(values.retune)) {
      retuneBass.checked = Boolean(values.retune);
      if (values.retune) retuneMode.value = values.retune;
    }
    if ([true, false, '1', '0'].includes(values.reference)) {
      referenceBass.checked = values.reference === true || values.reference === '1';
    } else if ('band' in values || 'retune' in values) referenceBass.checked = false;
    for (const [key, control] of [['smart', smartBass], ['screwed', screwedBass], ['transients', transientBass], ['adaptiveTail', adaptiveTail]]) {
      if ([true, false, '1', '0'].includes(values[key])) control.checked = values[key] === true || values[key] === '1';
      else if ('band' in values || 'retune' in values || 'reference' in values) control.checked = false;
    }
    updateReferenceOptions();
    saveSettings();
  }

  function presetValues(name) {
    const profile = PRESETS[name];
    if (!profile) return null;
    const center = settingsFromControls().center;
    return {
      ...defaults, reference: false, smart: false, screwed: false, transients: false, adaptiveTail: false, bitrate: DEFAULT_OUTPUT_BITRATE, ...profile,
      subsonic: name === 'light' ? 0 : Math.min(25, Math.max(0, Math.floor(center - 6)))
    };
  }

  function updateQuickControls() {
    const current = settingsFromControls();
    for (const button of frequencyButtons) {
      button.setAttribute('aria-pressed', String(current.center === Number(button.dataset.hz)));
    }
    let active = '';
    for (const button of presetButtons) {
      const key = button.dataset.preset;
      const profile = presetValues(key);
      const matches = Boolean(profile) && Object.entries(profile).every(([key, value]) => current[key] === value);
      button.setAttribute('aria-pressed', String(matches));
      if (matches) active = key;
    }
    if(document.querySelector("#dial")) document.querySelector("#dial").value=current.center;
    quickStatus.textContent = current.center + ' Гц · ' + (active ? PRESET_NAMES[active] : current.reference ? ('Ручные параметры · ' + (current.smart ? 'умный ребасс' : 'ребасс по примеру') + (current.screwed ? ' · Screwed' : '')) : 'Ручные параметры') + ' · полоса ' + current.low + '–' + current.high + ' Гц';
  }

  function chooseFrequency(hz) {
    if (processing || !Number.isInteger(hz) || hz < 20 || hz > 60) return;
    const active = presetButtons.find(button => button.getAttribute('aria-pressed') === 'true')?.dataset.preset;
    const band = { low: Math.max(20, hz - 2), high: hz + 2 };
    const standard = processingBands.some(item => getBandId(item) === getBandId(band));
    selectBand(band, null, true, false, !standard, hz);
    if (active) applySettings(presetValues(active));
    else saveSettings();
  }

  function setCustomBand() {
    const band = bandFromId(`${bandLow.value}-${bandHigh.value}`);
    if (!band) {
      notify('Укажи диапазон от 20 до 100 Гц шириной хотя бы 2 Гц.');
      return;
    }
    selectBand(band, null, true, false, true);
    saveSettings();
  }

  async function shareSettings() {
    const settings = settingsFromControls();
    const url = new URL(window.LowEndAndroid ? 'https://vipigorek.github.io/roblox-stats/' : location.href);
    url.search = '';
    url.hash = '';
    for (const key of ['band', 'center', 'custom', 'gain', 'attenuation', 'sustainMs', 'bitrate', 'mono', 'retune', 'reference', 'smart', 'screwed', 'transients', 'adaptiveTail', ...Object.keys(defaults)]) {
      const value = settings[key];
      url.searchParams.set(key, typeof value === 'boolean' ? Number(value) : value);
    }
    shareUrl.value = url.href;
    shareUrl.hidden = false;
    try {
      await navigator.clipboard.writeText(url.href);
      notify('Ссылка на настройки скопирована.');
    } catch {
      shareUrl.focus();
      shareUrl.select();
      notify('Скопируй выделенную ссылку.');
    }
  }

  function settingsDescription(settings) {
    const bass = (settings.mono ? ' · моно-низ' : '') + (settings.reference && settings.transients ? ' · сохранение удара' : '') + (settings.reference && settings.adaptiveTail ? ' · адаптивный хвост' : '');
    const retune = settings.reference ? (' · ' + (settings.smart ? 'умный ребасс' : 'ребасс по примеру') + (settings.screwed ? ' · Screwed (скорость 86,2%; темп и высота снижены)' : ' (без изменения темпа)')) : settings.retune ? ` · перенастройка (${settings.retune === 'replace' ? 'замена' : 'подмешивание'})` : '';
    const extra = fine.filter(input => settings[input.id] != null && settings[input.id] !== defaults[input.id])
      .map(input => ' · ' + input.labels[0].textContent + ' ' + settings[input.id] + ' ' + input.dataset.unit).join('');
    return `${settings.band.replace('-', '–')} Гц${Number.isFinite(settings.center) ? ` (цель ${settings.center} Гц)` : ''} · +${settings.gain} дБ · вне полосы −${settings.attenuation} дБ · хвост ${settings.sustainMs} мс · ${settings.bitrate} кбит/с${bass}${retune}${extra}`;
  }

  function renderHistory() {
    const rows = sessions.filter(entry => entry?.settings?.band && Number.isFinite(entry.date)).map(entry => {
      const row = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = entry.name;
      const details = document.createElement('span');
      details.textContent = `${new Date(entry.date).toLocaleString('ru-RU')} · ${settingsDescription(entry.settings)}`;
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'tool-button';
      restore.textContent = 'Применить настройки';
      restore.disabled = processing;
      restore.addEventListener('click', () => {
        if (processing) return;
        applySettings({ ...defaults, ...entry.settings });
        notify('Настройки применены. Запусти обработку, чтобы услышать результат.');
      });
      row.append(title, details, restore);
      return row;
    });
    get('session-list').replaceChildren(...rows);
    get('history-empty').hidden = Boolean(rows.length);
  }

  function addToHistory(track, settings) {
    sessions.unshift({ name: track.file.name, settings, date: Date.now() });
    sessions.splice(40);
    writeStorage(HISTORY_KEY, sessions);
    renderHistory();
  }

  // The preview has its own lifecycle, worker and controls. It never writes
  // track.outputBlob, output history, main progress, or any downloadable file.
  function clearPreview() {
    const job = previewJob;
    if (!job) return;
    previewJob = null;
    job.cancel?.();
    job.worker?.terminate();
    previewPlayback.unload();
    job.owner.previewReady.replaceChildren();
    job.owner.previewReady.hidden = true;
    job.owner.previewButton.textContent = 'Предпрослушать 15 с';
    job.owner.previewButton.setAttribute('aria-label', 'Подготовить предпрослушивание: ' + job.owner.file.name);
    job.owner.previewStatus.textContent = '';
  }

  function runPreviewWorker(job, channels, settings) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./audio-worker.js', import.meta.url));
      job.worker = worker;
      job.cancel = () => reject(new DOMException('Предпрослушивание отменено.', 'AbortError'));
      worker.onmessage = ({ data: result }) => {
        if (previewJob !== job) return;
        if (result.progress !== undefined) {
          job.owner.previewStatus.textContent = 'Обрабатываем фрагмент… ' + Math.round(result.progress) + '%';
        } else if (result.error) reject(new Error(result.error));
        else resolve(result);
      };
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error(event.message || 'Обработчик предпрослушивания недоступен.'));
      };
      worker.onmessageerror = () => reject(new Error('Ошибка предпрослушивания.'));
      worker.postMessage({ channels, settings }, channels.map(channel => channel.buffer));
    });
  }

  async function generatePreview(track) {
    if (processing || downloading || track.invalid || track.state === 'checking') return;
    if (previewJob?.owner === track && previewJob.pending) {
      clearPreview();
      return;
    }
    clearPreview();
    const settings = settingsFromControls();
    const sourcePosition = Math.max(0, track.position * (track.after ? (track.outputSpeed || 1) : 1));
    const job = { owner: track, pending: true, worker: null, cancel: null };
    previewJob = job;
    track.previewButton.textContent = 'Отменить фрагмент';
    track.previewButton.setAttribute('aria-label', 'Отменить предпрослушивание: ' + track.file.name);
    track.previewStatus.textContent = 'Читаем текущую позицию…';
    try {
      // Only a short input slice is sent to the DSP. For Screwed, 12.9 s of
      // source gives at most 15 s of slowed output.
      const speed = settings.screwed ? SCREWED_SPEED : 1;
      const decoded = await decodeAudio(track.file);
      if (previewJob !== job || !tracks.includes(track)) return;
      const tail = Math.max(0, settings.sustainMs || 0) / 1000;
      const count = Math.min(decoded.length, Math.max(1, Math.floor((PREVIEW_SECONDS - tail) * speed * SAMPLE_RATE)));
      const first = Math.max(0, Math.min(decoded.length - count, Math.floor(sourcePosition * SAMPLE_RATE)));
      const channels = stereoChannels(decoded, first, first + count);
      const result = await runPreviewWorker(job, channels, settings);
      if (previewJob !== job || !tracks.includes(track)) return;
      if (!(result.blob instanceof Blob) || !result.blob.size || !Number.isSafeInteger(result.outputSamples) || result.outputSamples < 1) throw new Error('Пустой результат предпрослушивания.');
      const previewSamples = Math.min(result.outputSamples, PREVIEW_SECONDS * SAMPLE_RATE);
      const clip = {
        file: new File([result.blob], track.file.name + ' · фрагмент', { type: 'audio/mpeg' }),
        duration: previewSamples / SAMPLE_RATE, previewSamples, previewEncodedSamples: result.outputSamples,
        state: 'queued'
      };
      previewPlayback.attach(clip, track.previewReady);
      clip.player.volume.value = '0.1';
      clip.player.volume.max = '0.5';
      clip.player.volume.setAttribute('aria-label', 'Громкость предпрослушивания (ограничена 50%)');
      track.previewReady.hidden = false;
      track.previewStatus.textContent = 'Готово: с ' + (first / SAMPLE_RATE).toFixed(1) + ' с · ' + (previewSamples / SAMPLE_RATE).toFixed(1) + ' с. Нажми «Играть».';
      track.previewButton.textContent = 'Обновить фрагмент';
      track.previewButton.setAttribute('aria-label', 'Обновить предпрослушивание: ' + track.file.name);
      job.pending = false;
      job.cancel = null;
    } catch (error) {
      if (previewJob !== job) return;
      track.previewStatus.textContent = 'Не удалось подготовить фрагмент: ' + error.message;
      track.previewButton.textContent = 'Повторить';
      track.previewButton.setAttribute('aria-label', 'Повторить предпрослушивание: ' + track.file.name);
      job.pending = false;
      job.cancel = null;
    } finally {
      job.worker?.terminate();
      job.worker = null;
    }
  }

  function runWorker(worker, data, track) {
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data: result }) => {
        if (result.progress !== undefined) setProgress(track, result.progress, result.label);
        else if (result.error) reject(new Error(result.error));
        else resolve(result);
      };
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error(event.message || 'Не удалось запустить обработчик аудио.'));
      };
      worker.onmessageerror = () => reject(new Error('Не удалось получить результат обработки.'));
      worker.postMessage(data, data.channels.map(channel => channel.buffer));
    });
  }

  function checkDecodedPeak(buffer) {
    let peak = 0, clipped = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const samples = buffer.getChannelData(ch);
      for (let i = 0; i < samples.length; i++) {
        const value = Math.abs(samples[i]);
        if (!Number.isFinite(value)) throw new Error('В декодированном MP3 обнаружены некорректные отсчёты.');
        peak = Math.max(peak, value);
        if (value >= 1) clipped++;
      }
    }
    return {peak, clipped};
  }

  function nextOutputTrim(peak, clipped, current, attempt) {
    if (attempt >= 2 || (peak <= 0.95 && !clipped)) return null;
    const correction = Math.max(0.5, 20 * Math.log10(Math.max(peak, 1e-8) / 0.89) + 0.3);
    const next = Math.min(24, Math.ceil((current + correction) * 10) / 10);
    return next > current ? next : null;
  }

  function showResult(track, result, after, settings, quality) {
    const { before, blob, outputSamples, sourceHz } = result;
    const output = document.createElement('div');
    output.className = 'track-output';
    const details = document.createElement('span');
    details.className = 'track-output-label';
    details.textContent = settingsDescription(settings);
    const measured = document.createElement('span');
    measured.className = 'track-measurement';
    measured.title = 'Сравнение RMS в выбранной полосе по двум каналам, по фактически декодированным версиям. При замедлении сравниваются сигналы разной длительности.';
    const beforeDb = db(before);
    const afterDb = db(after);
    const delta = afterDb - beforeDb;
    if (beforeDb < -85) {
      measured.textContent = afterDb < -85
        ? 'Уровень в полосе ниже −85 dBFS в обеих версиях.'
        : `Уровень в полосе: ниже −85 → ${afterDb.toFixed(1)} dBFS`;
    } else if (afterDb < -85) {
      measured.textContent = `Уровень в полосе: ${beforeDb.toFixed(1)} → ниже −85 dBFS`;
    } else {
      measured.textContent = `Изменение в полосе: ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} дБ (${beforeDb.toFixed(1)} → ${afterDb.toFixed(1)} dBFS)`;
    }
    if (sourceHz && settings.retune === 'replace') measured.textContent += ` · адаптивная замена → ${settings.center} Гц`;
    else if (sourceHz) measured.textContent += ` · бас ${sourceHz} → ${settings.center} Гц`;
    else if (settings.retune && !settings.reference) measured.textContent += ' · перенастройка не потребовалась или исходный бас слишком слабый';
    if (settings.reference && settings.smart) measured.textContent += ' · умный ребасс в выбранной полосе';
    if (result.speed && result.speed !== 1) measured.textContent += ` · скорость ${Math.round(result.speed*1000)/10}%`;
    const qc = document.createElement('span');
    qc.className = 'track-measurement track-quality';
    const peakDb = quality.peak > 0 ? 20 * Math.log10(quality.peak) : -Infinity;
    qc.textContent = `MP3: пик ${Number.isFinite(peakDb) ? peakDb.toFixed(2) + ' dBFS' : 'тишина'} · отсчёты ≥ 0 dBFS: ${quality.clipped}` + (quality.trim ? ` · коррекция −${quality.trim.toFixed(1)} дБ` : '');
    if (Number.isFinite(result.beforeOutside) && Number.isFinite(quality.outside) && result.beforeOutside > 1e-12 && quality.outside > 1e-12) {
      const outsideDelta = 10 * Math.log10(quality.outside / result.beforeOutside);
      qc.textContent += ` · бас вне полосы (20–150 Гц): ${outsideDelta >= 0 ? '+' : ''}${outsideDelta.toFixed(1)} дБ`;
    }
    if (quality.peak > 0.95) qc.textContent += ' · запас пика мал';
    qc.title = 'Измерение готового декодированного MP3. Отсчётный пик не равен истинному межотсчётному пику или мощности усилителя.';

    const url = URL.createObjectURL(blob);
    const baseName = track.file.name.replace(/\.[^.]+$/, '');
    const filename = safeFilename(`${baseName} - LOW END LAB.mp3`);
    const download = document.createElement('a');
    download.className = 'download-link';
    download.href = url;
    download.download = filename;
    download.textContent = '↓ Скачать';
    if (window.LowEndAndroid) {
      download.addEventListener('click', async event => {
        event.preventDefault();
        if (processing || downloading) return;
        downloading = true;
        updateControls();
        try { await triggerDownload(url, filename, blob); }
        catch (error) { notify(error.message); }
        finally {
          downloading = false;
          updateControls();
        }
      });
    }
    output.append(details, measured, qc, download);

    if (playback.active === track) playback.unload();
    const oldUrl = track.outputUrl;
    if (track.outputElement) track.outputElement.replaceWith(output);
    else track.card.append(output);
    Object.assign(track, {
      outputElement: output, outputUrl: url, outputName: filename, outputBlob: blob, outputSamples, outputSpeed: result.speed === 0.862 ? 0.862 : 1, after: true
    });
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    track.meta.textContent = `${track.inputMeta} → MP3 · ${formatBytes(blob.size)}`;
    setTrackState(track, 'done');
    setProgress(track, 100, 'Готово — сравни версии или скачай MP3');
    addToHistory(track, settings);
  }

  async function processTrack(track, settings) {
    setTrackState(track, 'processing');
    setProgress(track, 2, `Декодируем ${track.format}…`);
    let worker;
    try {
      const decoded = await decodeAudio(track.file);
      if (!decoded.length || decoded.duration > MAX_DURATION_SECONDS + 0.05) {
        throw new Error('Длительность трека превышает 5 минут.');
      }
      worker = new Worker(new URL('./audio-worker.js', import.meta.url));
      let trim = 0, result, rendered, quality;
      for (let attempt = 0; attempt <= 2; attempt++) {
        result = await runWorker(worker, {
          channels: stereoChannels(decoded), settings: { ...settings, outputTrimDb: trim }
        }, track);
        if (!result.blob.size) throw new Error('Не удалось создать MP3-файл.');
        setProgress(track, 96, 'Проверяем пиковый уровень декодированного MP3…');
        rendered = await decodeAudio(result.blob);
        quality = checkDecodedPeak(rendered);
        const next = nextOutputTrim(quality.peak, quality.clipped, trim, attempt);
        if (next === null) break;
        trim = next;
        setProgress(track, 3, `Коррекция пика −${trim.toFixed(1)} дБ, повторное кодирование из оригинала…`);
      }
      if (quality.clipped) throw new Error('MP3 всё ещё содержит перегруженные отсчёты. Уменьшите интенсивность обработки.');
      setProgress(track, 98, 'Измеряем частоты в готовом MP3…');
      const { after, outside, totalBass } = await runWorker(worker, {
        channels: stereoChannels(rendered),
        measurement: {
          offset: mp3Offset(rendered, result.outputSamples), sampleCount: result.samples,
          low: settings.low, high: settings.high
        }
      }, track);
      track.duration = (result.originalSamples ?? result.samples) / SAMPLE_RATE;
      showResult(track, result, after, settings, { ...quality, trim, outside, totalBass });
    } catch (error) {
      setTrackState(track, track.outputBlob ? 'done' : 'error');
      setProgress(track, 0, error.name === 'EncodingError'
        ? `Этот браузер не смог декодировать ${track.format}.` : error.message);
    } finally {
      worker?.terminate();
    }
  }

  async function processAll() {
    if (processing || downloading || elements.processAll.disabled) return;
    clearPreview();
    const settings = settingsFromControls();
    const pending = tracks.filter(track => !track.invalid && track.state !== 'checking');
    processing = true;
    updateControls();
    try {
      if (tone.context) await stopTone();
      for (const track of pending) await processTrack(track, settings);
    } finally {
      processing = false;
      updateControls();
    }
  }

  elements.bandButtons.forEach(button => {
    button.addEventListener('click', () => {
      const selectedBand = processingBands.find(item => getBandId(item) === button.dataset.band);
      if (selectedBand) selectBand(selectedBand, Number(elements.toneFrequencyRange.value), true);
      saveSettings();
    });
  });
  elements.toneStepDown.addEventListener('click', () => {
    updateToneFrequency(Number(elements.toneFrequencyRange.value) - 1);
  });
  elements.toneStepUp.addEventListener('click', () => {
    updateToneFrequency(Number(elements.toneFrequencyRange.value) + 1);
  });
  elements.toneFrequencyRange.addEventListener('input', event => {
    updateToneFrequency(event.target.value);
  });
  elements.toneToggle.addEventListener('click', toggleTone);
  elements.toneVolumeRange.addEventListener('input', updateToneVolume);
  updateToneVolume();
  get('reset-fine').addEventListener('click', () => { if (!processing) applySettings(defaults); });
  for (const control of [...fine, elements.gain, elements.attenuation, elements.sustain]) {
    control.addEventListener('input', saveSettings);
  }
  for (const control of [elements.bitrate, monoBass, retuneBass, retuneMode, referenceBass, smartBass, screwedBass, transientBass, adaptiveTail]) {
    control.addEventListener('change', saveSettings);
  }
  frequencyButtons.forEach(button => button.addEventListener('click', () => chooseFrequency(Number(button.dataset.hz))));
  presetButtons.forEach(button => button.addEventListener('click', () => {
    if (!processing) applySettings(presetValues(button.dataset.preset));
  }));
  customBand.addEventListener('click', setCustomBand);
  for (const control of [bandLow, bandHigh]) {
    control.addEventListener('change', () => { if (isCustom) setCustomBand(); });
  }
  get('share-settings').addEventListener('click', shareSettings);
  spectrumCompare.addEventListener('click', () => {
    spectrumCompare.setAttribute('aria-pressed', String(spectrumCompare.getAttribute('aria-pressed') !== 'true'));
  });
  elements.fileInput.addEventListener('change', event => {
    addFiles(event.target.files);
    event.target.value = '';
  });
  elements.dropzone.addEventListener('dragover', event => {
    event.preventDefault();
    if (!processing) elements.dropzone.classList.add('is-dragging');
  });
  elements.dropzone.addEventListener('dragleave', event => {
    if (!elements.dropzone.contains(event.relatedTarget)) elements.dropzone.classList.remove('is-dragging');
  });
  elements.dropzone.addEventListener('drop', event => {
    event.preventDefault();
    elements.dropzone.classList.remove('is-dragging');
    addFiles(event.dataTransfer.files);
  });
  elements.clearAll.addEventListener('click', () => {
    if (processing || downloading) return;
    tracks.slice().forEach(track => removeTrack(track.id));
  });
  elements.processAll.addEventListener('click', processAll);
  elements.downloadArchive.addEventListener('click', downloadArchive);
  downloadSeparate.addEventListener('click', downloadMany);

  const themeToggle = get('theme-toggle');
  function setTheme(theme) {
    const light = theme === 'light';
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    themeToggle.textContent = light ? 'Тёмная тема' : 'Светлая тема';
    themeToggle.setAttribute('aria-pressed', String(light));
    document.querySelector('[name="theme-color"]').content = light ? '#f0f3ea' : '#101210';
    writeStorage(THEME_KEY, theme);
  }
  themeToggle.addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  });
  setTheme(readStorage(THEME_KEY, 'dark'));

  const install = get('install-app');
  let installPrompt;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    install.hidden = false;
  });
  install.addEventListener('click', async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    installPrompt = null;
    install.hidden = true;
  });
  window.addEventListener('appinstalled', () => { install.hidden = true; });
  if ('serviceWorker' in navigator && !window.LowEndAndroid) {
    navigator.serviceWorker.register('./sw.js').catch(error => console.warn('LOW END LAB offline:', error));
  }

  window.addEventListener('pagehide', () => {
    clearPreview();
    previewPlayback.close();
    playback.close();
    microphone.stop();
    if (tone.context) void stopTone(true);
  });

  document.querySelectorAll('nav button').forEach((button,index)=>{
    if(index) button.addEventListener('click',()=>{if(tone.context) void stopTone(true)});
  });
  const saved = readStorage(SETTINGS_KEY, {});
  const shared = Object.fromEntries(new URLSearchParams(location.search));
  if ('band' in shared && !('center' in shared)) delete saved.center;
  if (('band' in shared || 'retune' in shared) && !('reference' in shared)) delete saved.reference;
  if ('band' in shared || 'retune' in shared || 'reference' in shared) {
    if (!('smart' in shared)) delete saved.smart;
    if (!('screwed' in shared)) delete saved.screwed;
    if (!('transients' in shared)) delete saved.transients;
    if (!('adaptiveTail' in shared)) delete saved.adaptiveTail;
  }
  applySettings({ ...saved, ...shared });
  renderHistory();
  analysisTools = mountAnalysisTools({anchor: elements.queue, getTracks: () => tracks,
    getSettings: settingsFromControls, applySettings, addFiles, decodeAudio,
    isBusy: () => processing || downloading, notify});
  updateControls();
})();

const studioTabs=[...document.querySelectorAll('nav button')];
const stage=document.querySelector('#excursion'),tonePanel=document.querySelector('#tone-generator');
function showStudio(i){
 document.body.dataset.page=i;
 studioTabs.forEach((b,j)=>b.setAttribute('aria-pressed',i===j));
 if(!i){stage.open=tonePanel.open=true}
 document.querySelector('#processor-title').textContent=i===2?'Анализ треков':'Обработка музыки';
 window.dispatchEvent(new Event('resize'));
}
studioTabs.forEach((b,i)=>b.onclick=()=>showStudio(i));
document.querySelector('#excursion-open').addEventListener('click',()=>showStudio(0),true);
showStudio(0);



const q=s=>document.querySelector(s);
const paths=['M2 12Q6 -4 12 12T22 12','M5 3V8M5 12V21M12 3V14M12 18V21M19 3V6M19 10V21M2 10H8M9 16H15M16 8H22','M3 20V13M9 20V5M15 20V10M21 20V2'];
studioTabs.forEach((b,i)=>b.insertAdjacentHTML('afterbegin','<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="'+paths[i]+'"/></svg>'));
q('main').prepend(tonePanel);
q('#tone-title').textContent='Частота тона';
q('#tone-generator summary p').textContent='Синусоида · 20–60 Гц';
q('#excursion h3').textContent='Сабвуфер';
q('#excursion summary p').textContent='Перетащи для поворота модели';
q('.tone-range-scale').innerHTML=[20,30,40,50,60].map(f=>'<span>'+f+'</span>').join('');
q('.tone-range-scale').after(q('#tone-toggle'));
q('.drop-title').textContent='Выбрать файлы';
q('.drop-subtitle').textContent='MP3, WAV, M4A, FLAC · до 5 минут';
q('.drop-footnote').textContent='Можно перетащить треки сюда';
q('.dropzone').after(q('.lab-analysis-block:last-child'));
q('.lab-analysis h3').textContent='Настройки и профили';
q('.lab-analysis .setting-heading p').textContent='Сохраняются в этом браузере';
q('#quick-title').textContent='Настройка баса';
q('.quick-config .setting-heading p').textContent='Выбери частоту и режим';
const keys=q('#quick-frequencies');
keys.insertAdjacentHTML('beforebegin','<div class="tuner"><input type="range" min="20" max="60" step="1" id="dial" aria-label="Частота обработки"><button class="tool-button" id="expandKeys" aria-expanded="false" aria-controls="quick-frequencies"></button></div>');
const dial=q('#dial'),expand=q('#expandKeys');
function refreshDial(){expand.textContent=dial.value+' Гц '+(keys.hidden?'▾':'▴')}
keys.hidden=true;
dial.value=q('.quick-hz[aria-pressed=true]')?.dataset.hz||35;
dial.oninput=()=>{q('[data-hz="'+dial.value+'"]').click();refreshDial()};
expand.onclick=()=>{keys.hidden=!keys.hidden;expand.setAttribute('aria-expanded',!keys.hidden);refreshDial()};
new MutationObserver(()=>{dial.disabled=q('.quick-hz').disabled; refreshDial()}).observe(keys,{subtree:true,attributes:true});
refreshDial();
const advanced=document.createElement('details');
advanced.className='advanced';
advanced.innerHTML='<summary>Расширенные настройки</summary>';
q('.quick-config').after(advanced);
while(advanced.nextElementSibling)advanced.append(advanced.nextElementSibling);
const mic=document.createElement('details');
mic.className='advanced';
mic.innerHTML='<summary>Микрофон и калибровка</summary>';
q('.mic-tools').before(mic);mic.append(q('.mic-tools'));

const dock=document.createElement('section');
dock.id='transport';
dock.setAttribute('aria-label','Управление тоном');
const scale=document.createElement('div');
scale.className='frequency-scale';
scale.append(q('#tone-frequency-range'),q('.tone-range-scale'));
dock.append(q('.tone-control-row'),scale,q('.tone-volume'),q('#tone-toggle'),q('#tone-status'));
stage.after(dock);
q('#tone-level-help').textContent='dBFS показывает цифровой уровень сигнала.';
q('#tone-status').textContent='Старт до 5%. Повышай уровень постепенно. При искажениях останови тон.';
stage.after(mic);
mic.id='measure';
tonePanel.hidden=true;
const fitDock=()=>document.documentElement.style.setProperty('--dock',dock.offsetHeight+'px');
new ResizeObserver(fitDock).observe(dock);
fitDock();
studioTabs.forEach(b=>b.addEventListener('click',()=>{fitDock();window.scrollTo(0,0)}));
q('.drop-title').textContent='1. Выбрать треки';
q('#quick-title').textContent='2. Настроить бас';
q('#processor-title').textContent='Обработка музыки';
const upload=document.createElement('div');
upload.className='upload-row';
const files=q('.workspace-files');
files.prepend(upload);
upload.append(q('.dropzone'),q('.workspace-files>.lab-analysis-block'));
const queue=q('#queue');
const settings=q('.workspace-settings');
function arrange(){
 const mix=document.body.dataset.page==='1';
 if(mix){upload.after(queue);queue.after(settings)}
 else {q('.workspace-grid').prepend(settings);q('.lab-analysis').after(queue)}
 q('.drop-title').textContent=mix?'1. Выбрать треки':'Выбрать треки';
}
new MutationObserver(arrange).observe(document.body,{attributes:true,attributeFilter:['data-page']});
arrange();

