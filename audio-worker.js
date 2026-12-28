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
  const power = new Float64Array(Math.ceil(151 / BIN_WIDTH));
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

// All bins used for both comparisons come from the same measured spectrum.
function bassStats(power, low, high) {
  let totalBass=0,outside=0;
  const first=Math.ceil(20/BIN_WIDTH),last=Math.floor(150/BIN_WIDTH);
  const targetFirst=Math.ceil(low/BIN_WIDTH),targetLast=Math.floor(high/BIN_WIDTH);
  for(let bin=first;bin<=last&&bin<power.length;bin++){
    totalBass+=power[bin];
    if(bin<targetFirst||bin>targetLast)outside+=power[bin];
  }
  return {outside,totalBass};
}
function outputTrimDb(value){
  return typeof value==='number'&&Number.isFinite(value)?Math.max(0,Math.min(24,value)):0;
}
const SCREW_SPEED=431/500;
// Band-limited interpolation: exact rational phases, normalized 40-tap
// Blackman-windowed sinc. Pitch/tempo varispeed, NOT time-stretch.
function screwChannels(channels){
  const count=channels[0].length;
  if(!count)return channels;
  const half=20,phases=500,numerator=431;
  const weights=new Float64Array(phases*half*2);
  const sinc=x=>Math.abs(x)<1e-12?1:Math.sin(Math.PI*x)/(Math.PI*x);
  for(let phase=0;phase<phases;phase++){
    let sum=0;
    const frac=phase/phases,row=phase*half*2;
    for(let tap=0;tap<2*half;tap++){
      const x=tap-half+1-frac;
      const window=.42+.5*Math.cos(Math.PI*x/half)+.08*Math.cos(2*Math.PI*x/half);
      const w=window*.96*sinc(.96*x);
      weights[row+tap]=w;sum+=w;
    }
    for(let tap=0;tap<2*half;tap++)weights[row+tap]/=sum;
  }
  const length=Math.max(1,Math.round(count/SCREW_SPEED));
  const output=channels.map(()=>new Float32Array(length));
  // Identical stereo phase/weights preserve relative timing.
  let index=0,phase=0;
  for(let i=0;i<length;i++){
    const row=phase*2*half,start=index-half+1;
    const interior=start>=0&&start+2*half<=count;
    for(let channel=0;channel<channels.length;channel++){
      const input=channels[channel];let sum=0;
      if(interior){
        for(let tap=0;tap<2*half;tap++)sum+=input[start+tap]*weights[row+tap];
      }else{
        for(let tap=0;tap<2*half;tap++)sum+=input[Math.min(count-1,Math.max(0,start+tap))]*weights[row+tap];
      }
      output[channel][i]=sum;
    }
    phase+=numerator;
    if(phase>=phases){phase-=phases;index++;}
    if(i%(2*RATE)===0)progress(13+9*i/length,'Замедляем исходную запись…');
  }
  return output;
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

const HOP = RATE / 10;

// Analyse overlapping 400 ms windows, keeping stereo power even for anti-phase bass.
function bassTimeline(channels, settings) {
  const samples = channels.map(channel => {
    const down = new Float32Array(Math.ceil(channel.length / DECIMATION));
    const first = filter('lowpass', 190);
    const second = filter('lowpass', 190);
    for (let i = 0; i < channel.length; i++) {
      const sample = second(first(channel[i]));
      if (i % DECIMATION === 0) down[i / DECIMATION] = sample;
    }
    return down;
  });
  const real = new Float64Array(FFT_SIZE);
  const imag = new Float64Array(FFT_SIZE);
  const power = new Float64Array(Math.ceil(160 / BIN_WIDTH));
  const window = Float64Array.from({ length: 400 }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / 400));
  const notes = [];
  for (let start = 0; start < channels[0].length; start += HOP) {
    const offset = Math.round((start + HOP / 2) / DECIMATION) - 200;
    power.fill(0);
    for (const channel of samples) {
      real.fill(0);
      imag.fill(0);
      for (let i = 0; i < window.length; i++) real[i] = (channel[offset + i] || 0) * window[i];
      fft(real, imag);
      for (let bin = 1; bin < power.length; bin++) {
        power[bin] += (real[bin] ** 2 + imag[bin] ** 2) / 40000;
      }
    }
    let best = Math.max(1e-6, 2 * bandPower(power, settings.low, settings.high));
    let note = 0;
    for (let hz = 20; hz <= 150; hz++) {
      if (hz >= settings.low - 3 && hz <= settings.high + 3) continue;
      const energy = bandPower(power, hz - 2, hz + 2);
      if (energy > best) {
        best = energy;
        note = hz;
      }
    }
    notes.push(note);
  }
  return notes;
}

