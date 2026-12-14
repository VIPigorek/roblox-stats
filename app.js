(() => {
  'use strict';

  const MAX_FILE_BYTES = 15 * 1024 * 1024;
  const MAX_DURATION_SECONDS = 5 * 60;
  const OUTPUT_RATE = 44100;
  const DEFAULT_OUTPUT_BITRATE = 320;
  const LIMITER_CEILING = 10 ** (-2 / 20);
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

  const elements = {
    boot: document.getElementById('boot-screen'),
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
  const tone = { context: null, oscillator: null, gain: null };
  const spectrumSources = new Map();
  const spectrum = { context: null, analyser: null, activeAudio: null, frame: 0, values: null };
  let processing = false;
  let noticeTimeout;

  function showBootScreen() {
    if (!elements.boot || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    elements.boot.hidden = false;
    window.setTimeout(() => {
      elements.boot.classList.add('is-leaving');
      window.setTimeout(() => {
        elements.boot.hidden = true;
        elements.boot.classList.remove('is-leaving');
      }, 600);
    }, 850);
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
    const pending = tracks.some(track => track.state === 'queued' || track.state === 'error');
    const completedCount = tracks.filter(track => track.state === 'done').length;
    const hasTracks = tracks.length > 0;
    elements.queue.hidden = !hasTracks;
    elements.trackCount.textContent = String(tracks.length);
    elements.trackWord.textContent = pluralizeTracks(tracks.length);
    elements.processAll.disabled = processing || !pending;
    elements.processAll.querySelector('span:nth-child(2)').textContent = processing
      ? 'Идёт обработка…'
      : pending ? 'Обработать MP3' : 'Всё готово';
    elements.downloadArchive.hidden = completedCount <= 3;
    elements.downloadArchive.disabled = processing;
    elements.downloadArchive.textContent = `↓ Скачать ZIP · ${completedCount}`;
    elements.clearAll.disabled = processing;
    elements.fileInput.disabled = processing;
    elements.dropzone.classList.toggle('is-disabled', processing);
    elements.bandButtons.forEach(button => { button.disabled = processing; });
    elements.gain.disabled = processing;
    elements.attenuation.disabled = processing;
    elements.sustain.disabled = processing;
    elements.bitrate.disabled = processing;
    elements.toneFrequencyRange.disabled = processing;
    elements.toneStepDown.disabled = processing;
    elements.toneStepUp.disabled = processing;
    elements.toneToggle.disabled = processing;
    elements.toneVolumeRange.disabled = processing;
    elements.trackList.querySelectorAll('.track-remove').forEach(button => { button.disabled = processing; });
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

  function selectBand(band, frequency, isManual = false, isNearest = false) {
    const bandId = getBandId(band);
    elements.bandButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.band === bandId));
    });
    const range = `${band.low}–${band.high} Hz`;
    elements.bandRecommendation.textContent = isManual
      ? `Выбрано вручную: ${range}`
      : `${frequency} Hz → автоматически выбрана полоса ${range}${isNearest ? ' (ближайшая из списка)' : ''}`;
  }

  function updateToneFrequency(value) {
    const frequency = Math.max(20, Math.min(60, Math.round(Number(value))));
    elements.toneFrequencyRange.value = String(frequency);
    elements.toneFrequency.value = String(frequency);
    if (tone.oscillator && tone.context) {
      tone.oscillator.frequency.setTargetAtTime(frequency, tone.context.currentTime, 0.015);
      elements.toneStatus.textContent = `Синусоидальный тон ${frequency} Hz включён. Начинай с низкой громкости.`;
    }
    const { band, isNearest } = findBandForFrequency(frequency);
    selectBand(band, frequency, false, isNearest);
  }

  async function stopTone() {
    const context = tone.context;
    if (tone.oscillator) {
      tone.oscillator.stop();
      tone.oscillator.disconnect();
    }
    if (tone.gain) tone.gain.disconnect();
    tone.context = null;
    tone.oscillator = null;
    tone.gain = null;
    elements.toneToggle.setAttribute('aria-pressed', 'false');
    elements.toneToggle.innerHTML = '<span aria-hidden="true">▶</span> Включить тон';
    if (context && context.state !== 'closed') await context.close();
    elements.toneStatus.textContent = 'Тон выключен. Начинай с низкой громкости и сравнивай отклик.';
  }

  async function toggleTone() {
    if (tone.context) {
      await stopTone();
      return;
    }
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) {
      notify('Этот браузер не поддерживает генерацию звука.');
      return;
    }
    try {
      const context = new AudioContextConstructor();
      tone.context = context;
      await context.resume();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = Number(elements.toneFrequencyRange.value);
      gain.gain.value = Number(elements.toneVolumeRange.value) / 100;
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      tone.oscillator = oscillator;
      tone.gain = gain;
      elements.toneToggle.setAttribute('aria-pressed', 'true');
      elements.toneToggle.innerHTML = '<span aria-hidden="true">■</span> Выключить тон';
      elements.toneStatus.textContent = `Синусоидальный тон ${elements.toneFrequency.value} Hz включён. Начинай с низкой громкости.`;
    } catch (error) {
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
    updateControls();
  }

  function setSpectrumIdle() {
    elements.spectrum.dataset.playing = 'false';
    elements.spectrumStatus.textContent = 'Запусти трек — столбики покажут активные герцы';
    elements.spectrum.setAttribute('aria-label', 'Низкочастотный спектр. Включи воспроизведение трека, чтобы увидеть активные частоты.');
    elements.spectrumColumns.forEach(column => {
      column.querySelector('i').style.height = '5%';
    });
  }

  function drawSpectrum() {
    if (!spectrum.activeAudio || spectrum.activeAudio.paused || spectrum.activeAudio.ended) {
      stopSpectrum(spectrum.activeAudio);
      return;
    }

    spectrum.analyser.getFloatFrequencyData(spectrum.values);
    const binWidth = spectrum.context.sampleRate / spectrum.analyser.fftSize;
    elements.spectrumColumns.forEach((column, index) => {
      const center = SPECTRUM_FREQUENCIES[index];
      const low = index === 0 ? 0 : (SPECTRUM_FREQUENCIES[index - 1] + center) / 2;
      const high = index === SPECTRUM_FREQUENCIES.length - 1
        ? center + 15
        : (center + SPECTRUM_FREQUENCIES[index + 1]) / 2;
      const firstBin = Math.max(0, Math.floor(low / binWidth));
      const lastBin = Math.min(spectrum.values.length - 1, Math.ceil(high / binWidth));
      let totalAmplitude = 0;
      let count = 0;
      for (let bin = firstBin; bin <= lastBin; bin += 1) {
        const decibels = spectrum.values[bin];
        if (Number.isFinite(decibels)) {
          totalAmplitude += 10 ** (decibels / 20);
          count += 1;
        }
      }
      const averageDb = count ? 20 * Math.log10(totalAmplitude / count) : -100;
      const level = Math.max(0, Math.min(1, (averageDb + 82) / 54));
      column.querySelector('i').style.height = `${5 + level * 92}%`;
    });
    spectrum.frame = window.requestAnimationFrame(drawSpectrum);
  }

  function stopSpectrum(audio) {
    if (!audio || spectrum.activeAudio !== audio) return;
    window.cancelAnimationFrame(spectrum.frame);
    spectrum.activeAudio = null;
    setSpectrumIdle();
  }

  function startSpectrum(audio, track) {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) {
      elements.spectrumStatus.textContent = 'Анализ спектра не поддерживается этим браузером';
      return;
    }
    try {
      elements.trackList.querySelectorAll('audio').forEach(player => {
        if (player !== audio) player.pause();
      });

      if (!spectrum.context) {
        spectrum.context = new AudioContextConstructor();
        spectrum.analyser = spectrum.context.createAnalyser();
        spectrum.analyser.fftSize = 16384;
        spectrum.analyser.smoothingTimeConstant = 0.72;
        spectrum.values = new Float32Array(spectrum.analyser.frequencyBinCount);
        spectrum.analyser.connect(spectrum.context.destination);
      }
      if (!spectrumSources.has(audio)) {
        const source = spectrum.context.createMediaElementSource(audio);
        source.connect(spectrum.analyser);
        spectrumSources.set(audio, source);
        track.audioNodes.push(source);
      }

      spectrum.activeAudio = audio;
      void spectrum.context.resume().catch(error => {
        elements.spectrumStatus.textContent = 'Браузер не разрешил анализ воспроизведения';
        notify(error instanceof Error ? `Не удалось запустить анализатор: ${error.message}` : 'Не удалось запустить анализатор.');
      });
      elements.spectrum.dataset.playing = 'true';
      elements.spectrumStatus.textContent = `ИГРАЕТ · ${track.file.name}`;
      elements.spectrum.setAttribute('aria-label', `Спектр воспроизводимого трека ${track.file.name}. Столбики показывают энергию по частотам в герцах.`);
      window.cancelAnimationFrame(spectrum.frame);
      spectrum.frame = window.requestAnimationFrame(drawSpectrum);
    } catch (error) {
      elements.spectrumStatus.textContent = 'Не удалось подключить визуализацию спектра';
      notify(error instanceof Error ? `Анализатор спектра: ${error.message}` : 'Не удалось подключить анализатор спектра.');
    }
  }

  function connectTrackPlayer(audio, track) {
    audio.addEventListener('play', () => startSpectrum(audio, track));
    audio.addEventListener('pause', () => stopSpectrum(audio));
    audio.addEventListener('ended', () => stopSpectrum(audio));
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

  function triggerDownload(url, filename) {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function downloadArchive() {
    const completed = tracks.filter(track => track.state === 'done' && track.outputBlob);
    if (completed.length <= 3) return;
    elements.downloadArchive.disabled = true;
    elements.downloadArchive.textContent = 'Создаём архив…';
    try {
      const archive = await createZip(completed.map(track => ({
        blob: track.outputBlob,
        name: track.outputName
      })));
      const url = URL.createObjectURL(archive);
      triggerDownload(url, 'LOW-END-LAB-processed-tracks.zip');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      elements.spectrumStatus.textContent = `Архив готов · ${completed.length} обработанных треков`;
    } catch (error) {
      notify(error instanceof Error ? `Не удалось собрать ZIP: ${error.message}` : 'Не удалось собрать ZIP-архив.');
    } finally {
      updateControls();
    }
  }

  function createTrack(file) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const card = document.createElement('article');
    card.className = 'track-card';
    card.dataset.state = 'queued';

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
    meta.textContent = `${formatBytes(file.size)} · MP3 · готов к обработке`;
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
    const sourceAudio = document.createElement('audio');
    sourceAudio.controls = true;
    sourceAudio.preload = 'metadata';
    sourceAudio.src = URL.createObjectURL(file);
    sourceRow.append(sourceAudio);

    const progress = document.createElement('div');
    progress.className = 'track-progress';
    const progressHead = document.createElement('div');
    progressHead.className = 'track-progress-head';
    const progressLabel = document.createElement('span');
    progressLabel.textContent = 'Готов к обработке';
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

    card.append(head, sourceRow, progress);
    elements.trackList.append(card);

    const track = {
      id, file, card, meta, sourceAudio, sourceUrl: sourceAudio.src,
      progressFill, progressLabel, progressValue, audioNodes: [],
      outputUrl: null, outputBlob: null, outputName: null, state: 'queued'
    };
    tracks.push(track);
    connectTrackPlayer(sourceAudio, track);
    updateControls();
  }

  function removeTrack(id) {
    if (processing) return;
    const index = tracks.findIndex(track => track.id === id);
    if (index < 0) return;
    const [track] = tracks.splice(index, 1);
    track.card.querySelectorAll('audio').forEach(audio => {
      audio.pause();
      const source = spectrumSources.get(audio);
      if (source) {
        source.disconnect();
        spectrumSources.delete(audio);
      }
    });
    track.audioNodes.forEach(source => source.disconnect());
    URL.revokeObjectURL(track.sourceUrl);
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
      if (!/\.mp3$/i.test(file.name)) {
        errors.push(`${file.name}: выбери файл MP3.`);
        continue;
      }
      if (file.size === 0) {
        errors.push(`${file.name}: файл пустой.`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        errors.push(`${file.name}: размер превышает 15 МБ.`);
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

  function toInt16(sample) {
    const clamped = Math.max(-1, Math.min(1, sample));
    return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }

  async function processTrack(track, settings) {
    setTrackState(track, 'processing');
    setProgress(track, 2, 'Декодируем MP3…');
    try {
      const audioContext = new (window.AudioContext || window.webkitAudioContext)();
      let decoded;
      try {
        decoded = await audioContext.decodeAudioData(await track.file.arrayBuffer());
      } finally {
        await audioContext.close();
      }

      if (!decoded.length || decoded.duration > MAX_DURATION_SECONDS) {
        throw new Error('Длительность трека превышает 5 минут.');
      }
      setProgress(track, 12, 'Настраиваем эквалайзер…');

      const sourceFrameCount = Math.ceil(decoded.duration * OUTPUT_RATE);
      const sustainSeconds = settings.sustainMs / 1000;
      const frameCount = sourceFrameCount + Math.ceil(sustainSeconds * OUTPUT_RATE);
      const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OfflineContext) throw new Error('Браузер не поддерживает локальную обработку аудио.');
      const offline = new OfflineContext(2, frameCount, OUTPUT_RATE);
      const source = offline.createBufferSource();
      source.buffer = decoded;

      const lowShelf = offline.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = Math.max(12, settings.low * 0.5);
      lowShelf.gain.value = -settings.attenuation;

      const highShelf = offline.createBiquadFilter();
      highShelf.type = 'highshelf';
      highShelf.frequency.value = settings.high * 2;
      highShelf.gain.value = -settings.attenuation;

      const eq = offline.createBiquadFilter();
      eq.type = 'peaking';
      eq.frequency.value = settings.center;
      eq.Q.value = settings.q;
      eq.gain.value = settings.gain;

      const compressor = offline.createDynamicsCompressor();
      compressor.threshold.value = -3;
      compressor.knee.value = 0;
      compressor.ratio.value = 12;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.15;

      source.connect(lowShelf).connect(highShelf).connect(eq).connect(compressor);
      compressor.connect(offline.destination);

      if (sustainSeconds > 0) {
        const delayTime = 0.035;
        const delay = offline.createDelay(0.1);
        delay.delayTime.value = delayTime;
        const bassHighPass = offline.createBiquadFilter();
        bassHighPass.type = 'highpass';
        bassHighPass.frequency.value = Math.max(15, settings.low / 2);
        const bassLowPass = offline.createBiquadFilter();
        bassLowPass.type = 'lowpass';
        bassLowPass.frequency.value = Math.min(120, settings.high * 2);
        const feedback = offline.createGain();
        feedback.gain.value = Math.min(0.72, 10 ** (-1.8 * delayTime / sustainSeconds));
        const wet = offline.createGain();
        wet.gain.value = 0.2;

        compressor.connect(bassHighPass).connect(delay);
        delay.connect(bassLowPass);
        bassLowPass.connect(feedback).connect(delay);
        bassLowPass.connect(wet).connect(offline.destination);
      }

      source.start(0);
      setProgress(track, 18, 'Обрабатываем частоты…');
      const rendered = await offline.startRendering();
      setProgress(track, 70, `Кодируем MP3 ${settings.bitrate} kbps…`);

      const encoderConstructor = window.lamejs && window.lamejs.Mp3Encoder;
      if (typeof encoderConstructor !== 'function') {
        throw new Error('Не удалось загрузить MP3-кодировщик. Обнови страницу и попробуй снова.');
      }
      const encoder = new encoderConstructor(2, OUTPUT_RATE, settings.bitrate);
      const left = rendered.getChannelData(0);
      const right = rendered.getChannelData(1);
      let peak = 0;
      for (let i = 0; i < frameCount; i += 1) {
        peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
      }
      const limiterGain = peak > LIMITER_CEILING ? LIMITER_CEILING / peak : 1;
      const chunks = [];
      const blockSize = 1152;
      for (let offset = 0; offset < frameCount; offset += blockSize) {
        const end = Math.min(offset + blockSize, frameCount);
        const leftBlock = new Int16Array(end - offset);
        const rightBlock = new Int16Array(end - offset);
        for (let i = offset; i < end; i += 1) {
          leftBlock[i - offset] = toInt16(left[i] * limiterGain);
          rightBlock[i - offset] = toInt16(right[i] * limiterGain);
        }
        const encoded = encoder.encodeBuffer(leftBlock, rightBlock);
        if (encoded.length) chunks.push(new Uint8Array(encoded));
        if (offset % (blockSize * 40) === 0) {
          setProgress(track, 70 + (offset / frameCount) * 28, `Кодируем MP3 ${settings.bitrate} kbps…`);
          await new Promise(resolve => window.setTimeout(resolve, 0));
        }
      }
      const finalChunk = encoder.flush();
      if (finalChunk.length) chunks.push(new Uint8Array(finalChunk));

      const outputBlob = new Blob(chunks, { type: 'audio/mpeg' });
      if (!outputBlob.size) throw new Error('Не удалось создать MP3-файл.');
      track.outputBlob = outputBlob;
      track.outputUrl = URL.createObjectURL(outputBlob);
      const output = document.createElement('div');
      output.className = 'track-output';
      const outputLabel = document.createElement('span');
      outputLabel.className = 'track-output-label';
      outputLabel.textContent = `ГОТОВО · ${settings.band} HZ · +${settings.gain} DB · −${settings.attenuation} DB ВНЕ · ХВОСТ ${settings.sustainMs} MS · ${settings.bitrate} KBPS`;
      const preview = document.createElement('audio');
      preview.controls = true;
      preview.preload = 'none';
      preview.src = track.outputUrl;
      const download = document.createElement('a');
      download.className = 'download-link';
      download.href = track.outputUrl;
      const baseName = track.file.name.replace(/\.mp3$/i, '');
      track.outputName = safeFilename(`${baseName} - LOW END LAB.mp3`);
      download.download = track.outputName;
      download.textContent = '↓ Скачать';
      connectTrackPlayer(preview, track);
      output.append(outputLabel, preview, download);
      track.card.append(output);
      track.meta.textContent = `${formatBytes(track.file.size)} → ${formatBytes(outputBlob.size)} · MP3 · ${settings.bitrate} kbps`;
      setTrackState(track, 'done');
      setProgress(track, 100, 'Готово — можно прослушать или скачать');
    } catch (error) {
      setTrackState(track, 'error');
      setProgress(track, track.progress, error instanceof Error ? error.message : 'Не удалось обработать файл.');
    }
  }

  async function processAll() {
    if (processing) return;
    const selectedButton = elements.bandButtons.find(button => button.getAttribute('aria-pressed') === 'true');
    const band = selectedButton && selectedButton.dataset.band;
    const selectedBand = processingBands.find(item => getBandId(item) === band);
    if (!selectedBand) {
      notify('Выбери рабочую полосу частот.');
      return;
    }
    const center = (selectedBand.low + selectedBand.high) / 2;
    const settings = {
      band: getBandId(selectedBand),
      low: selectedBand.low,
      high: selectedBand.high,
      center,
      q: center / (selectedBand.high - selectedBand.low),
      gain: Number(elements.gain.value),
      attenuation: Number(elements.attenuation.value),
      sustainMs: Number(elements.sustain.value),
      bitrate: Number(elements.bitrate.value) || DEFAULT_OUTPUT_BITRATE
    };
    const pending = tracks.filter(track => track.state === 'queued' || track.state === 'error');
    if (!pending.length) return;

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
  elements.toneVolumeRange.addEventListener('input', event => {
    const volume = Number(event.target.value);
    elements.toneVolumeOutput.value = `${volume}%`;
    if (tone.gain && tone.context) {
      tone.gain.gain.setTargetAtTime(volume / 100, tone.context.currentTime, 0.02);
    }
  });
  elements.gain.addEventListener('input', () => {
    elements.gainOutput.textContent = `+${elements.gain.value}`;
  });
  elements.attenuation.addEventListener('input', () => {
    const attenuation = Number(elements.attenuation.value);
    elements.attenuationOutput.value = `${attenuation === 0 ? '0' : `−${attenuation}`} dB`;
  });
  elements.sustain.addEventListener('input', () => {
    elements.sustainOutput.value = `${elements.sustain.value} ms`;
  });
  elements.bitrate.addEventListener('change', () => {
    elements.formatBadge.textContent = `MP3 · ${elements.bitrate.value} KBPS`;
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
    if (processing) return;
    tracks.slice().forEach(track => removeTrack(track.id));
  });
  elements.processAll.addEventListener('click', processAll);
  elements.downloadArchive.addEventListener('click', downloadArchive);
  window.addEventListener('pagehide', () => {
    if (tone.oscillator) {
      tone.oscillator.stop();
      tone.oscillator.disconnect();
    }
    if (tone.gain) tone.gain.disconnect();
    if (tone.context && tone.context.state !== 'closed') void tone.context.close();
    window.cancelAnimationFrame(spectrum.frame);
    spectrumSources.forEach(source => source.disconnect());
    if (spectrum.context && spectrum.context.state !== 'closed') void spectrum.context.close();
    tracks.forEach(track => {
      URL.revokeObjectURL(track.sourceUrl);
      if (track.outputUrl) URL.revokeObjectURL(track.outputUrl);
    });
  });

  updateToneFrequency(elements.toneFrequencyRange.value);
  updateControls();
  showBootScreen();
})();
