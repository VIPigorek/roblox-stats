export const SAMPLE_RATE = 44100;
// Bare lamejs frames have 576 samples of encoder delay plus 529 of decoder delay.
const MP3_DELAY = 1105;

export async function decodeAudio(blob) {
  const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OfflineContext) throw new Error('В этом браузере недоступно декодирование Web Audio.');
  const context = new OfflineContext(2, 1, SAMPLE_RATE);
  return context.decodeAudioData(await blob.arrayBuffer());
}

export function mp3Offset(buffer, samples) {
  return Math.max(0, Math.min(MP3_DELAY, buffer.length - samples));
}

function timeLabel(seconds) {
  const time = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`;
}

export function stereoChannels(buffer, first = 0, end = buffer.length) {
  first = Math.max(0, Math.min(buffer.length, Math.floor(first)));
  end = Math.max(first, Math.min(buffer.length, Math.floor(end)));
  const left = buffer.getChannelData(0).slice(first, end);
  const right = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1)).slice(first, end);
  // Match the Web Audio speaker downmix for quad and 5.1 inputs.
  if (buffer.numberOfChannels === 4 || buffer.numberOfChannels === 6) {
    const surroundLeft = buffer.getChannelData(buffer.numberOfChannels - 2);
    const surroundRight = buffer.getChannelData(buffer.numberOfChannels - 1);
    const center = buffer.numberOfChannels === 6 ? buffer.getChannelData(2) : null;
    const surround = center ? Math.SQRT1_2 : 0.5;
    for (let index = 0; index < left.length; index += 1) {
      const sourceIndex = first + index;
      const common = center ? Math.SQRT1_2 * center[sourceIndex] : 0;
      left[index] += common + surround * surroundLeft[sourceIndex];
      right[index] += common + surround * surroundRight[sourceIndex];
    }
  }
  return [left, right];
}

export function createAnalyser(context, source, channel = null) {
  const analyser = context.createAnalyser();
  analyser.fftSize = 32768;
  analyser.smoothingTimeConstant = 0.45;
  if (channel === null) source.connect(analyser);
  else source.connect(analyser, channel);
  return { analyser, bins: new Float32Array(analyser.frequencyBinCount) };
}

export function frequencyPower(bins, binWidth, low, high) {
  let power = 0;
  const first = Math.max(1, Math.ceil(low / binWidth));
  const last = Math.min(bins.length - 1, Math.floor(high / binWidth));
  for (let bin = first; bin <= last; bin += 1) power += 10 ** (bins[bin] / 10);
  return power;
}

export function analyserPower(nodes, binWidth, low, high) {
  return nodes.reduce((sum, node) => sum + frequencyPower(node.bins, binWidth, low, high), 0) / nodes.length;
}

export function db(power) {
  return power > 0 ? 10 * Math.log10(power) : -Infinity;
}

export class Playback {
  constructor({ onFrame, onIdle, onError, onBeforePlay = null }) {
    this.onBeforePlay = onBeforePlay;
    this.onFrame = onFrame;
    this.onIdle = onIdle;
    this.onError = onError;
    this.branches = [];
    this.generation = 0;
    this.frame = 0;
  }

  attach(track, container) {
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'tool-button playback-toggle';
    const seek = document.createElement('input');
    seek.type = 'range';
    seek.step = '0.01';
    seek.min = '0';
    seek.setAttribute('aria-label', `Позиция в треке ${track.file.name}`);
    const time = document.createElement('output');
    const volume = document.createElement('input');
    volume.type = 'range';
    volume.min = '0';
    volume.max = '1';
    volume.step = '0.01';
    volume.value = '1';
    volume.setAttribute('aria-label', 'Громкость прослушивания');
    const volumeLabel = document.createElement('label');
    volumeLabel.className = 'player-volume';
    volumeLabel.append('Громкость', volume);
    const compare = document.createElement('button');
    compare.type = 'button';
    compare.className = 'tool-button ab-toggle';
    compare.setAttribute('aria-label', 'До / после. Включить обработанную версию');
    track.player = { play, seek, time, compare, volume };
    track.position = 0;
    track.after = false;
    play.addEventListener('click', () => void this.toggle(track));
    compare.addEventListener('click', () => this.compare(track));
    volume.addEventListener('input', () => {
      if (this.active === track && this.master) {
        this.master.gain.setTargetAtTime(Number(volume.value), this.context.currentTime, 0.015);
      }
    });
    seek.addEventListener('input', () => {
      track.position = Number(seek.value);
      if (this.active === track && this.branches.length) this.start(track);
      this.update(track);
    });
    container.append(play, seek, time, compare, volumeLabel);
    this.update(track);
  }

  duration(track) {
    if (track.previewSamples) return track.previewSamples / SAMPLE_RATE;
    if (track.outputSpeed && track.outputSpeed !== 1) {
      return track.after ? (track.outputSamples || 0) / SAMPLE_RATE : track.duration || 0;
    }
    return Math.max(track.duration || 0, (track.outputSamples || 0) / SAMPLE_RATE);
  }

  update(track) {
    const { play, seek, compare } = track.player;
    const playing = this.active === track && this.branches.length > 0;
    const loading = this.active === track && this.loading;
    play.textContent = loading ? 'Отмена' : playing ? 'Пауза' : 'Играть';
    play.setAttribute('aria-label', `${play.textContent} · ${track.file.name}`);
    play.disabled = track.state === 'checking' || Boolean(track.invalid);
    const duration = this.duration(track);
    seek.max = String(duration);
    seek.disabled = !duration;
    this.updatePosition(track);
    compare.hidden = !track.outputBlob;
    compare.setAttribute('aria-label', `До / после. Сейчас ${track.after ? 'обработанная' : 'исходная'} версия`);
    compare.setAttribute('aria-pressed', String(track.after));
    compare.title = track.outputSpeed && track.outputSpeed !== 1 ? 'Screwed: при переключении сохраняется музыкальная позиция, а не одинаковая секунда' : 'Синхронное сравнение до / после';
    compare.textContent = track.after ? 'А/Б · После' : 'А/Б · До';
  }

  updatePosition(track) {
    const { seek, time } = track.player;
    seek.value = String(track.position);
    const label = `${timeLabel(track.position)} / ${timeLabel(this.duration(track))}`;
    if (time.textContent !== label) time.textContent = label;
  }

  async toggle(track) {
    if (this.active === track && (this.loading || this.branches.length)) {
      this.pause();
      return;
    }
    if (this.active !== track) this.unload();
    this.active = track;
    this.loading = true;
    const generation = ++this.generation;
    this.update(track);
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      this.context ||= new AudioContext();
      await this.context.resume();
      if (this.generation !== generation) return;
      if (this.onBeforePlay) await this.onBeforePlay();
      if (this.generation !== generation) return;
      if (!this.buffers) {
        const [before, after] = await Promise.all([
          decodeAudio(track.file),
          track.outputBlob ? decodeAudio(track.outputBlob) : null
        ]);
        if (this.generation !== generation) return;
        this.buffers = [before, after];
        track.duration = track.previewSamples ? track.previewSamples / SAMPLE_RATE : before.duration;
      }
      this.loading = false;
      if (track.position >= this.duration(track)) track.position = 0;
      this.start(track);
    } catch (error) {
      if (this.generation !== generation) return;
      this.unload();
      this.onError(error);
    }
  }

  compare(track) {
    const speed = track.outputSpeed || 1;
    if (speed !== 1 && track.outputBlob) {
      const running = this.active === track && this.branches.length > 0;
      const position = running ? Math.max(0, this.context.currentTime - this.startedAt) : track.position;
      track.position = track.after ? position * speed : position / speed;
      track.after = !track.after;
      track.position = Math.min(track.position, this.duration(track));
      this.update(track);
      if (running) this.start(track);
      return;
    }
    track.after = !track.after;
    this.update(track);
    if (this.active !== track || !this.branches.length) return;
    const now = this.context.currentTime;
    this.branches.forEach(({ gain, after }) => {
      const level = Number(after === track.after);
      if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(now);
      else {
        const current = gain.gain.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(current, now);
      }
      gain.gain.linearRampToValueAtTime(level, now + 0.02);
    });
  }

  start(track) {
    this.stopNodes();
    const context = this.context;
    const start = context.currentTime + 0.025;
    this.startedAt = start - track.position;
    this.lastSpectrumAt = -Infinity;
    this.master = context.createGain();
    this.master.gain.value = Number(track.player.volume.value);
    this.master.connect(context.destination);
    this.branches = this.buffers.flatMap((buffer, index) => {
      if (!buffer) return [];
      const after = index === 1;
      if (track.outputSpeed && track.outputSpeed !== 1 && after !== track.after) return [];
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      gain.gain.value = Number(after === track.after);
      source.connect(gain).connect(this.master);
      const splitter = context.createChannelSplitter(2);
      source.connect(splitter);
      const nodes = [createAnalyser(context, splitter, 0)];
      if (buffer.numberOfChannels > 1) nodes.push(createAnalyser(context, splitter, 1));
      const duration = (track.previewSamples || (after ? track.outputSamples : buffer.length)) / SAMPLE_RATE;
      if (track.position < duration) {
        const delay = track.previewEncodedSamples ? mp3Offset(buffer, track.previewEncodedSamples) / SAMPLE_RATE : after ? mp3Offset(buffer, track.outputSamples) / SAMPLE_RATE : 0;
        source.start(start, delay + track.position, duration - track.position);
      }
      return [{ source, gain, splitter, nodes, after }];
    });
    this.update(track);
    const frame = timestamp => {
      track.position = Math.max(0, context.currentTime - this.startedAt);
      if (track.position >= this.duration(track)) {
        this.pause(false);
        return;
      }
      this.updatePosition(track);
      if (timestamp - this.lastSpectrumAt > 70) {
        this.lastSpectrumAt = timestamp;
        this.onFrame(track, this.branches, context.sampleRate / 32768);
      }
      this.frame = requestAnimationFrame(frame);
    };
    this.frame = requestAnimationFrame(frame);
  }

  stopNodes() {
    cancelAnimationFrame(this.frame);
    for (const { source, gain, splitter, nodes } of this.branches) {
      try { source.stop(); } catch { /* A branch can be past its end when seeking. */ }
      source.disconnect();
      gain.disconnect();
      splitter.disconnect();
      nodes.forEach(({ analyser }) => analyser.disconnect());
    }
    this.branches = [];
    if (this.master) this.master.disconnect();
    this.master = null;
  }

  pause(rememberPosition = true) {
    if (!this.active) return;
    this.generation += 1;
    this.loading = false;
    if (this.branches.length) {
      this.active.position = rememberPosition
        ? Math.max(0, this.context.currentTime - this.startedAt) : 0;
    }
    this.stopNodes();
    this.update(this.active);
    this.onIdle();
  }

  unload() {
    this.pause();
    this.active = null;
    this.buffers = null;
  }

  close() {
    this.unload();
    if (this.context) void this.context.close();
    this.context = null;
  }
}