// Estimate actual dominant low notes on overlapping, anti-aliased windows.
function smartBassTimeline(channels){
  const samples=channels.map(channel=>{
    const down=new Float32Array(Math.ceil(channel.length/DECIMATION));
    const a=filter('lowpass',190),b=filter('lowpass',190),c=filter('lowpass',190),d=filter('lowpass',190);
    for(let i=0;i<channel.length;i++){
      const value=d(c(b(a(channel[i]))));if(i%DECIMATION===0)down[i/DECIMATION]=value;
    }
    return down;
  });
  const real=new Float64Array(FFT_SIZE),imag=new Float64Array(FFT_SIZE);
  const power=new Float64Array(Math.ceil(160/BIN_WIDTH));
  const size=320,win=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(size-1)));
  const notes=[];
  const minBin=Math.ceil(20/BIN_WIDTH),maxBin=Math.floor(150/BIN_WIDTH);
  for(let start=0;start<channels[0].length;start+=HOP){
    const offset=Math.round((start+HOP/2)/DECIMATION)-Math.floor(size/2);
    power.fill(0);
    for(const channel of samples){
      real.fill(0);imag.fill(0);
      for(let i=0;i<size;i++)real[i]=(channel[offset+i]||0)*win[i];
      fft(real,imag);
      for(let bin=minBin-1;bin<=maxBin+1;bin++)power[bin]+=real[bin]**2+imag[bin]**2;
    }
    let peakBin=minBin,total=0;
    for(let bin=minBin;bin<=maxBin;bin++){
      total+=power[bin];if(power[bin]>power[peakBin])peakBin=bin;
    }
    // A lower fundamental only if independently present and strong enough.
    for(const ratio of [3,2]){
      const expected=peakBin/ratio;
      if(expected<minBin+1)continue;
      const width=Math.max(2,Math.round(expected*.035));
      let candidate=Math.round(expected);
      for(let bin=Math.max(minBin,candidate-width);bin<=Math.min(maxBin,candidate+width);bin++){
        if(power[bin]>power[candidate])candidate=bin;
      }
      if(power[candidate]>=power[peakBin]*.35&&power[candidate]>=power[candidate-1]&&power[candidate]>=power[candidate+1]){
        peakBin=candidate;break;
      }
    }
    let neighborhood=0;
    const radius=Math.ceil(5/BIN_WIDTH);
    for(let bin=Math.max(minBin,peakBin-radius);bin<=Math.min(maxBin,peakBin+radius);bin++)neighborhood+=power[bin];
    if(neighborhood/(size*size*channels.length)<2.5e-6||neighborhood<.20*total){notes.push(0);continue;}
    // Sub-bin interpolation limits FFT-bin pitch jitter.
    const a=Math.log(Math.max(1e-30,power[peakBin-1])),b=Math.log(Math.max(1e-30,power[peakBin])),c=Math.log(Math.max(1e-30,power[peakBin+1]));
    const divisor=a-2*b+c;
    const shift=divisor<0?Math.max(-.5,Math.min(.5,.5*(a-c)/divisor)):0;
    notes.push(Math.min(150,Math.max(20,(peakBin+shift)*BIN_WIDTH)));
  }
  return notes;
}
// Compress real note intervals onto the selected band, preserving interval
// direction and as much logarithmic spacing as the requested band allows.
function mapSmartNotes(notes,settings,center){
  const valid=notes.filter(x=>Number.isFinite(x)&&x>0).sort((a,b)=>a-b);
  if(!valid.length)return notes.map(()=>0);
  const middle=valid[Math.floor((valid.length-1)/2)];
  const low=Math.min(center,Math.max(20,Number.isFinite(settings.low)?settings.low:center-2));
  const high=Math.max(center,Math.min(150,Number.isFinite(settings.high)?settings.high:center+2));
  const below=Math.log(middle/valid[Math.floor((valid.length-1)*.10)]);
  const above=Math.log(valid[Math.ceil((valid.length-1)*.90)]/middle);
  const lowerRoom=Math.log(center/low),upperRoom=Math.log(high/center);
  const scale=Math.min(1,below>1e-6&&lowerRoom>0?lowerRoom/below:1,above>1e-6&&upperRoom>0?upperRoom/above:1);
  return notes.map(note=>note>0?Math.min(high,Math.max(low,center*Math.exp(Math.log(note/middle)*scale))):0);
}
// Low-band onset timing, not stem separation. Independent stereo energy
// avoids phase cancellation; short RMS blocks + refractory suppress sine-cycle
// retriggers. The full input is available offline, so we can also fade a
// resonant tail before the next detected attack rather than after it arrives.
function detectBassEvents(channels) {
  const block=Math.round(RATE*.005);
  const filters=channels.map(()=>{
    const high=filter('highpass',18), low1=filter('lowpass',160), low2=filter('lowpass',160);
    return x=>low2(low1(high(x)));
  });
  const faster=Math.exp(-block/(RATE*.012)),slower=Math.exp(-block/(RATE*.085));
  const events=[];
  let fast=0,slow=0,last=-Infinity;
  for(let start=0;start<channels[0].length;start+=block){
    const end=Math.min(channels[0].length,start+block);
    let sum=0;
    for(let i=start;i<end;i++)for(let ch=0;ch<channels.length;ch++){
      const x=filters[ch](channels[ch][i]);sum+=x*x;
    }
    const e=sum/((end-start)*channels.length),previous=fast;
    fast=faster*fast+(1-faster)*e;
    slow=slower*slow+(1-slower)*e;
    if(fast>1.5e-5&&fast>2.45*slow&&fast>previous*1.075&&start-last>=RATE*.080){
      // Include the beginning of the attack rather than starting protection
      // only at the slower RMS threshold crossing.
      events.push(Math.max(0,start-2*block));
      last=start;
    }
  }
  return events;
}
function smooth01(value) {
  const x=Math.max(0,Math.min(1,value));
  return x*x*(3-2*x);
}
function transientBlend(sinceMs){
  if(sinceMs<0||sinceMs>=78)return 0;
  if(sinceMs<5)return smooth01(sinceMs/5);
  if(sinceMs<=34)return 1;
  return 1-smooth01((sinceMs-34)/44);
}
function eventGapMs(events,cursor){
  if(cursor>=0&&cursor+1<events.length)return (events[cursor+1]-events[cursor])*1000/RATE;
  if(cursor>0)return (events[cursor]-events[cursor-1])*1000/RATE;
  if(events.length>1)return (events[1]-events[0])*1000/RATE;
  return Infinity;
}
function adaptSustainMs(cap,gap) {
  const base=Math.max(0,Number(cap)||0);
  return Number.isFinite(gap)?Math.min(base,Math.max(14,gap*.38)):base;
}
function adaptReleaseMs(cap,gap) {
  const base=Math.max(15,Number(cap)||110);
  return Number.isFinite(gap)?Math.min(base,Math.max(15,gap*.24)):base;
}
function adaptiveWetMask(sinceMs,untilMs) {
  // At the new attack the previous resonators have already faded to zero.
  return smooth01(sinceMs/27)*smooth01(untilMs/24);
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
    return 0.12 * ((settings.wet ?? 100) / 100) * (modes[0](bass) + modes[1](bass) + modes[2](bass));
  };
}

