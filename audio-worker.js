'use strict';

importScripts('./vendor/lame.min.js');

const RATE = 44100;
const CEILING = 10 ** (-2 / 20);
const FFT_SIZE = 2048;
const DECIMATION = 44;
const BIN_WIDTH = RATE / DECIMATION / FFT_SIZE;
const HANN = Float64Array.from({ length: FFT_SIZE }, (_, index) =>
  0.5 - 0.5 * Math.cos(2 * Math.PI * index / FFT_SIZE));

function filter(type, frequency, q = Math.SQRT1_2, gain = 0) {
  const omega = 2 * Math.PI * frequency / RATE;
  const cosine = Math.cos(omega);
  const sine = Math.sin(omega);
  const alpha = sine / (2 * q);
  const amplitude = 10 ** (gain / 40);
  let coefficients;
  switch (type) {
    case 'lowpass':
      coefficients = [(1 - cosine) / 2, 1 - cosine, (1 - cosine) / 2,
        1 + alpha, -2 * cosine, 1 - alpha];
      break;
    case 'highpass':
      coefficients = [(1 + cosine) / 2, -(1 + cosine), (1 + cosine) / 2,
        1 + alpha, -2 * cosine, 1 - alpha];
      break;
    case 'bandpass':
      coefficients = [alpha, 0, -alpha, 1 + alpha, -2 * cosine, 1 - alpha];
      break;
    case 'peak':
      coefficients = [1 + alpha * amplitude, -2 * cosine, 1 - alpha * amplitude,
        1 + alpha / amplitude, -2 * cosine, 1 - alpha / amplitude];
      break;
    default: {
      const direction = type === 'lowshelf' ? -1 : 1;
      const sum = amplitude + 1;
      const difference = amplitude - 1;
      const slope = Math.SQRT2 * Math.sqrt(amplitude) * sine;
      coefficients = [
        amplitude * (sum + direction * difference * cosine + slope),
        -2 * direction * amplitude * (difference + direction * sum * cosine),
        amplitude * (sum + direction * difference * cosine - slope),
        sum - direction * difference * cosine + slope,
        2 * direction * (difference - direction * sum * cosine),
        sum - direction * difference * cosine - slope
      ];
    }
  }
  const [b0, b1, b2, , a1, a2] = coefficients.map(value => value / coefficients[3]);
  let z1 = 0;
  let z2 = 0;
  return sample => {
    const result = b0 * sample + z1;
    z1 = b1 * sample - a1 * result + z2;
    z2 = b2 * sample - a2 * result;
    return result;
  };
}

function fft(real, imaginary) {
  for (let i = 1, reversed = 0; i < FFT_SIZE; i += 1) {
    let bit = FFT_SIZE >> 1;
    while (reversed & bit) {
      reversed ^= bit;
      bit >>= 1;
    }
    reversed ^= bit;
    if (i < reversed) [real[i], real[reversed]] = [real[reversed], real[i]];
  }
  for (let width = 2; width <= FFT_SIZE; width *= 2) {
    const half = width / 2;
    const angle = -2 * Math.PI / width;
    for (let step = 0; step < half; step += 1) {
      const cosine = Math.cos(step * angle);
      const sine = Math.sin(step * angle);
      for (let index = step; index < FFT_SIZE; index += width) {
        const paired = index + half;
        const x = real[paired] * cosine - imaginary[paired] * sine;
        const y = real[paired] * sine + imaginary[paired] * cosine;
        real[paired] = real[index] - x;
        imaginary[paired] = imaginary[index] - y;
        real[index] += x;
        imaginary[index] += y;
      }
    }
  }
}