function makeChannel(settings) {
  const low = filter('lowshelf', Math.max(12, settings.low * 0.5), 1, -settings.attenuation);
  const high = filter('highshelf', settings.high * 2, 1, -settings.attenuation);
  const eq = filter('peak', settings.center, settings.center / (settings.high - settings.low) * 100 / (settings.width ?? 100), settings.gain);
  return sample => eq(high(low(sample)));
}

function render(left, right, settings, sourceHz, notes) {
  const length = left.length + Math.ceil(settings.sustainMs * RATE / 1000);
  const output = [new Float32Array(length), new Float32Array(length)];
  const equalizeLeft = makeChannel(settings);
  const equalizeRight = makeChannel(settings);
  const tail = makeTail(settings);
  const detectorLeft = filter('bandpass', sourceHz || settings.center, 2);
  const detectorRight = filter('bandpass', sourceHz || settings.center, 2);
  let current = null;
  let previous = null;
  const fade = Math.round(RATE * .035);
  const crossover = settings.monoHz || Math.max(100, settings.high * 1.5);
  const sideHigh1 = filter('highpass', crossover);
  const sideHigh2 = filter('highpass', crossover);
  const midLow1 = filter('lowpass', crossover);
  const midLow2 = filter('lowpass', crossover);
  const midHigh1 = filter('highpass', crossover);
  const midHigh2 = filter('highpass', crossover);
  const step = 2 * Math.PI * settings.center / RATE;
  const attack = Math.exp(-1 / ((settings.attack ?? 25) / 1000 * RATE));
  const release = Math.exp(-1 / ((settings.release ?? 85) / 1000 * RATE));
  const compressorAttack = Math.exp(-1 / (0.003 * RATE));
  const compressorRelease = Math.exp(-1 / (0.15 * RATE));
  const threshold = 10 ** (-3 / 20);
  const removal = (settings.remove ?? 100) / 100;
  const synthLevel = (settings.synth ?? 100) / 100;
  const cutLeft = settings.subsonic ? filter('highpass', settings.subsonic) : null;
  const cutRight = settings.subsonic ? filter('highpass', settings.subsonic) : null;
  let envelope = 0;
  let compression = 1;
  let peak = 0;
  for (let index = 0; index < length; index += 1) {
    const sourceLeft = left[index] || 0;
    const sourceRight = right[index] || 0;
    let bassLeft = 0;
    let bassRight = 0;
    if (notes && index % HOP === 0 && index < left.length) {
      const hz = notes[index / HOP];
      if (hz !== (current?.hz || 0)) {
        previous = current;
        current = hz ? { hz, l: filter('bandpass', hz, 3), r: filter('bandpass', hz, 3) } : null;
        // Prime the new filter before crossfading to avoid a dip at each note change.
        if (current) {
          for (let i = Math.max(0, index - HOP); i < index; i++) {
            current.l(left[i]);
            current.r(right[i]);
          }
        }
      } else previous = current;
    }
    if (notes) {
      bassLeft = current?.l(sourceLeft) || 0;
      bassRight = current?.r(sourceRight) || 0;
      const elapsed = index % HOP;
      if (previous !== current && elapsed < fade && index >= HOP && index < left.length) {
        const weight = .5 - .5 * Math.cos(Math.PI * elapsed / fade);
        bassLeft = weight * bassLeft + (1 - weight) * (previous?.l(sourceLeft) || 0);
        bassRight = weight * bassRight + (1 - weight) * (previous?.r(sourceRight) || 0);
      }
    }
    let l = equalizeLeft(sourceLeft - removal * bassLeft);
    let r = equalizeRight(sourceRight - removal * bassRight);
    if (sourceHz) {
      // Detect both channels independently so opposing phases still drive the bass.
      const energy = notes ? (bassLeft ** 2 + bassRight ** 2) / 2
        : (detectorLeft(sourceLeft) ** 2 + detectorRight(sourceRight) ** 2) / 2;
      const speed = energy > envelope ? attack : release;
      envelope = speed * envelope + (1 - speed) * energy;
      const amplitude = Math.min(0.35, Math.max(0, Math.sqrt(2 * envelope) - 0.0015));
      const bass = Math.sin(step * index) * amplitude * synthLevel;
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
    if (cutLeft) {
      l = cutLeft(l);
      r = cutRight(r);
    }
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

// Reference bass: selective redistribution, not a broadband loudness boost.
// Keep the original rhythm/tempo, unless the caller explicitly selects a slower mode.
function renderReference(left, right, settings, smartNotes = null, bassEvents = null) {
  const center = Math.max(20, Math.min(100, Number(settings.center) || 33));
  const strength = Math.max(0, Math.min(1.5, (settings.synth ?? 150) / 100)) * 10 ** ((Math.max(0, Math.min(12, settings.gain ?? 12)) - 12) / 20);
  const remove = Math.max(0, Math.min(1, (settings.remove ?? 100) / 100));
  const attack = Math.exp(-1 / (RATE * Math.max(5, settings.attack ?? 15) / 1000));
  const release = Math.exp(-1 / (RATE * Math.max(15, settings.release ?? 110) / 1000));
  const protect=settings.transients===true, adaptive=settings.adaptiveTail===true;
  const points=(protect||adaptive)?(bassEvents||detectBassEvents([left,right])):null;
  const ceiling = CEILING;
  const length = left.length + Math.ceil(Math.max(0, settings.sustainMs ?? 120) * RATE / 1000);
  const output = [new Float32Array(length), new Float32Array(length)];
  function detector() {
    const low1 = filter('lowpass', 145);
    const low2 = filter('lowpass', 145);
    const high = filter('highpass', smartNotes ? 15 : Math.max(15, center * .68));
    return x => low2(low1(high(x)));
  }
  function suppress() {
    // Cascaded, bounded peaking cuts suppress the original bass selectively;
    // frequencies substantially above the bass region remain near unity.
    const cuts = [1.55, 2.25, 3.2].map((factor, i) =>
      filter('peak', Math.min(160, center * factor), [1.1, 1, 1.15][i],
        -[8, 7, 4][i] * remove));
    const below = settings.subsonic ? filter('highpass', Math.max(1, Math.min(center-5, settings.subsonic))) : x => x;
    return x => below(cuts[2](cuts[1](cuts[0](x))));
  }
  const dl = detector(), dr = detector(), sl = suppress(), sr = suppress();
  const nativeL = filter('bandpass', center, Math.max(2, center / Math.max(4, settings.high - settings.low)));
  const nativeR = filter('bandpass', center, Math.max(2, center / Math.max(4, settings.high - settings.low)));
  const monoCut = Math.min(180, Math.max(5, settings.monoHz || 105));
  const sideHigh1 = filter('highpass', monoCut), sideHigh2 = filter('highpass', monoCut);
  const midLow1 = filter('lowpass', monoCut), midLow2 = filter('lowpass', monoCut);
  const midHigh1 = filter('highpass', monoCut), midHigh2 = filter('highpass', monoCut);
  const cut = filter('highpass', Math.max(1, Math.min(center-5, settings.subsonic || 13)));
  const tailSettings={...settings,low:Math.max(18,center-2),high:center+2};
  let cursor=-1;
  let gap=points?eventGapMs(points,cursor):Infinity;
  let tail=makeTail(adaptive?{...tailSettings,sustainMs:adaptSustainMs(settings.sustainMs,gap)}:tailSettings);
  let currentRelease=adaptive?Math.exp(-1/(RATE*adaptReleaseMs(settings.release??110,gap)/1000)):release;
  // Restore only the part of the low-frequency signal removed by suppress().
  // The unfiltered mids/highs and stereo placement still follow the existing path.
  const restoreL=protect?filter('lowpass',205):null;
  const restoreR=protect?filter('lowpass',205):null;
  const compressorAttack = Math.exp(-1 / (RATE * .004)), compressorRelease = Math.exp(-1 / (RATE * .12));
  let energy = 0, onTarget = 0, compression = 1, peak = 0, phase = 0;
  // Unlike a static oscillator, drive this from actual low-frequency energy.
  // Existing energy already near the chosen frequency is discounted to avoid doubling.
  const omega = 2 * Math.PI * center / RATE;
  let frequency=smartNotes?smartNotes.find(Boolean)||center:center;
  let desiredFrequency=frequency,noteGate=0,desiredGate=0;
  const pitchSmooth=Math.exp(-1/(RATE*.028));
  const gateOpen=Math.exp(-1/(RATE*.018)),gateClose=Math.exp(-1/(RATE*.085));
  for (let i=0; i<length; i++) {
    let preserve=0,wetMask=1;
    if(points){
      if(cursor+1<points.length&&i>=points[cursor+1]){
        cursor++;
        if(adaptive){
          gap=eventGapMs(points,cursor);
          // The old tail has faded before this boundary. Restart its
          // resonators rather than letting an old note ring into the attack.
          tail=makeTail({...tailSettings,sustainMs:adaptSustainMs(settings.sustainMs,gap)});
          currentRelease=Math.exp(-1/(RATE*adaptReleaseMs(settings.release??110,gap)/1000));
        }
      }
      const since=cursor<0?Infinity:(i-points[cursor])*1000/RATE;
      const until=cursor+1>=points.length?Infinity:(points[cursor+1]-i)*1000/RATE;
      if(protect)preserve=transientBlend(since);
      if(adaptive)wetMask=adaptiveWetMask(since,until);
    }
    if(smartNotes&&i%HOP===0){
      const note=smartNotes[i/HOP]||0;desiredGate=note>0?1:0;
      if(note>0)desiredFrequency=note;
    }
    if(smartNotes){
      frequency=desiredFrequency+(frequency-desiredFrequency)*pitchSmooth;
      const detectorSpeed=desiredGate>noteGate?gateOpen:gateClose;
      noteGate=desiredGate+(noteGate-desiredGate)*detectorSpeed;
    }
    const a=left[i]||0, b=right[i]||0;
    const x=dl(a), y=dr(b), u=nativeL(a), v=nativeR(b);
    const e=(x*x+y*y)/2, ne=(u*u+v*v)/2;
    const coeff=e>energy?attack:currentRelease;
    energy=coeff*energy+(1-coeff)*e;
    onTarget=coeff*onTarget+(1-coeff)*ne;
    const novel=Math.max(0,energy-.7*onTarget);
    const rms=Math.sqrt(novel);
    const requested=Math.max(0,rms-.0025)*2.15*strength*(smartNotes?noteGate:1)*(protect?1-.65*preserve:1);
    // Soft saturation caps the synthetic component before the output compressor.
    const bass=cut(Math.sin(phase)*.7*Math.tanh(requested/.7));
    phase+=smartNotes?2*Math.PI*frequency/RATE:omega;
    if(phase>=2*Math.PI) phase-=2*Math.PI;
    let l=sl(a), r=sr(b);
    if(protect){
      // Track the removed component continuously so the filters are already
      // primed when a short attack arrives. Do not duplicate the whole mix.
      const dryL=restoreL(a-l),dryR=restoreR(b-r);
      l+=.85*preserve*dryL;r+=.85*preserve*dryR;
    }
    if(settings.mono!==false) {
      const mid=(l+r)/2;
      const aligned=midLow2(midLow1(mid))+midHigh2(midHigh1(mid));
      const side=sideHigh2(sideHigh1((l-r)/2));
      l=aligned+side; r=aligned-side;
    }
    const wet=tail((l+r)/2 + bass)*wetMask;
    l+=bass+wet; r+=bass+wet;
    const level=Math.max(Math.abs(l),Math.abs(r));
    const threshold=.75;
    const desired=level>threshold?(threshold/level)**.85:1;
    const c=desired<compression?compressorAttack:compressorRelease;
    compression=c*compression+(1-c)*desired;
    output[0][i]=l*compression;output[1][i]=r*compression;
    peak=Math.max(peak,Math.abs(output[0][i]),Math.abs(output[1][i]));
    if(i%(2*RATE)===0) progress(24+i/length*37,'Перестраиваем бас по референсу…');
  }
  // Short look-ahead peak control: recover gain between transients rather than
  // turning the whole recording down for one rare peak. A conservative -2 dBFS
  // sample ceiling also leaves room for MP3 reconstruction overshoot.
  const block = Math.max(1, Math.round(RATE * .004));
  const peaks = new Float32Array(Math.ceil(length / block));
  for (let i=0;i<length;i++) {
    const j=Math.floor(i/block);
    peaks[j]=Math.max(peaks[j],Math.abs(output[0][i]),Math.abs(output[1][i]));
  }
  let limiting=1;
  const recovery=Math.exp(-1/(RATE*.055));
  for(let i=0;i<length;i++) {
    const j=Math.floor(i/block);
    const upcoming=Math.max(peaks[j],peaks[j+1]||0);
    const target=upcoming>0?Math.min(1,ceiling/upcoming):1;
    limiting=target<limiting?target:target+(limiting-target)*recovery;
    for(const channel of output) channel[i]*=limiting;
  }
  return {output,gain:1};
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
      const power = measure(aligned, sampleCount);
      const after = bandPower(power, low, high);
      self.postMessage({after,...bassStats(power,low,high)});
      return;
    }
    const originalSamples=channels[0].length;
    const reference = settings.reference === true || settings.retune === 'reference';
    const smart = reference && settings.smart === true;
    const speed = reference && settings.screwed === true ? SCREW_SPEED : 1;
    progress(12, 'Измеряем исходный бас…');
    const originalPower=measure(channels,originalSamples);
    const before=bandPower(originalPower,settings.low,settings.high);
    const originalStats=bassStats(originalPower,settings.low,settings.high);
    const working=speed===1?channels:screwChannels(channels);
    const [left,right]=working;
    const power=speed===1?originalPower:measure(working,left.length);
    const beforeTempo=speed!==1?bandPower(power,settings.low,settings.high):undefined;
    const tempoStats=speed!==1?bassStats(power,settings.low,settings.high):null;
    const notes=!reference&&settings.retune==='replace'?bassTimeline(working,settings):null;
    const sourceNotes=smart?smartBassTimeline(working):null;
    const targetNotes=smart?mapSmartNotes(sourceNotes,settings,Math.max(20,Math.min(100,Number(settings.center)||33))):null;
    const bassEvents=reference&&(settings.transients===true||settings.adaptiveTail===true)?detectBassEvents(working):null;
    const sourceHz=sourceNotes?Math.round(sourceNotes.find(Boolean)||0)||null:notes?notes.find(Boolean):findBass(power,settings,speed!==1?beforeTempo:before);
    const {output,gain}=reference?renderReference(left,right,settings,targetNotes,bassEvents):render(left,right,settings,sourceHz,notes);
    const trim=outputTrimDb(settings.outputTrimDb);
    const blob=encode(output,gain*10**(-trim/20),settings.bitrate);
    self.postMessage({
      blob,before,beforeOutside:originalStats.outside,beforeTotalBass:originalStats.totalBass,
      ...(speed!==1?{beforeProcessedTempo:beforeTempo,beforeProcessedTempoOutside:tempoStats.outside,beforeProcessedTempoTotalBass:tempoStats.totalBass}:{}),
      sourceHz,speed,originalSamples,samples:left.length,outputSamples:output[0].length,
      ...(smart?{smartDetectedWindows:sourceNotes.filter(Boolean).length}:{}),
      ...(bassEvents?{detectedBassEvents:bassEvents.length}:{}),
      outputTrimDb:trim
    });
  } catch (error) {
    self.postMessage({ error: error.message || 'Ошибка обработки аудио.' });
  }
};