function measure(channels, sampleCount, gain = 1) {
  const power = new Float64Array(Math.ceil(140 / BIN_WIDTH));
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  let windows = 0;
  for (const channel of channels) {
    const lowpass1 = filter('lowpass', 170);
    const lowpass2 = filter('lowpass', 170);
    const sampled = new Float32Array(Math.ceil(sampleCount / DECIMATION));
    for (let index = 0; index < sampleCount; index += 1) {
      const value = lowpass2(lowpass1(channel[index] || 0));
      if (index % DECIMATION === 0) sampled[index / DECIMATION] = value * gain;
    }
    // Include the ends of the clip at the same weight for both versions.
    for (let start = -FFT_SIZE / 2; start < sampled.length; start += FFT_SIZE / 2) {
      for (let index = 0; index < FFT_SIZE; index += 1) {
        real[index] = (sampled[start + index] || 0) * HANN[index];
      }
      imaginary.fill(0);
      fft(real, imaginary);
      for (let bin = 1; bin < power.length; bin += 1) {
        power[bin] += real[bin] ** 2 + imaginary[bin] ** 2;
      }
      windows += 1;
    }
  }
  const scaling = 2 / (windows * FFT_SIZE ** 2 * 0.375);
  return power.map(value => value * scaling);
}

function bandPower(power, low, high) {
  let total = 0;
  for (let bin = Math.ceil(low / BIN_WIDTH); bin <= Math.floor(high / BIN_WIDTH); bin += 1) {
    total += power[bin];
  }
  return total;
}

function findBass(power, settings, targetPower) {
  if (!settings.retune) return null;
  let strongest = 0;
  let sourceHz = 0;
  for (let hz = 20; hz <= 120; hz += 1) {
    if (hz >= settings.low - 2 && hz <= settings.high + 2) continue;
    const energy = bandPower(power, hz - 1.5, hz + 1.5);
    if (energy > strongest) {
      strongest = energy;
      sourceHz = hz;
    }
  }
  return strongest > 1e-6 && strongest > 4 * targetPower ? sourceHz : null;
}

function makeTail(settings) {
  if (!settings.sustainMs) return () => 0;
  const modes = [0.2, 0.5, 0.8].map((fraction, index) => {
    const frequency = settings.low + fraction * (settings.high - settings.low);
    const radius = 0.001 ** (1000 / (RATE * settings.sustainMs * (1 - index * 0.09)));
    const angle = 2 * Math.PI * frequency / RATE;
    const cos = radius * Math.cos(angle);
    const sin = radius * Math.sin(angle);
    let real = 0;
    let imaginary = 0;
    return sample => {
      const next = cos * real - sin * imaginary + (1 - radius) * sample;
      imaginary = sin * real + cos * imaginary;
      real = next;
      return real;
    };
  });
  const high = filter('highpass', Math.max(12, settings.low * 0.7));
  const low = filter('lowpass', settings.high * 1.3);
  return sample => {
    const bass = low(high(sample));
    return 0.12 * (modes[0](bass) + modes[1](bass) + modes[2](bass));
  };
}

function makeChannel(settings, sourceHz) {
  const low = filter('lowshelf', Math.max(12, settings.low * 0.5), 1, -settings.attenuation);
  const high = filter('highshelf', settings.high * 2, 1, -settings.attenuation);
  const eq = filter('peak', settings.center, settings.center / (settings.high - settings.low), settings.gain);
  const subtract = sourceHz && settings.retune === 'replace' ? filter('bandpass', sourceHz, 4) : () => 0;
  return sample => eq(high(low(sample - subtract(sample))));
}

function render(left, right, settings, sourceHz) {
  const length = left.length + Math.ceil(settings.sustainMs * RATE / 1000);
  const output = [new Float32Array(length), new Float32Array(length)];
  const equalizeLeft = makeChannel(settings, sourceHz);
  const equalizeRight = makeChannel(settings, sourceHz);
  const tail = makeTail(settings);
  const detectorLeft = filter('bandpass', sourceHz || settings.center, 2);
  const detectorRight = filter('bandpass', sourceHz || settings.center, 2);
  const crossover = Math.max(100, settings.high * 1.5);
  const sideHigh1 = filter('highpass', crossover);
  const sideHigh2 = filter('highpass', crossover);
  const midLow1 = filter('lowpass', crossover);
  const midLow2 = filter('lowpass', crossover);
  const midHigh1 = filter('highpass', crossover);
  const midHigh2 = filter('highpass', crossover);
  const step = 2 * Math.PI * settings.center / RATE;
  const attack = Math.exp(-1 / (0.025 * RATE));
  const release = Math.exp(-1 / (0.085 * RATE));
  const compressorAttack = Math.exp(-1 / (0.003 * RATE));
  const compressorRelease = Math.exp(-1 / (0.15 * RATE));
  const threshold = 10 ** (-3 / 20);
  let envelope = 0;
  let compression = 1;
  let peak = 0;
  for (let index = 0; index < length; index += 1) {
    const sourceLeft = left[index] || 0;
    const sourceRight = right[index] || 0;
    let l = equalizeLeft(sourceLeft);
    let r = equalizeRight(sourceRight);
    if (sourceHz) {
      // Detect both channels independently so opposing phases still drive the bass.
      const energy = (detectorLeft(sourceLeft) ** 2 + detectorRight(sourceRight) ** 2) / 2;
      const speed = energy > envelope ? attack : release;
      envelope = speed * envelope + (1 - speed) * energy;
      const amplitude = Math.min(0.35, Math.max(0, Math.sqrt(2 * envelope) - 0.0015));
      const bass = Math.sin(step * index) * amplitude;
      l += bass;
      r += bass;
    }
    const mid = (l + r) / 2;
    const wet = tail(mid);
    if (settings.mono) {
      const alignedMid = midLow2(midLow1(mid)) + midHigh2(midHigh1(mid));
      const side = sideHigh2(sideHigh1((l - r) / 2));
      l = alignedMid + side;
      r = alignedMid - side;
    }
    l += wet;
    r += wet;
    const level = Math.max(Math.abs(l), Math.abs(r));
    const target = level > threshold ? (threshold / level) ** (11 / 12) : 1;
    const speed = target < compression ? compressorAttack : compressorRelease;
    compression = speed * compression + (1 - speed) * target;
    output[0][index] = l * compression;
    output[1][index] = r * compression;
    peak = Math.max(peak, level * compression);
    if (index % (RATE * 2) === 0) progress(24 + index / length * 37, 'Обрабатываем частоты…');
  }
  return { output, gain: peak > CEILING ? CEILING / peak : 1 };
}

function toInt16(sample) {
  return Math.round(sample * (sample < 0 ? 32768 : 32767));
}

function encode([left, right], gain, bitrate) {
  const encoder = new lamejs.Mp3Encoder(2, RATE, bitrate);
  const chunks = [];
  const blockSize = 1152;
  const leftBlock = new Int16Array(blockSize);
  const rightBlock = new Int16Array(blockSize);
  for (let offset = 0; offset < left.length; offset += blockSize) {
    const length = Math.min(blockSize, left.length - offset);
    for (let index = 0; index < length; index += 1) {
      leftBlock[index] = toInt16(left[offset + index] * gain);
      rightBlock[index] = toInt16(right[offset + index] * gain);
    }
    const encoded = encoder.encodeBuffer(leftBlock.subarray(0, length), rightBlock.subarray(0, length));
    if (encoded.length) chunks.push(new Uint8Array(encoded));
    if (offset % (blockSize * 40) === 0) {
      progress(64 + offset / left.length * 33, `Кодируем MP3 ${bitrate} кбит/с…`);
    }
  }
  const finalChunk = encoder.flush();
  if (finalChunk.length) chunks.push(new Uint8Array(finalChunk));
  return new Blob(chunks, { type: 'audio/mpeg' });
}

function progress(value, label) {
  self.postMessage({ progress: value, label });
}

self.onmessage = ({ data: { channels, settings, measurement } }) => {
  try {
    if (measurement) {
      const { offset, sampleCount, low, high } = measurement;
      const aligned = channels.map(channel => channel.subarray(offset, offset + sampleCount));
      const after = bandPower(measure(aligned, sampleCount), low, high);
      self.postMessage({ after });
      return;
    }
    const [left, right] = channels;
    progress(12, 'Измеряем исходный бас…');
    const power = measure(channels, left.length);
    const before = bandPower(power, settings.low, settings.high);
    const sourceHz = findBass(power, settings, before);
    const { output, gain } = render(left, right, settings, sourceHz);
    const blob = encode(output, gain, settings.bitrate);
    self.postMessage({ blob, before, sourceHz, samples: left.length, outputSamples: output[0].length });
  } catch (error) {
    self.postMessage({ error: error.message || 'Ошибка обработки аудио.' });
  }
};
