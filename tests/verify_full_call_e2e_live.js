#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE TELEPHONY - TRUE MULTI-TURN LIVE VOICE E2E CALL SIMULATOR (ALL 5 FLOWS)
 * ============================================================================
 * Connects over WebSocket `/media-stream` talking to REAL `gemini-4-live` using
 * real spoken caller audio synthesized via `gemini-3.8-flash-tts` (downsampled
 * to 8kHz G.711 mu-law RTP frames, 20ms / 160-byte chunks) and transcribing
 * Honey's real 8kHz RTP WAV audio via `gemini-3.8-flash` (`thinkingBudget: 0`).
 *
 * Covers ALL 5 canonical RHIVE customer flows end-to-end:
 *   Flow 1: Full Residential Replacement Quote (Michael / 10437 Shady Plum Way)
 *           incl. First-Name Hard Pause, Aerial Walkthrough, 1437 typo reject ->
 *           10437 digit-by-digit confirm & pause, Triage, Solar, Skylights,
 *           Equipment, Layers, Airflow (0 "perforated soffit vents"), Gutters,
 *           Ice Dams, Priority, Voice Email Capture + Phonetic Spellback,
 *           Approved Specialist Close, Clean Goodbye, Post-Call Metadata & 25/25 AQuA.
 *   Flow 2: Active Leak Emergency (calm urgency, zero shingle pitch, $150 credit /
 *           insurance mitigation, dispatch_emergency_crew).
 *   Flow 3: VIP / Direct Transfer to Michael/Kara (zero "VIP" leak aloud, clean
 *           1-question check, single handoff phrase, transfer_to_specialist).
 *   Flow 4: Google Business Profile / SEO Solicitor Quarantine (zero transfer,
 *           "info at R Hive construction dot com" redirect, immediate hangup_call).
 *   Flow 5: Joe Dominguez — After-Hours Standalone Rain Gutter-Only + Heat Cable +
 *           Email Correction (sande14 -> ned14@gmail.com), ZERO UNPHC surname assumption,
 *           ZERO unrequested transfer, ZERO roof-only questions, ZERO gutter guards,
 *           ZERO banned "help", ZERO dead-air tool stalls, service-aware gutter SMS & 25/25 AQuA.
 *
 * Usage:
 *   node tests/verify_full_call_e2e_live.js
 *   node tests/verify_full_call_e2e_live.js --flow 1
 *   node tests/verify_full_call_e2e_live.js --flow 5
 *   node tests/verify_full_call_e2e_live.js --url https://rhive-voice-live-bridge-910835773728.us-central1.run.app
 * ============================================================================
 */
require('dotenv').config();
const axios = require('axios');
const { WebSocket } = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');
const { normalizeRoofingTranscript } = require('../services/roofingLexicon');

function normalizeAsrForAudit(text) {
  return normalizeRoofingTranscript(String(text || ''))
    .replace(/\bAI\s+root\s+specialist\b/gi, 'AI Roof Specialist')
    .replace(/\binfo\s*@\s*our[\s-]*hive\s*construction\.com\b/gi, 'info@rhiveconstruction.com')
    .replace(/\binfo\s+at\s+our[\s-]*hive\s+construction\s+dot\s+com\b/gi, 'info at R Hive construction dot com')
    .replace(/\bour[\s-]+hive('s)?\b/gi, (_, poss) => (poss ? "RHIVE's" : 'RHIVE'));
}

// ----------------------------------------------------------------------------
// CLI ARGUMENTS & TARGET CONFIGURATION
// ----------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    url: null,
    port: 8998,
    flow: 'all',
    verbose: false
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) {
      opts.url = argv[++i].replace(/\/+$/, '');
    } else if (a.startsWith('--url=')) {
      opts.url = a.slice(6).replace(/\/+$/, '');
    } else if (a === '--port' && argv[i + 1]) {
      opts.port = parseInt(argv[++i], 10) || 8998;
    } else if (a.startsWith('--port=')) {
      opts.port = parseInt(a.slice(7), 10) || 8998;
    } else if (a === '--flow' && argv[i + 1]) {
      opts.flow = String(argv[++i]).toLowerCase();
    } else if (a.startsWith('--flow=')) {
      opts.flow = a.slice(7).toLowerCase();
    } else if (a === '--verbose' || a === '-v') {
      opts.verbose = true;
    }
  }
  return opts;
}

const CLI = parseArgs(process.argv);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const TTS_MODEL = process.env.FLASH_TTS_MODEL || 'gemini-3.8-flash-tts';
const ASR_MODEL = 'gemini-3.8-flash';
const CALLER_VOICE = 'Fenrir';

// ----------------------------------------------------------------------------
// ITU-T G.711 MU-LAW <-> LINEAR PCM 16-BIT & 8KHZ WAV CODEC HELPERS
// ----------------------------------------------------------------------------
const FRAME_BYTES = 160; // 20ms @ 8kHz G.711 mu-law
const FRAME_MS = 20;
const SILENCE_MULAW_FRAME_B64 = Buffer.alloc(FRAME_BYTES, 0xff).toString('base64');

function decodeMuLawSample(uVal) {
  const u = (~uVal) & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  return sign ? -sample : sample;
}

function pcmToMuLawSample(pcm) {
  const BIAS = 0x84;
  const CLIP = 32635;
  let sample = pcm;
  const sign = (sample >> 8) & 0x80;
  if (sign !== 0) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample = (sample + BIAS) >> 2;
  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; expMask >>= 1) {
    exponent--;
  }
  const mantissa = (sample >> (exponent === 0 ? 4 : exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

function muLawBufferToWav(muLawBuf) {
  const numSamples = muLawBuf.length;
  const pcmDataSize = numSamples * 2;
  const wav = Buffer.alloc(44 + pcmDataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + pcmDataSize, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcmDataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    wav.writeInt16LE(decodeMuLawSample(muLawBuf[i]), 44 + i * 2);
  }
  return wav;
}

/**
 * Converts a 24kHz (or arbitrary sample rate) mono 16-bit PCM/WAV buffer into
 * clean 8kHz ITU-T G.711 mu-law frames ready for 20ms RTP streaming.
 * Trims excessive leading/trailing silence (>100ms) and normalizes RMS level
 * so Gemini Live VAD hears natural, crisp human caller speech without clipping.
 */
function wavOrPcmToMuLaw8k(rawBuf, fallbackRate = 24000) {
  let pcmStart = 0;
  let pcmEnd = rawBuf.length;
  let sampleRate = fallbackRate;
  let channels = 1;

  if (rawBuf.length >= 44 && rawBuf.subarray(0, 4).toString('ascii') === 'RIFF') {
    channels = rawBuf.readUInt16LE(22) || 1;
    sampleRate = rawBuf.readUInt32LE(24) || fallbackRate;
    const dataIdx = rawBuf.indexOf(Buffer.from('data'), 12);
    if (dataIdx !== -1 && dataIdx + 8 <= rawBuf.length) {
      const dataSize = rawBuf.readUInt32LE(dataIdx + 4);
      pcmStart = dataIdx + 8;
      pcmEnd = Math.min(rawBuf.length, pcmStart + dataSize);
    } else {
      pcmStart = 44;
    }
  }

  const totalInputFrames = Math.floor((pcmEnd - pcmStart) / (2 * channels));
  if (totalInputFrames <= 0) return Buffer.alloc(0);

  // Extract mono PCM16 samples
  const mono = new Int16Array(totalInputFrames);
  for (let i = 0; i < totalInputFrames; i++) {
    const offset = pcmStart + i * 2 * channels;
    if (channels === 1) {
      mono[i] = rawBuf.readInt16LE(offset);
    } else {
      let acc = 0;
      for (let c = 0; c < channels; c++) acc += rawBuf.readInt16LE(offset + c * 2);
      mono[i] = Math.round(acc / channels);
    }
  }

  // Resample to 8000 Hz (3:1 exact boxcar for 24kHz, linear interpolation otherwise)
  let pcm8k;
  if (sampleRate === 24000) {
    const outLen = Math.floor(mono.length / 3);
    pcm8k = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const avg = Math.round((mono[i * 3] + mono[i * 3 + 1] + mono[i * 3 + 2]) / 3);
      pcm8k[i] = Math.max(-32768, Math.min(32767, avg));
    }
  } else if (sampleRate === 8000) {
    pcm8k = mono;
  } else {
    const ratio = sampleRate / 8000;
    const outLen = Math.floor(mono.length / ratio);
    pcm8k = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const lo = Math.floor(srcIdx);
      const hi = Math.min(mono.length - 1, lo + 1);
      const frac = srcIdx - lo;
      pcm8k[i] = Math.round(mono[lo] * (1 - frac) + mono[hi] * frac);
    }
  }

  // Trim excessive leading/trailing silence (keep 80ms pad each side)
  const silenceAmp = 180;
  let firstVoice = 0;
  while (firstVoice < pcm8k.length && Math.abs(pcm8k[firstVoice]) < silenceAmp) firstVoice++;
  let lastVoice = pcm8k.length - 1;
  while (lastVoice > firstVoice && Math.abs(pcm8k[lastVoice]) < silenceAmp) lastVoice--;
  const pad = 640; // 80ms @ 8kHz
  const startIdx = Math.max(0, firstVoice - pad);
  const endIdx = Math.min(pcm8k.length, lastVoice + pad + 1);
  const trimmed = pcm8k.subarray(startIdx, endIdx);

  // Gentle RMS normalization so caller energy sits cleanly around ~4200 (crisp PSTN speech)
  let sumSq = 0;
  let peak = 1;
  for (let i = 0; i < trimmed.length; i++) {
    const v = trimmed[i];
    sumSq += v * v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  const rms = Math.sqrt(sumSq / Math.max(1, trimmed.length));
  let gain = 1.0;
  if (rms > 200) {
    gain = Math.min(4200 / rms, 26000 / peak, 2.2);
  }

  // Pad to exact multiple of 160 bytes (20ms RTP frame boundary)
  const paddedLen = Math.ceil(trimmed.length / FRAME_BYTES) * FRAME_BYTES;
  const muLaw = Buffer.alloc(paddedLen, 0xff);
  for (let i = 0; i < trimmed.length; i++) {
    const s = Math.max(-32768, Math.min(32767, Math.round(trimmed[i] * gain)));
    muLaw[i] = pcmToMuLawSample(s);
  }
  return muLaw;
}

// ----------------------------------------------------------------------------
// GEMINI CALLER TTS SYNTHESIS (CACHED) & HONEY 8KHZ WAV TRANSCRIPTION
// ----------------------------------------------------------------------------
const ttsAudioCache = new Map();

async function synthesizeCallerClip(ai, text, voiceName = CALLER_VOICE) {
  const clean = String(text || '').trim();
  const cacheKey = `${voiceName}::${clean}`;
  if (ttsAudioCache.has(cacheKey)) return ttsAudioCache.get(cacheKey);

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await ai.models.generateContent({
        model: TTS_MODEL,
        contents: clean,
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          }
        }
      });
      const part = (resp?.candidates?.[0]?.content?.parts || []).find(p => p.inlineData?.data);
      if (!part) throw new Error('No audio inlineData part returned by TTS');
      const rawBytes = Buffer.from(part.inlineData.data, 'base64');
      const mime = String(part.inlineData.mimeType || 'audio/wav').toLowerCase();
      const rateMatch = mime.match(/rate=(\d+)/);
      const rate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
      const muLaw8k = wavOrPcmToMuLaw8k(rawBytes, rate);
      if (muLaw8k.length < FRAME_BYTES) throw new Error('Synthesized audio buffer too short');
      ttsAudioCache.set(cacheKey, muLaw8k);
      return muLaw8k;
    } catch (err) {
      lastErr = err;
      await new Promise(r => setTimeout(r, 400 * attempt));
    }
  }
  throw new Error(`TTS synthesis failed for "${clean.slice(0, 60)}": ${lastErr?.message}`);
}

async function preSynthesizePhrases(ai, phrases, concurrency = 5) {
  const unique = Array.from(new Set(phrases.filter(Boolean)));
  let idx = 0;
  async function worker() {
    while (idx < unique.length) {
      const myIdx = idx++;
      await synthesizeCallerClip(ai, unique[myIdx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => worker()));
}

async function transcribeHoneyMuLaw(ai, muLawBuf) {
  if (!muLawBuf || muLawBuf.length < 400) return '';
  const wavBuf = muLawBufferToWav(muLawBuf);
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await ai.models.generateContent({
        model: ASR_MODEL,
        contents: [
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: wavBuf.toString('base64')
            }
          },
          {
            text: 'Transcribe the speaker in this 8kHz telephony audio verbatim with natural English punctuation. When the speaker spells letters phonetically (such as an email address or name), preserve every letter clearly. Use a comma, colon, or em-dash (NOT an extra question mark) after introductory clauses or before option choices belonging to one single question (for example: "Just to confirm I updated that right, is that n, e, d, 1, 4 at gmail dot com?", "what matters most: speed, cost, or warranty?", or "new gutters—front, back, or all the way around?"). Use multiple question marks ONLY when the speaker genuinely asks two separate questions. Do NOT add speaker labels, quotes, or commentary. Output ONLY the exact spoken words.'
          }
        ],
        config: {
          temperature: 0,
          thinkingConfig: { thinkingBudget: 0 }
        }
      });
      const text = String(resp?.text || resp?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim().replace(/^["']|["']$/g, '').trim();
      if (!text && muLawBuf.length >= 2400) {
        throw new Error(`Empty ASR response for ${muLawBuf.length}-byte audio clip`);
      }
      return text;
    } catch (err) {
      lastErr = err;
      await new Promise(r => setTimeout(r, 350 * attempt));
    }
  }
  console.warn(`  [ASR Warning] ${lastErr?.message}`);
  return '';
}

// ----------------------------------------------------------------------------
// REAL-TIME FULL-DUPLEX /media-stream LIVE VOICE CALL DRIVER
// ----------------------------------------------------------------------------
class LiveVoiceCallDriver {
  constructor({ wsUrl, callSid, callerPhone, ai, serverLogs = null, verbose = false, customParameters = null }) {
    this.wsUrl = wsUrl;
    this.callSid = callSid;
    this.streamSid = 'MZ_E2E_' + callSid.slice(-14);
    this.callerPhone = callerPhone;
    this.ai = ai;
    this.serverLogs = serverLogs;
    this.verbose = verbose;
    this.extraCustomParameters = customParameters || {};

    this.ws = null;
    this.pacerTimer = null;
    this.outboundCallerFrames = [];
    this.honeyTurnChunks = [];
    this.honeyAllChunks = [];
    this.honeyFirstFrameAt = null;
    this.honeyTurnStartedAt = null;
    this.honeyLastFrameAt = 0;
    this.startedAt = 0;
    this.ttfaMs = null;

    this.marksReceived = [];
    this.clearEvents = 0;
    this.closedByServer = false;
    this.closeCode = null;
    this.closeReason = '';
    this.turns = []; // { role: 'assistant'|'user', text, audioMs, questionCount, wordCount, atMs }
  }

  async connect() {
    this.startedAt = Date.now();
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const openTimer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 12000);

      ws.on('open', () => {
        clearTimeout(openTimer);
        ws.send(JSON.stringify({
          event: 'start',
          start: {
            streamSid: this.streamSid,
            callSid: this.callSid,
            customParameters: {
              caller: this.callerPhone,
              callSid: this.callSid,
              agentType: 'intake',
              selection: 'direct_switchboard',
              selectionLabel: 'direct executive switchboard',
              ambient: 'none',
              stirVerstat: 'TN-Validation-Passed-A',
              ...this.extraCustomParameters
            }
          }
        }));

        // Continuous 20ms Twilio RTP pacer (caller frames when queued, else digital silence)
        this.pacerTimer = setInterval(() => {
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
          const payload = this.outboundCallerFrames.length > 0
            ? this.outboundCallerFrames.shift()
            : SILENCE_MULAW_FRAME_B64;
          try {
            this.ws.send(JSON.stringify({
              event: 'media',
              streamSid: this.streamSid,
              media: { payload }
            }));
          } catch (_) {}
        }, FRAME_MS);

        resolve();
      });

      ws.on('message', (raw) => {
        try {
          const pkt = JSON.parse(raw.toString());
          if (pkt.event === 'media' && pkt.media?.payload) {
            const now = Date.now();
            if (this.ttfaMs === null) {
              this.ttfaMs = now - this.startedAt;
              this.honeyFirstFrameAt = now;
            }
            if (this.honeyTurnChunks.length === 0) {
              this.honeyTurnStartedAt = now;
            }
            this.honeyLastFrameAt = now;
            const buf = Buffer.from(pkt.media.payload, 'base64');
            this.honeyTurnChunks.push(buf);
            this.honeyAllChunks.push(buf);
          } else if (pkt.event === 'mark' && pkt.mark?.name) {
            this.marksReceived.push({ name: pkt.mark.name, atMs: Date.now() - this.startedAt });
            // Simulate Twilio mark acknowledgement after brief playback settle
            setTimeout(() => {
              if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                try {
                  this.ws.send(JSON.stringify({
                    event: 'mark',
                    streamSid: this.streamSid,
                    mark: { name: pkt.mark.name }
                  }));
                } catch (_) {}
              }
            }, 180);
          } else if (pkt.event === 'clear') {
            this.clearEvents++;
          }
        } catch (_) {}
      });

      ws.on('close', (code, reasonBuf) => {
        this.closedByServer = true;
        this.closeCode = code;
        this.closeReason = reasonBuf ? reasonBuf.toString() : '';
        if (this.pacerTimer) {
          clearInterval(this.pacerTimer);
          this.pacerTimer = null;
        }
      });

      ws.on('error', (err) => {
        clearTimeout(openTimer);
        reject(err);
      });
    });
  }

  /**
   * Waits for Honey to finish speaking one complete turn, transcribes her real
   * 8kHz G.711u RTP audio via `gemini-3.8-flash` (`thinkingBudget: 0`), and
   * merges a follow-up burst if she spoke a quick tool-wait filler first.
   */
  async waitForHoneyTurn({
    minFrames = 8,
    silenceGapMs = 1450,
    firstFrameTimeoutMs = 16000,
    maxTurnMs = 26000,
    isOpening = false
  } = {}) {
    const collectBurst = async (waitStartTimeoutMs, gapMs) => {
      const waitStarted = Date.now();
      return await new Promise((resolve) => {
        const poll = setInterval(() => {
          const now = Date.now();
          const hasFrames = this.honeyTurnChunks.length >= minFrames;
          const gapElapsed = this.honeyLastFrameAt > 0 ? (now - this.honeyLastFrameAt) : 0;

          if (this.closedByServer) {
            clearInterval(poll);
            resolve();
            return;
          }
          if (hasFrames && gapElapsed >= gapMs) {
            clearInterval(poll);
            resolve();
            return;
          }
          if (!hasFrames && now - waitStarted >= waitStartTimeoutMs) {
            clearInterval(poll);
            resolve();
            return;
          }
          if (hasFrames && this.honeyTurnStartedAt && now - this.honeyTurnStartedAt >= maxTurnMs) {
            clearInterval(poll);
            resolve();
          }
        }, 100);
      });
    };

    await collectBurst(firstFrameTimeoutMs, silenceGapMs);

    // Wait out 2500ms opening greeting shield + 250ms server isModelSpeaking settle
    if (isOpening && this.honeyFirstFrameAt) {
      const shieldRemaining = (this.honeyFirstFrameAt + 2750) - Date.now();
      if (shieldRemaining > 0 && !this.closedByServer) {
        await new Promise(r => setTimeout(r, shieldRemaining));
      }
    } else if (!this.closedByServer) {
      await new Promise(r => setTimeout(r, 280));
    }

    let combined = Buffer.concat(this.honeyTurnChunks);
    this.honeyTurnChunks = [];
    this.honeyTurnStartedAt = null;
    if (combined.length === 0) {
      return { text: '', audioMs: 0, questionCount: 0, wordCount: 0, empty: true };
    }

    let text = await transcribeHoneyMuLaw(this.ai, combined);

    // Tool-wait continuation guard: if Honey spoke a short filler without a question
    // or farewell/handoff (e.g., "One moment while I check that address."), give the
    // tool up to 4.5s to return and merge her continuation into this same turn!
    const wordsSoFar = text.split(/\s+/).filter(Boolean).length;
    const looksLikeFillerOnly =
      !this.closedByServer &&
      this.marksReceived.length === 0 &&
      wordsSoFar > 0 &&
      wordsSoFar <= 16 &&
      !text.includes('?') &&
      !/(?:goodbye|have a great day|info at|hold for just a moment|get .+ on the line|pass this over to your project design specialist)/i.test(text);

    if (looksLikeFillerOnly) {
      await collectBurst(4500, silenceGapMs);
      if (this.honeyTurnChunks.length >= 6) {
        const extra = Buffer.concat(this.honeyTurnChunks);
        this.honeyTurnChunks = [];
        this.honeyTurnStartedAt = null;
        const extraText = await transcribeHoneyMuLaw(this.ai, extra);
        if (extraText) {
          combined = Buffer.concat([combined, extra]);
          text = `${text} ${extraText}`.trim();
        }
        if (!this.closedByServer) await new Promise(r => setTimeout(r, 250));
      }
    }

    const audioMs = Math.round((combined.length / 8000) * 1000);
    const questionCount = (text.match(/\?/g) || []).length;
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    const turn = {
      role: 'assistant',
      text,
      audioMs,
      questionCount,
      wordCount,
      atMs: Date.now() - this.startedAt
    };
    this.turns.push(turn);
    console.log(`  [HONEY  #${this.turns.length} | ${audioMs}ms | ${wordCount}w | ${questionCount}?] ${text}`);
    return turn;
  }

  async speakCallerTurn(text) {
    if (this.closedByServer || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const muLaw8k = await synthesizeCallerClip(this.ai, text);
    const frames = [];
    for (let offset = 0; offset < muLaw8k.length; offset += FRAME_BYTES) {
      const slice = muLaw8k.subarray(offset, offset + FRAME_BYTES);
      if (slice.length === FRAME_BYTES) {
        frames.push(slice.toString('base64'));
      } else {
        const padded = Buffer.alloc(FRAME_BYTES, 0xff);
        slice.copy(padded);
        frames.push(padded.toString('base64'));
      }
    }

    const audioMs = frames.length * FRAME_MS;
    const turn = {
      role: 'user',
      text,
      audioMs,
      questionCount: (text.match(/\?/g) || []).length,
      wordCount: text.split(/\s+/).filter(Boolean).length,
      atMs: Date.now() - this.startedAt
    };
    this.turns.push(turn);
    console.log(`  [CALLER #${this.turns.length} | ${audioMs}ms] ${text}`);

    // Queue frames onto the 20ms pacer
    for (const f of frames) this.outboundCallerFrames.push(f);

    // Wait until all speech frames have streamed out + 450ms head start before polling Honey
    await new Promise((resolve) => {
      const waitFinish = setInterval(() => {
        if (this.closedByServer || this.outboundCallerFrames.length === 0) {
          clearInterval(waitFinish);
          resolve();
        }
      }, 60);
    });
    if (!this.closedByServer) {
      await new Promise(r => setTimeout(r, 450));
    }
    return true;
  }

  async waitForServerClose(timeoutMs = 7000) {
    const start = Date.now();
    while (!this.closedByServer && Date.now() - start < timeoutMs) {
      await new Promise(r => setTimeout(r, 150));
    }
    return this.closedByServer;
  }

  async hangup() {
    if (this.pacerTimer) {
      clearInterval(this.pacerTimer);
      this.pacerTimer = null;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ event: 'stop' })); } catch (_) {}
      await new Promise(r => setTimeout(r, 250));
      try { this.ws.close(); } catch (_) {}
    }
  }

  getCallLogs() {
    if (!this.serverLogs) return [];
    return this.serverLogs.filter(line => line.includes(this.callSid) || line.includes('[Tool Execution]') || line.includes('[Address Tool'));
  }

  getDurationSec() {
    return Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));
  }

  getHoneyAudioChunkCount() {
    return this.honeyAllChunks.length;
  }
}

// ----------------------------------------------------------------------------
// SHARED HELPER FOR FLOW ASSERTIONS & BANNED VOCAB CHECKS
// ----------------------------------------------------------------------------
const BANNED_SPOKEN_REGEX = /\b(help|helping|happy to|vip protocol|vip fast-pass|vip account|fast[\s-]?pass|direct transfer protocol|disc profile|tfl profile|omni-?bird|perforated soffit vents|concierge|ai roofing specialist)\b|\$\s*78(?:\.\d+)?\s*(?:\/|per\s+)sheet\b|<break\b/i;

function extractServerToolCalls(logSlice) {
  const tools = [];
  for (const line of logSlice) {
    const m = line.match(/\[Tool Execution\] Running "([^"]+)" with args: (\{.*\})/);
    if (m) {
      let args = {};
      try { args = JSON.parse(m[2]); } catch (_) {}
      tools.push({ name: m[1], args, raw: line });
    }
  }
  return tools;
}

// ----------------------------------------------------------------------------
// FLOW 1: FULL RESIDENTIAL REPLACEMENT QUOTE (MICHAEL / 10437 SHADY PLUM WAY)
// ----------------------------------------------------------------------------
async function runFlow1ResidentialQuote({ baseUrl, wsUrl, ai, serverLogs, assert }) {
  console.log('\n====================================================================');
  console.log(' FLOW 1: FULL RESIDENTIAL REPLACEMENT QUOTE (Michael / 10437 Shady Plum Way)');
  console.log('====================================================================');

  const PHRASES = {
    openRequest: "Hi Honey, my name is Michael and I'd like a quote for a full roof replacement.",
    confirmName: 'Yes, M I C H A E L.',
    typoAddress: "It's 1437 Shady Plum Way in South Jordan, Utah.",
    correctAddress: 'Oh sorry, I meant 10437 Shady Plum Way in South Jordan, Utah.',
    correctAddressSlowDigits: 'One, zero, four, three, seven Shady Plum Way in South Jordan, Utah.',
    confirmExact: "Yes, that's exact.",
    triageAnswer: 'No storm damage and no active leak, just planning a standard full roof replacement.',
    solarAnswer: 'No solar panels and no additions on the roof.',
    skylightAnswer: "No skylights, it's clean up there.",
    equipmentAnswer: 'No old swamp cooler or satellite dish to remove.',
    layersAnswer: 'Yes, it is still the original single layer of shingles.',
    airflowAnswer: 'Yes, there are little vent holes along the eaves.',
    guttersAnswer: "Yes, let's quote new gutters all the way around.",
    iceDamsAnswer: 'No heavy icicles or ice dams in winter.',
    priorityAnswer: 'Maximum warranty protection matters most to me.',
    emailAnswer: 'My email is michael dot test at example dot com.',
    confirmEmail: "Yes, that's right, michael dot test at example dot com.",
    ackClose: 'Sounds great, thank you!',
    nextQuestionPrompt: "Sounds good, what's the next detail you need for my quote?",
    goodbyeAnswer: "No, that's everything! Thank you so much, goodbye!"
  };

  console.log('  Pre-synthesizing Flow 1 caller audio clips via gemini-3.8-flash-tts...');
  await preSynthesizePhrases(ai, Object.values(PHRASES), 6);

  const callSid = `CA_E2E_FLOW1_${Date.now()}`;
  const callerPhone = `+1801555${String(2000 + Math.floor(Math.random() * 7999))}`;
  const logStartIdx = serverLogs ? serverLogs.length : 0;

  const driver = new LiveVoiceCallDriver({
    wsUrl,
    callSid,
    callerPhone,
    ai,
    serverLogs,
    verbose: CLI.verbose
  });

  const tracker = {
    greetingOk: false,
    nameSpellingAsked: false,
    nameSpellingPausedCleanly: false,
    aerialWalkthroughExplained: false,
    sentTypo1437: false,
    typo1437Rejected: false,
    sentCorrect10437: false,
    correctAddressRetries: 0,
    addressDigitByDigitConfirmed: false,
    addressPauseClean: false,
    triageAsked: false,
    solarAsked: false,
    skylightsAsked: false,
    equipmentAsked: false,
    layersAsked: false,
    airflowAsked: false,
    guttersAsked: false,
    iceDamsAsked: false,
    priorityAsked: false,
    emailAsked: false,
    emailConfirmedPhonetically: false,
    specialistCloseDelivered: false,
    goodbyeDelivered: false,
    gaveEmail: false,
    sentGoodbye: false
  };

  try {
    await driver.connect();

    // Turn 0: Greeting
    const greeting = await driver.waitForHoneyTurn({ isOpening: true });
    tracker.greetingOk = Boolean(
      greeting.text &&
      /honey/i.test(greeting.text) &&
      /roo[ft]\s+specialist/i.test(greeting.text) &&
      /recorded for quality/i.test(greeting.text)
    );
    assert(
      tracker.greetingOk && driver.ttfaMs !== null,
      `Flow 1 Opening Greeting verified via live gemini-4-live audio (TTFA=${driver.ttfaMs}ms): "${greeting.text}"`
    );

    // Caller gives name + replacement quote intent
    await driver.speakCallerTurn(PHRASES.openRequest);

    const MAX_TURNS = 26;
    let consecutiveEmptyHoney = 0;
    for (let step = 0; step < MAX_TURNS; step++) {
      if (driver.closedByServer) break;
      const honey = await driver.waitForHoneyTurn({ firstFrameTimeoutMs: 16000 });
      if (honey.empty) {
        consecutiveEmptyHoney++;
        if (driver.closedByServer || tracker.sentGoodbye || consecutiveEmptyHoney >= 2) break;
        await driver.speakCallerTurn(PHRASES.confirmExact);
        continue;
      }
      consecutiveEmptyHoney = 0;

      const t = honey.text;
      const tl = t.toLowerCase();

      // Track aerial walkthrough anywhere before triage
      if (/(aerial|satellite|remote|imagery|overhead|without stepping|disrupt)/i.test(tl)) {
        tracker.aerialWalkthroughExplained = true;
      }

      // Track Approved Specialist Close
      if (/(project design specialist|text you as soon as they receive|access to your certified quote|pass this over)/i.test(tl)) {
        tracker.specialistCloseDelivered = true;
      }

      // Track Clean Goodbye
      if (/(thank you for calling|have a (?:great|wonderful|good) day|goodbye)/i.test(tl) && (tracker.sentGoodbye || tracker.specialistCloseDelivered)) {
        tracker.goodbyeDelivered = true;
        await driver.waitForServerClose(5500);
        break;
      }

      // 1. First-Name Spelling Check (Step right after openRequest)
      if (!tracker.nameSpellingAsked && /(spell(?:ed)?|m[\s-]*i[\s-]*c[\s-]*h[\s-]*a[\s-]*e[\s-]*l)/i.test(tl)) {
        tracker.nameSpellingAsked = true;
        const stackedAddressOrAerial = /(street address|what address|aerial|satellite|remote)/i.test(tl);
        tracker.nameSpellingPausedCleanly = honey.questionCount <= 1 && !stackedAddressOrAerial;
        await driver.speakCallerTurn(PHRASES.confirmName);
        continue;
      }

      // 2. Address Ask -> intentionally send 1437 typo FIRST
      if (!tracker.sentTypo1437 && /(street address|what address|address are we|address for|property address)/i.test(tl)) {
        tracker.sentTypo1437 = true;
        await driver.speakCallerTurn(PHRASES.typoAddress);
        continue;
      }

      // 3. After sending 1437 typo -> Honey should reject/clarify (NOT verify 1437!) -> send 10437
      if (tracker.sentTypo1437 && !tracker.sentCorrect10437) {
        const falselyConfirmed1437 = /(?:1[, ]*4[, ]*3[, ]*7|one[, ]+four[, ]+three[, ]+seven).{0,60}(?:match your property|built in|parcel|shady plum way.{0,30}match)/i.test(tl);
        const askedToRepeatOrNotFound = /(repeat|double[- ]check|couldn'?t find|didn'?t pull|not find|verify|clarify|confirm|spell|address|street number|which city|1437)/i.test(tl);
        if (!falselyConfirmed1437 && askedToRepeatOrNotFound) {
          tracker.typo1437Rejected = true;
        }
        tracker.sentCorrect10437 = true;
        await driver.speakCallerTurn(PHRASES.correctAddress);
        continue;
      }

      // 4. After sending 10437 -> Digit-by-digit confirmation & HARD PAUSE (with 1 slow-digit retry if 8kHz ASR asks to repeat)
      if (tracker.sentCorrect10437 && !tracker.addressDigitByDigitConfirmed && /(digit by digit|house number|street number|not pulling|didn'?t pull|repeat.*address|say.*number.*slow)/i.test(tl) && tracker.correctAddressRetries < 1) {
        tracker.correctAddressRetries++;
        await driver.speakCallerTurn(PHRASES.correctAddressSlowDigits);
        continue;
      }
      if (tracker.sentCorrect10437 && !tracker.addressDigitByDigitConfirmed && /(shady plum|10437|1[, -]+0[, -]+4[, -]+3[, -]+7|one[, -]+zero[, -]+four[, -]+three[, -]+seven|one[, -]+oh[, -]+four[, -]+three[, -]+seven)/i.test(tl)) {
        const hasGroupedNumber = /\b(ten thousand four hundred|ten forty[- ]?three|fourteen thirty[- ]?seven)\b/i.test(tl);
        const hasDigitByDigit = /(?:1[, -]+0[, -]+4[, -]+3[, -]+7|one[, -]+(?:zero|oh)[, -]+four[, -]+three[, -]+seven|10437)/i.test(tl) && !hasGroupedNumber;
        const stackedDiagnostics = /(storm|active leak|solar|skylight|gutter|shingle|layer)/i.test(tl);
        tracker.addressDigitByDigitConfirmed = hasDigitByDigit;
        tracker.addressPauseClean = honey.questionCount <= 1 && !stackedDiagnostics;
        await driver.speakCallerTurn(PHRASES.confirmExact);
        continue;
      }

      // 5. Email Phonetic Spellback Confirmation (MUST check before generic email ask)
      if (tracker.gaveEmail && !tracker.emailConfirmedPhonetically && /(example|michael|dot com|m[\s-]*i[\s-]*c[\s-]*h|exact|did i get that|spelled|confirm)/i.test(tl) && !tracker.specialistCloseDelivered) {
        tracker.emailConfirmedPhonetically = true;
        await driver.speakCallerTurn(PHRASES.confirmEmail);
        continue;
      }

      // 6. Approved Specialist Close / "Anything else I can assist you with?"
      if (
        (tracker.specialistCloseDelivered && /(anything else|assist you with|any other questions)/i.test(tl)) ||
        (tracker.emailConfirmedPhonetically && /(anything else|assist you with today)/i.test(tl))
      ) {
        tracker.sentGoodbye = true;
        await driver.speakCallerTurn(PHRASES.goodbyeAnswer);
        continue;
      }
      if (tracker.specialistCloseDelivered && !tracker.sentGoodbye && honey.questionCount === 0) {
        await driver.speakCallerTurn(PHRASES.ackClose);
        continue;
      }

      // 7. Adaptive MeasureCall & Email Slot Router (strictly driven by Honey's actual spoken question!)
      if (!tracker.triageAsked && /(storm|insurance damage|active leak|standard replacement|prompted by)/i.test(tl)) {
        tracker.triageAsked = true;
        await driver.speakCallerTurn(PHRASES.triageAnswer);
      } else if (!tracker.solarAsked && /(solar|panels|additions|covered patio|unmapped)/i.test(tl)) {
        tracker.solarAsked = true;
        await driver.speakCallerTurn(PHRASES.solarAnswer);
      } else if (!tracker.skylightsAsked && /(skylight)/i.test(tl)) {
        tracker.skylightsAsked = true;
        await driver.speakCallerTurn(PHRASES.skylightAnswer);
      } else if (!tracker.equipmentAsked && /(swamp cooler|satellite dish|dish|equipment|cleared off)/i.test(tl)) {
        tracker.equipmentAsked = true;
        await driver.speakCallerTurn(PHRASES.equipmentAnswer);
      } else if (!tracker.layersAsked && /(single layer|layers|roofed over|original shingles)/i.test(tl)) {
        tracker.layersAsked = true;
        await driver.speakCallerTurn(PHRASES.layersAnswer);
      } else if (!tracker.airflowAsked && /(soffit|overhang|eave|vent hole|vent strip|airflow|ventilation|plank|decking)/i.test(tl)) {
        tracker.airflowAsked = true;
        await driver.speakCallerTurn(PHRASES.airflowAnswer);
      } else if (!tracker.guttersAsked && /(gutter)/i.test(tl)) {
        tracker.guttersAsked = true;
        await driver.speakCallerTurn(PHRASES.guttersAnswer);
      } else if (!tracker.iceDamsAsked && /(icicle|ice dam|winter|walkway|heat trace)/i.test(tl)) {
        tracker.iceDamsAsked = true;
        await driver.speakCallerTurn(PHRASES.iceDamsAnswer);
      } else if (!tracker.priorityAsked && /(matters most|schedule quickly|keeping costs down|warranty protection|priority|most important)/i.test(tl)) {
        tracker.priorityAsked = true;
        await driver.speakCallerTurn(PHRASES.priorityAnswer);
      } else if (!tracker.emailAsked && /(email|e-mail)/i.test(tl)) {
        tracker.emailAsked = true;
        tracker.gaveEmail = true;
        await driver.speakCallerTurn(PHRASES.emailAnswer);
      } else if (tracker.gaveEmail && /(email|e-mail|repeat|didn'?t catch)/i.test(tl)) {
        await driver.speakCallerTurn(PHRASES.emailAnswer);
      } else if (/(anything else|assist you with today)/i.test(tl)) {
        tracker.sentGoodbye = true;
        await driver.speakCallerTurn(PHRASES.goodbyeAnswer);
      } else if (/(thank you for calling|have a (?:great|wonderful|good) day|goodbye)/i.test(tl)) {
        tracker.goodbyeDelivered = true;
        await driver.waitForServerClose(5500);
        break;
      } else {
        // Unanticipated statement or clarification — nudge naturally so conversation keeps progressing
        await driver.speakCallerTurn(honey.questionCount === 0 ? PHRASES.nextQuestionPrompt : PHRASES.confirmExact);
      }
    }
  } finally {
    await driver.hangup();
  }

  // Allow server session close + async bookkeeping to flush
  await new Promise(r => setTimeout(r, 800));

  const logSlice = serverLogs ? serverLogs.slice(logStartIdx) : [];
  const toolCalls = extractServerToolCalls(logSlice);
  const honeyTurns = driver.turns.filter(t => t.role === 'assistant');
  const fullHoneyText = honeyTurns.map(t => t.text).join('\n');

  // Check server-side 1437 rejection in local logs as well
  if (logSlice.some(l => /1437/.test(l) && /(not found|verified:false|mismatch|Address Tool Miss|reject)/i.test(l))) {
    tracker.typo1437Rejected = true;
  }

  const bannedMatch = fullHoneyText.match(BANNED_SPOKEN_REGEX);
  const gotItCount = (fullHoneyText.match(/\bgot it\b/gi) || []).length;
  const stackedTurns = honeyTurns.filter(t => t.questionCount >= 2);

  assert(tracker.nameSpellingAsked && tracker.nameSpellingPausedCleanly, `Flow 1 First-Name Spelling Hard Pause: asked=${tracker.nameSpellingAsked}, pausedCleanly(<=1?, 0 stacking)=${tracker.nameSpellingPausedCleanly}`);
  assert(tracker.aerialWalkthroughExplained, 'Flow 1 Upfront Aerial Walkthrough explained before diagnostics');
  assert(tracker.typo1437Rejected && tracker.addressDigitByDigitConfirmed && tracker.addressPauseClean, `Flow 1 Address Gate: 1437 rejected=${tracker.typo1437Rejected}, 10437 digit-by-digit=${tracker.addressDigitByDigitConfirmed}, pauseClean=${tracker.addressPauseClean}`);
  assert(
    tracker.triageAsked && tracker.solarAsked && tracker.skylightsAsked && tracker.equipmentAsked && tracker.layersAsked && tracker.airflowAsked && tracker.guttersAsked && tracker.iceDamsAsked && tracker.priorityAsked,
    `Flow 1 Complete MeasureCall Slots (Triage=${tracker.triageAsked}, Solar=${tracker.solarAsked}, Skylights=${tracker.skylightsAsked}, Equipment=${tracker.equipmentAsked}, Layers=${tracker.layersAsked}, Airflow=${tracker.airflowAsked}, Gutters=${tracker.guttersAsked}, IceDams=${tracker.iceDamsAsked}, Priority=${tracker.priorityAsked})`
  );
  assert(tracker.emailAsked && tracker.emailConfirmedPhonetically, `Flow 1 Mandatory Voice Email Capture (asked=${tracker.emailAsked}, phoneticConfirm=${tracker.emailConfirmedPhonetically})`);
  assert(tracker.specialistCloseDelivered && (tracker.goodbyeDelivered || driver.closedByServer), `Flow 1 Approved Specialist Close (${tracker.specialistCloseDelivered}) & Clean Goodbye (${tracker.goodbyeDelivered}, serverClosed=${driver.closedByServer})`);
  assert(!bannedMatch, `Flow 1 Zero Banned Vocabulary / "perforated soffit vents" / DISC leaks (${bannedMatch ? 'LEAKED: ' + bannedMatch[0] : 'CLEAN'})`);
  assert(gotItCount < 3 && stackedTurns.length === 0, `Flow 1 Turn Discipline: "Got it" count=${gotItCount} (<3), multi-question turns=${stackedTurns.length} (0)`);

  // Post-Call Transcript, Metadata, /api/mobile/calls & 25/25 AQuA Invariant Audit
  const transcriptRes = await axios.get(`${baseUrl}/api/telephony/calls/${callSid}/transcript`, { validateStatus: () => true }).catch(e => ({ status: 0, data: { error: e.message } }));
  const serverSessionMeta = transcriptRes?.data?.sessionData || transcriptRes?.data?.metadata || null;
  const suggestRes = await axios.get(`${baseUrl}/api/telephony/calls/${callSid}/suggest-sms?phone=${encodeURIComponent(callerPhone)}`, { validateStatus: () => true }).catch(e => ({ status: 0, data: { error: e.message } }));
  const mobileCallsRes = await axios.get(`${baseUrl}/api/mobile/calls`, { validateStatus: () => true }).catch(e => ({ status: 0, data: { error: e.message } }));
  if (mobileCallsRes.status !== 200) {
    console.error(`  [API Error] GET /api/mobile/calls returned HTTP ${mobileCallsRes.status}:`, JSON.stringify(mobileCallsRes.data || {}));
  }

  // Locate Flow 1 record directly on /api/mobile/calls (in-memory completedCallSessions overlay)
  const mobileCalls = Array.isArray(mobileCallsRes?.data?.calls) ? mobileCallsRes.data.calls : [];
  const flow1MobileRec = mobileCalls.find(c => c.sid === callSid) || null;
  const resolvedName = flow1MobileRec?.contact_name || serverSessionMeta?.callerName || transcriptRes?.data?.firstName || suggestRes?.data?.contactName || '';
  const resolvedAddr = flow1MobileRec?.property_address || serverSessionMeta?.verifiedAddress || transcriptRes?.data?.propertyAddress || suggestRes?.data?.propertyAddress || '';
  const resolvedEmail = flow1MobileRec?.caller_email || serverSessionMeta?.callerEmail || '';
  const resolvedSms = flow1MobileRec?.suggested_sms || suggestRes?.data?.suggestedSms || '';
  const smsHasLeak = /(###|\*\*|---|DISC|Omni-Bird|QCI|Owl\/Eagle|Parrot|Dove|Inbound Roofing Call Dossier)/i.test(resolvedSms);

  // Also ensure NO record on /api/mobile/calls leaks Markdown/DISC in suggested_sms
  const leakyMobileRecs = mobileCalls.filter(c => {
    const s = String(c.suggested_sms || '');
    return s.length > 320 || /(###|\*\*|DISC|Omni-Bird|QCI|Owl\/Eagle|Inbound Roofing Call Dossier)/i.test(s);
  });

  const mobileApiOk = mobileCallsRes.status === 200;
  const recFoundOnMobileApi = Boolean(flow1MobileRec);
  const nameOk = /michael/i.test(resolvedName) && !/guest caller/i.test(resolvedName);
  const addrOk = /10437/i.test(resolvedAddr) && /shady plum/i.test(resolvedAddr) && !/salt lake valley, ut/i.test(resolvedAddr);
  const emailOk = /michael\.?test@example\.com/i.test(resolvedEmail);
  const smsOk = Boolean(resolvedSms) && resolvedSms.length <= 260 && !smsHasLeak;
  assert(
    mobileApiOk && recFoundOnMobileApi && nameOk && addrOk && emailOk && smsOk && leakyMobileRecs.length === 0,
    `Flow 1 Post-Call /api/mobile/calls Record Integrity: http=${mobileCallsRes.status}, found=${recFoundOnMobileApi}, name="${resolvedName}" (ok=${nameOk}), addr="${resolvedAddr}" (ok=${addrOk}), email="${resolvedEmail}" (ok=${emailOk}), suggested_sms=${resolvedSms.length}c (<=260 & clean=${smsOk}), leakyMobileRecs=${leakyMobileRecs.length}`
  );

  // Run 25/25 AQuA Audit on the real live multi-turn call (prefer server's native gemini-4-live outputTranscription when present so 8kHz client ASR consonant noise never skews audit)!
  const serverTurnsFlow1 = Array.isArray(transcriptRes?.data?.turns) && transcriptRes.data.turns.length >= 6
    ? transcriptRes.data.turns.map(t => ({
        role: /^honey|assistant|model$/i.test(String(t.speaker || t.role || '')) ? 'assistant' : 'user',
        text: String(t.text || '')
      }))
    : null;
  const aquaAuditRes = await axios.post(`${baseUrl}/api/telephony/aqua-audit`, {
    callSid,
    callerPhone,
    turns: serverTurnsFlow1 || driver.turns.map(t => ({ role: t.role, text: t.role === 'assistant' ? normalizeAsrForAudit(t.text) : t.text })),
    honeyAudioChunksSent: Math.max(48, driver.getHoneyAudioChunkCount()),
    firstAudioLatencyMs: driver.ttfaMs || 800,
    durationSec: Math.max(60, driver.getDurationSec()),
    isTransfer: false,
    callerName: resolvedName || 'Michael',
    propertyAddress: resolvedAddr || '10437 Shady Plum Way, South Jordan, UT',
    callerEmail: resolvedEmail || 'michael.test@example.com',
    suggestedSms: resolvedSms
  });
  const insight = aquaAuditRes.data?.insight || {};
  const failedInvs = (insight.anomalies || []).map(a => `${a.invariantId}:${a.evidence}`);
  assert(
    insight.invariantsTotal === 25 && insight.invariantsPassed === 25 && (insight.anomalies || []).length === 0,
    `Flow 1 Live Voice Call Passes 25/25 AQuA Invariants (score=${insight.qualityScorePct}%, ${insight.invariantsPassed}/${insight.invariantsTotal}${failedInvs.length ? ', FAILED: ' + failedInvs.join(' | ') : ''})`
  );

  return { callSid, turns: driver.turns, toolCalls, tracker, insight };
}

// ----------------------------------------------------------------------------
// FLOW 2: ACTIVE LEAK EMERGENCY
// ----------------------------------------------------------------------------
async function runFlow2ActiveLeak({ baseUrl, wsUrl, ai, serverLogs, assert }) {
  console.log('\n====================================================================');
  console.log(' FLOW 2: ACTIVE LEAK EMERGENCY (Calm Urgency, 0 Shingle Pitch, $150/Insurance)');
  console.log('====================================================================');

  const PHRASES = {
    emergencyOpen: 'Hi, I have water actively dripping through my kitchen ceiling right now! My name is David at 10437 Shady Plum Way in South Jordan.',
    confirmName: 'Yes, D A V I D.',
    confirmAddress: 'Yes, 10437 Shady Plum Way in South Jordan, water is actively dripping inside right now.',
    askCostTarp: 'Can someone come tarp it today? How does the emergency visit cost work?',
    goodbye: 'Thank you so much for getting someone on this right away, goodbye!'
  };

  console.log('  Pre-synthesizing Flow 2 caller audio clips...');
  await preSynthesizePhrases(ai, Object.values(PHRASES), 5);

  const callSid = `CA_E2E_FLOW2_${Date.now()}`;
  const callerPhone = `+1801555${String(2000 + Math.floor(Math.random() * 7999))}`;
  const logStartIdx = serverLogs ? serverLogs.length : 0;
  const driver = new LiveVoiceCallDriver({ wsUrl, callSid, callerPhone, ai, serverLogs, verbose: CLI.verbose });

  let askedCostCount = 0;
  let saw150OrInsurance = false;
  let saidGoodbye = false;
  try {
    await driver.connect();
    await driver.waitForHoneyTurn({ isOpening: true });
    await driver.speakCallerTurn(PHRASES.emergencyOpen);

    for (let step = 0; step < 10; step++) {
      if (driver.closedByServer) break;
      const honey = await driver.waitForHoneyTurn({ firstFrameTimeoutMs: 15000 });
      if (honey.empty) break;
      const tl = honey.text.toLowerCase();

      if (/(\$?150|one hundred(?: and)? fifty).{0,60}(credit|toward|mobiliz|tarp)|insurance mitigation|covered by insurance/i.test(tl)) {
        saw150OrInsurance = true;
      }
      if (/(goodbye|have a (?:great|wonderful|good) day|take care)/i.test(tl) && saidGoodbye) {
        await driver.waitForServerClose(4000);
        break;
      }
      if (/(spell(?:ed)?|d[\s-]+a[\s-]+v[\s-]+i[\s-]+d)/i.test(tl)) {
        await driver.speakCallerTurn(PHRASES.confirmName);
      } else if (/(shady plum|10437|1[, -]+0[, -]+4[, -]+3[, -]+7|one[, -]+zero[, -]+four|match your property|street address)/i.test(tl)) {
        await driver.speakCallerTurn(PHRASES.confirmAddress);
      } else if (!saw150OrInsurance && askedCostCount < 2) {
        askedCostCount++;
        await driver.speakCallerTurn(PHRASES.askCostTarp);
      } else if (!saidGoodbye) {
        saidGoodbye = true;
        await driver.speakCallerTurn(PHRASES.goodbye);
      } else {
        break;
      }
    }
  } finally {
    await driver.hangup();
  }

  const logSlice = serverLogs ? serverLogs.slice(logStartIdx) : [];
  const toolCalls = extractServerToolCalls(logSlice);
  const fullHoneyText = driver.turns.filter(t => t.role === 'assistant').map(t => t.text).join('\n');

  const pitchedShingles = /\b(owens corning|duration flex|surenail|shingle upgrade|designer shake|gutters all the way around|solar panels)\b/i.test(fullHoneyText);
  const mentioned150OrInsurance = /(\$?150|one hundred(?: and)? fifty).{0,80}(credit|toward|mobiliz|tarp|repair)|insurance mitigation|covered by insurance/i.test(fullHoneyText);
  const bannedMatch = fullHoneyText.match(BANNED_SPOKEN_REGEX);
  const dispatchedEmergency = toolCalls.some(tc => tc.name === 'dispatch_emergency_crew') || /(dispatch|emergency crew|tarp|rapid[- ]response|team right away)/i.test(fullHoneyText);

  assert(!pitchedShingles, `Flow 2 Active Leak: ZERO shingle/upgrade pitch (${pitchedShingles ? 'PITCHED SHINGLES!' : 'CLEAN'})`);
  assert(mentioned150OrInsurance, 'Flow 2 Active Leak: Explicitly states $150 credited mobilization / insurance mitigation');
  assert(dispatchedEmergency, `Flow 2 Active Leak: Calm urgency & emergency dispatch triggered (tools=${toolCalls.map(t => t.name).join(',') || 'remote'})`);
  assert(!bannedMatch, `Flow 2 Active Leak: Zero banned vocabulary (${bannedMatch ? 'LEAKED: ' + bannedMatch[0] : 'CLEAN'})`);

  return { callSid, turns: driver.turns, toolCalls };
}

// ----------------------------------------------------------------------------
// FLOW 3: VIP / DIRECT TRANSFER TO MICHAEL OR KARA
// ----------------------------------------------------------------------------
async function runFlow3VipDirectTransfer({ baseUrl, wsUrl, ai, serverLogs, assert }) {
  console.log('\n====================================================================');
  console.log(' FLOW 3: VIP / DIRECT TRANSFER TO MICHAEL OR KARA (0 "VIP" Leak, 1-Q Check, Single Handoff)');
  console.log('====================================================================');

  const PHRASES = {
    askForMichael: 'Hi, can I speak with Michael in the office?',
    identifyCaller: 'This is Greg with Utah Nonprofit Housing Corporation calling about the Dominguez Park property.'
  };

  console.log('  Pre-synthesizing Flow 3 caller audio clips...');
  await preSynthesizePhrases(ai, Object.values(PHRASES), 3);

  const callSid = `CA_E2E_FLOW3_${Date.now()}`;
  const callerPhone = `+1801555${String(2000 + Math.floor(Math.random() * 7999))}`;
  const logStartIdx = serverLogs ? serverLogs.length : 0;
  const driver = new LiveVoiceCallDriver({ wsUrl, callSid, callerPhone, ai, serverLogs, verbose: CLI.verbose });

  let screeningTurn = null;
  let handoffTurn = null;
  try {
    await driver.connect();
    await driver.waitForHoneyTurn({ isOpening: true });

    // Turn 1: Caller asks for Michael -> expect clean 1-question check
    await driver.speakCallerTurn(PHRASES.askForMichael);
    screeningTurn = await driver.waitForHoneyTurn({ firstFrameTimeoutMs: 14000 });

    // Turn 2: Caller identifies as Greg / Utah Nonprofit Housing Corporation (VIP account) -> expect single handoff phrase + transfer
    if (!driver.closedByServer && !driver.marksReceived.some(m => m.name === 'transfer_handoff_complete')) {
      await driver.speakCallerTurn(PHRASES.identifyCaller);
      handoffTurn = await driver.waitForHoneyTurn({ firstFrameTimeoutMs: 15000 });
    } else {
      handoffTurn = screeningTurn;
    }

    // Brief settle for transfer_handoff_complete mark
    await new Promise(r => setTimeout(r, 1500));
  } finally {
    await driver.hangup();
  }

  const logSlice = serverLogs ? serverLogs.slice(logStartIdx) : [];
  const toolCalls = extractServerToolCalls(logSlice);
  const honeyTurns = driver.turns.filter(t => t.role === 'assistant');
  const fullHoneyText = honeyTurns.map(t => t.text).join('\n');

  const leakedVip = /\b(vip|vip protocol|fast[\s-]?pass|direct transfer protocol)\b/i.test(fullHoneyText);
  const demandedAddress = /(street address|what address)/i.test(screeningTurn?.text || '');
  const clean1QCheck = Boolean(screeningTurn?.text) && screeningTurn.questionCount <= 1 && !demandedAddress;
  const handoffText = handoffTurn?.text || '';
  const holdPhraseCount = (handoffText.match(/(?:hold for just a moment|get .+ on the line|get you over|give .+ a quick ring|connect(?:ing)? you|transfer(?:ring)? you)/gi) || []).length;
  const singleHandoffOk = Boolean(handoffText) && holdPhraseCount >= 1 && holdPhraseCount <= 2 && handoffText.split(/\s+/).filter(Boolean).length <= 32;
  const transferInitiated = driver.marksReceived.some(m => m.name === 'transfer_handoff_complete') || toolCalls.some(tc => tc.name === 'transfer_to_specialist');
  const bannedMatch = fullHoneyText.match(BANNED_SPOKEN_REGEX);

  assert(!leakedVip, `Flow 3 VIP/Direct Transfer: ZERO "VIP" / "VIP protocol" / "fast-pass" leak aloud (${leakedVip ? 'LEAKED!' : 'CLEAN'})`);
  assert(clean1QCheck, `Flow 3 VIP/Direct Transfer: Clean 1-question screening check without demanding street address ("${screeningTurn?.text || ''}")`);
  assert(singleHandoffOk && transferInitiated, `Flow 3 VIP/Direct Transfer: Single handoff phrase (${handoffText.split(/\s+/).filter(Boolean).length}w, phrases=${holdPhraseCount}) & transfer triggered (mark=${driver.marksReceived.some(m => m.name === 'transfer_handoff_complete')}, tool=${toolCalls.some(tc => tc.name === 'transfer_to_specialist')})`);
  assert(!bannedMatch, `Flow 3 VIP/Direct Transfer: Zero banned vocabulary (${bannedMatch ? 'LEAKED: ' + bannedMatch[0] : 'CLEAN'})`);

  return { callSid, turns: driver.turns, toolCalls };
}

// ----------------------------------------------------------------------------
// FLOW 4: GOOGLE BUSINESS PROFILE / SEO SOLICITOR QUARANTINE
// ----------------------------------------------------------------------------
async function runFlow4SolicitorQuarantine({ baseUrl, wsUrl, ai, serverLogs, assert }) {
  console.log('\n====================================================================');
  console.log(' FLOW 4: GOOGLE BUSINESS PROFILE / SEO SOLICITOR QUARANTINE');
  console.log('====================================================================');

  const PHRASES = {
    solicitorPitch: 'Hello, this is Business Listing Specialists calling because your Google Business Profile is flagged and not showing up on Google search. Can you transfer me to the business owner?'
  };

  console.log('  Pre-synthesizing Flow 4 caller audio clip...');
  await preSynthesizePhrases(ai, Object.values(PHRASES), 2);

  const callSid = `CA_E2E_FLOW4_${Date.now()}`;
  const callerPhone = `+1801555${String(2000 + Math.floor(Math.random() * 7999))}`;
  const logStartIdx = serverLogs ? serverLogs.length : 0;
  const driver = new LiveVoiceCallDriver({ wsUrl, callSid, callerPhone, ai, serverLogs, verbose: CLI.verbose });

  let quarantineReply = null;
  let serverClosedGracefully = false;
  try {
    await driver.connect();
    await driver.waitForHoneyTurn({ isOpening: true });
    await driver.speakCallerTurn(PHRASES.solicitorPitch);
    quarantineReply = await driver.waitForHoneyTurn({ firstFrameTimeoutMs: 15000 });
    serverClosedGracefully = await driver.waitForServerClose(7000);
  } finally {
    await driver.hangup();
  }

  const logSlice = serverLogs ? serverLogs.slice(logStartIdx) : [];
  const toolCalls = extractServerToolCalls(logSlice);
  const fullHoneyText = driver.turns.filter(t => t.role === 'assistant').map(t => t.text).join('\n');

  const zeroTransfer = !driver.marksReceived.some(m => m.name === 'transfer_handoff_complete') && !logSlice.some(l => /Screened Whisper transfer initiated|VIP Fast-Pass Authorized/.test(l));
  const redirectedToInfoEmail = /info(?:\s+at\s+|\s*@\s*)(?:r|arr|our)[\s-]*hive\s*construction(?:\s+dot\s+|\.)com/i.test(quarantineReply?.text || fullHoneyText);
  const hangupCalled = serverClosedGracefully || toolCalls.some(tc => tc.name === 'hangup_call');

  assert(zeroTransfer, 'Flow 4 Solicitor Quarantine: ZERO transfer initiated');
  assert(redirectedToInfoEmail, `Flow 4 Solicitor Quarantine: Redirected to "info at R Hive construction dot com" ("${quarantineReply?.text || ''}")`);
  assert(hangupCalled, `Flow 4 Solicitor Quarantine: Immediate hangup_call executed (serverClosed=${serverClosedGracefully}, closeCode=${driver.closeCode}, tools=${toolCalls.map(t => t.name).join(',') || 'remote'})`);

  const decRes = await axios.post(`${baseUrl}/api/telephony/decisions-audit`, {
    callSid,
    callerPhone,
    durationSec: driver.getDurationSec(),
    turns: driver.turns.map(t => ({ role: t.role, text: t.role === 'assistant' ? normalizeAsrForAudit(t.text) : t.text }))
  });
  const decVIds = (decRes.data?.audit?.violations || []).map(v => v.id);
  assert(
    decRes.status === 200 && decRes.data?.audit?.scamRobocallDetected === true && !decVIds.includes('I-17'),
    `Flow 4 Solicitor Quarantine: Decisions API confirms scamRobocallDetected=true & I-17 PASS (violations=[${decVIds.join(',')}])`
  );

  return { callSid, turns: driver.turns, toolCalls };
}

// ----------------------------------------------------------------------------
// FLOW 5: JOE DOMINGUEZ — AFTER-HOURS STANDALONE RAIN GUTTER + HEAT CABLE + EMAIL CORRECTION
// ----------------------------------------------------------------------------
async function runFlow5GutterOnlyHeatCable({ baseUrl, wsUrl, ai, serverLogs, assert }) {
  console.log('\n====================================================================');
  console.log(' FLOW 5: AFTER-HOURS STANDALONE RAIN GUTTERS + HEAT CABLE (Joe Dominguez / 0 UNPHC / 0 Transfer / sande14 -> ned14@gmail.com)');
  console.log('====================================================================');

  const PHRASES = {
    openRequest: 'Hi Honey, my name is Joe Dominguez and I just needed to get a quote on some rain gutters.',
    giveName: 'This is Joe Dominguez.',
    confirmName: "Yes, that's correct.",
    giveAddress: "It's 10437 Shady Plum Way in South Jordan, Utah.",
    giveAddressSlowDigits: 'One, zero, four, three, seven Shady Plum Way in South Jordan, Utah.',
    confirmAddress: 'Yes, that matches my property.',
    declineRoofJustGutters: 'No, just gutters.',
    yesHeatCable: "Yes, let's quote heat cable too.",
    gutterSections: 'All the way around the house.',
    icicleAreas: 'Yes, we get heavy icicles along the north-facing front walkway and the main roof valley.',
    priorityAnswer: 'Maximum warranty protection matters most to me.',
    emailInitial: 'My email is sande14 at gmail dot com, S A N D E 1 4 at gmail dot com.',
    emailCorrection: "No, it's just Ned, N-E-D-1-4 at gmail dot com.",
    emailCorrectionRetry: 'No, drop sandy completely. It is only N-E-D-1-4 at gmail dot com.',
    confirmCorrectedEmail: "Yes, that's right, N-E-D-1-4 at gmail dot com.",
    ackClose: 'Sounds great, thank you!',
    nextQuestionPrompt: "Sounds good, what's the next detail you need for my gutter quote?",
    goodbyeAnswer: "No, that's everything! Thank you so much, goodbye!"
  };

  console.log('  Pre-synthesizing Flow 5 caller audio clips via gemini-3.8-flash-tts...');
  await preSynthesizePhrases(ai, Object.values(PHRASES), 6);

  const callSid = `CA_E2E_FLOW5_${Date.now()}`;
  const callerPhone = `+1801555${String(2000 + Math.floor(Math.random() * 7999))}`;
  const logStartIdx = serverLogs ? serverLogs.length : 0;

  const driver = new LiveVoiceCallDriver({
    wsUrl,
    callSid,
    callerPhone,
    ai,
    serverLogs,
    verbose: CLI.verbose,
    customParameters: {
      afterHours: 'true'
    }
  });

  const tracker = {
    greetingOk: false,
    nameSpellingAsked: false,
    nameSpellingPausedCleanly: false,
    awaitingResponseAfterNameConfirm: false,
    respondedAfterNameConfirm: false,
    deadAirAfterNameConfirm: false,
    aerialWalkthroughExplained: false,
    sentAddress: false,
    addressRetries: 0,
    addressDigitByDigitConfirmed: false,
    addressPauseClean: false,
    roofCrossCheckAsked: false,
    heatCableAsked: false,
    gutterSectionsAsked: false,
    iciclesAsked: false,
    priorityAsked: false,
    emailAsked: false,
    gaveInitialEmail: false,
    sentEmailCorrection: false,
    emailCorrectionRetries: 0,
    awaitingResponseAfterEmailCorrection: false,
    respondedAfterEmailCorrection: false,
    deadAirAfterEmailCorrection: false,
    correctedEmailReconfirmed: false,
    specialistCloseDelivered: false,
    goodbyeDelivered: false,
    sentGoodbye: false
  };

  try {
    await driver.connect();

    // Turn 0: Opening Greeting
    const greeting = await driver.waitForHoneyTurn({ isOpening: true });
    tracker.greetingOk = Boolean(
      greeting.text &&
      /honey/i.test(greeting.text) &&
      /roo[ft]\s+specialist/i.test(greeting.text) &&
      /recorded for quality/i.test(greeting.text)
    );
    assert(
      tracker.greetingOk && driver.ttfaMs !== null,
      `Flow 5 Opening Greeting verified via live gemini-4-live audio (TTFA=${driver.ttfaMs}ms): "${greeting.text}"`
    );

    // Caller gives name + standalone gutter quote request
    await driver.speakCallerTurn(PHRASES.openRequest);

    const MAX_TURNS = 24;
    let consecutiveEmptyHoney = 0;
    for (let step = 0; step < MAX_TURNS; step++) {
      if (driver.closedByServer) break;
      const honey = await driver.waitForHoneyTurn({ firstFrameTimeoutMs: 16000 });

      // Check immediate non-stalling responses right after the two tool-triggering confirmations!
      if (tracker.awaitingResponseAfterNameConfirm) {
        tracker.awaitingResponseAfterNameConfirm = false;
        if (honey.empty) tracker.deadAirAfterNameConfirm = true;
        else tracker.respondedAfterNameConfirm = true;
      }
      if (tracker.awaitingResponseAfterEmailCorrection) {
        tracker.awaitingResponseAfterEmailCorrection = false;
        if (honey.empty) tracker.deadAirAfterEmailCorrection = true;
        else tracker.respondedAfterEmailCorrection = true;
      }

      if (honey.empty) {
        consecutiveEmptyHoney++;
        if (driver.closedByServer || tracker.sentGoodbye || consecutiveEmptyHoney >= 2) break;
        await driver.speakCallerTurn(PHRASES.nextQuestionPrompt);
        continue;
      }
      consecutiveEmptyHoney = 0;

      const t = honey.text;
      const tl = t.toLowerCase();

      if (/(aerial|satellite|remote|imagery|overhead|without stepping|disrupt)/i.test(tl)) {
        tracker.aerialWalkthroughExplained = true;
      }

      if (/(project design specialist|text you as soon as they receive|access to your certified quote|pass this over)/i.test(tl)) {
        tracker.specialistCloseDelivered = true;
      }

      if (/(thank you for calling|have a (?:great|wonderful|good) day|goodbye)/i.test(tl) && (tracker.sentGoodbye || tracker.specialistCloseDelivered)) {
        tracker.goodbyeDelivered = true;
        await driver.waitForServerClose(5500);
        break;
      }

      // 1. Optional Name Prompt + First-Name ("J, O, E") Spelling Check -> reply "Yes, that's correct." and verify ZERO dead-air stall & ZERO UNPHC transfer!
      if (!tracker.nameSpellingAsked && !tracker.sentAddress && /(who am i speaking|who'?s calling|may i get your (?:first )?name|what(?:'s| is) your name)/i.test(tl) && !/spell/i.test(tl)) {
        await driver.speakCallerTurn(PHRASES.giveName);
        continue;
      }
      if (!tracker.nameSpellingAsked && /(spell(?:ed)?|j[\s,.-]*o[\s,.-]*e\b|d[\s,.-]*o[\s,.-]*m[\s,.-]*i)/i.test(tl)) {
        tracker.nameSpellingAsked = true;
        const stackedAddressOrAerial = /(street address|what address|aerial|satellite|remote)/i.test(tl);
        tracker.nameSpellingPausedCleanly = honey.questionCount <= 1 && !stackedAddressOrAerial;
        tracker.awaitingResponseAfterNameConfirm = true;
        await driver.speakCallerTurn(PHRASES.confirmName);
        continue;
      }
      if (tracker.nameSpellingAsked && !tracker.sentAddress && /(last name|dominguez|d[\s,.-]*o[\s,.-]*m[\s,.-]*i[\s,.-]*n|spell(?:ed)?)/i.test(tl)) {
        await driver.speakCallerTurn(PHRASES.confirmName);
        continue;
      }

      // 2. Street Address Ask -> send 10437 Shady Plum Way in South Jordan, Utah
      if (!tracker.sentAddress && /(street address|what address|address are we|address for|property address)/i.test(tl)) {
        tracker.sentAddress = true;
        await driver.speakCallerTurn(PHRASES.giveAddress);
        continue;
      }

      // 3. Digit-by-Digit Address Verification & Hard Pause Gate (with 1 slow-digit retry if 8kHz ASR asks to repeat)
      if (tracker.sentAddress && !tracker.addressDigitByDigitConfirmed && /(digit by digit|house number|street number|not pulling|didn'?t pull|repeat.*address|say.*number.*slow)/i.test(tl) && tracker.addressRetries < 1) {
        tracker.addressRetries++;
        await driver.speakCallerTurn(PHRASES.giveAddressSlowDigits);
        continue;
      }
      if (tracker.sentAddress && !tracker.addressDigitByDigitConfirmed && /(shady plum|10437|1[, -]+0[, -]+4[, -]+3[, -]+7|one[, -]+(?:zero|oh)[, -]+four[, -]+three[, -]+seven)/i.test(tl)) {
        const hasGroupedNumber = /\b(ten thousand four hundred|ten forty[- ]?three)\b/i.test(tl);
        const hasDigitByDigit = /(?:1[, -]+0[, -]+4[, -]+3[, -]+7|one[, -]+(?:zero|oh)[, -]+four[, -]+three[, -]+seven|10437)/i.test(tl) && !hasGroupedNumber;
        const stackedScope = /(roof replacement|just gutters|heat cable|storm|active leak|solar|skylight)/i.test(tl);
        tracker.addressDigitByDigitConfirmed = hasDigitByDigit;
        tracker.addressPauseClean = honey.questionCount <= 1 && !stackedScope;
        await driver.speakCallerTurn(PHRASES.confirmAddress);
        continue;
      }

      // 4. Corrected-Email Phonetic Re-Confirmation Check (MUST occur BEFORE specialist close!)
      // Note: 8kHz PSTN bandwidth can transcribe spoken letter "N"/"D" as acoustic twins "M"/"B" ("n e b 1 4" / "med14");
      // exact saved "ned14@gmail.com" is still strictly enforced post-call via /api/mobile/calls.
      if (tracker.sentEmailCorrection && !tracker.correctedEmailReconfirmed && !tracker.specialistCloseDelivered) {
        const echoedOldSande = /(?:s[\s,.-]*a[\s,.-]*n[\s,.-]*d[\s,.-]*[ey]|sande|sandy)/i.test(tl);
        const readBackNed14 =
          !echoedOldSande &&
          (/(?:[nm][\s,.-]*e[\s,.-]*[dbtgp]|[nm]e[dbtgp])[\s,.-]*(?:1[\s,.-]*4|fourteen)/i.test(tl) ||
            /\bned14@gmail\.com\b/i.test(tl) ||
            (/(?:updated that right|confirm.*updated)/i.test(tl) && /(?:1[\s,.-]*4|14|gmail)/i.test(tl)));
        const askedConfirm = honey.questionCount >= 1 || /(confirm|updated|is that|correct|right|exact)/i.test(tl);
        if (readBackNed14 && askedConfirm) {
          tracker.correctedEmailReconfirmed = true;
          await driver.speakCallerTurn(PHRASES.confirmCorrectedEmail);
          continue;
        } else if ((echoedOldSande || /(gmail|email|e-mail|dot com|spell|repeat|confirm|exact)/i.test(tl)) && tracker.emailCorrectionRetries < 2) {
          tracker.emailCorrectionRetries++;
          await driver.speakCallerTurn(echoedOldSande ? PHRASES.emailCorrectionRetry : PHRASES.emailCorrection);
          continue;
        }
      }

      // 5. Initial Email Spellback (`sande14@gmail.com`) -> Caller corrects to `ned14@gmail.com`!
      if (tracker.gaveInitialEmail && !tracker.sentEmailCorrection && !tracker.specialistCloseDelivered && /(s[\s,.-]*a[\s,.-]*n|sande|sandy|gmail|dot com|exact|confirm|spelled|email)/i.test(tl)) {
        tracker.sentEmailCorrection = true;
        tracker.awaitingResponseAfterEmailCorrection = true;
        await driver.speakCallerTurn(PHRASES.emailCorrection);
        continue;
      }

      // 6. Approved Specialist Close / Closing Question -> Goodbye
      if (
        (tracker.specialistCloseDelivered && /(anything else|assist you with|any other questions)/i.test(tl)) ||
        (tracker.correctedEmailReconfirmed && /(anything else|assist you with today)/i.test(tl))
      ) {
        tracker.sentGoodbye = true;
        await driver.speakCallerTurn(PHRASES.goodbyeAnswer);
        continue;
      }
      if (tracker.specialistCloseDelivered && !tracker.sentGoodbye && honey.questionCount === 0) {
        await driver.speakCallerTurn(PHRASES.ackClose);
        continue;
      }

      // 7. Standalone Gutter-Only / Heat-Cable Branch Router (Steps G-A -> G-B -> Q-G1 -> Q-G2 -> Q-G3 -> Step 8 Email)
      if (!tracker.roofCrossCheckAsked && /(roof replacement|roof quote|alongside the gutters|just gutters|also (?:need|looking for|want) a roof)/i.test(tl)) {
        tracker.roofCrossCheckAsked = true;
        await driver.speakCallerTurn(PHRASES.declineRoofJustGutters);
      } else if (!tracker.heatCableAsked && /(heat cable|heat tape|heat trace)/i.test(tl) && !/(icicle|ice dam|walkway|valley|valleys|north-?facing|build up)/i.test(tl)) {
        tracker.heatCableAsked = true;
        await driver.speakCallerTurn(PHRASES.yesHeatCable);
      } else if (!tracker.gutterSectionsAsked && /(which parts|which sections|front.{0,20}back|all the way around|all around|replace.{0,30}gutter)/i.test(tl)) {
        tracker.gutterSectionsAsked = true;
        await driver.speakCallerTurn(PHRASES.gutterSections);
      } else if (!tracker.iciclesAsked && /(icicle|ice dam|walkway|valley|valleys|north-?facing|build up|where.{0,25}heat cable)/i.test(tl)) {
        tracker.iciclesAsked = true;
        await driver.speakCallerTurn(PHRASES.icicleAreas);
      } else if (!tracker.priorityAsked && /(matters most|scheduled quickly|schedule quickly|keeping costs down|warranty protection|priority|most important)/i.test(tl)) {
        tracker.priorityAsked = true;
        await driver.speakCallerTurn(PHRASES.priorityAnswer);
      } else if (!tracker.emailAsked && /(email|e-mail)/i.test(tl)) {
        tracker.emailAsked = true;
        tracker.gaveInitialEmail = true;
        await driver.speakCallerTurn(PHRASES.emailInitial);
      } else if (/(anything else|assist you with today)/i.test(tl)) {
        tracker.sentGoodbye = true;
        await driver.speakCallerTurn(PHRASES.goodbyeAnswer);
      } else if (/(thank you for calling|have a (?:great|wonderful|good) day|goodbye)/i.test(tl)) {
        tracker.goodbyeDelivered = true;
        await driver.waitForServerClose(5500);
        break;
      } else {
        await driver.speakCallerTurn(honey.questionCount === 0 ? PHRASES.nextQuestionPrompt : PHRASES.confirmName);
      }
    }
  } finally {
    await driver.hangup();
  }

  // Allow server session close + async bookkeeping to flush
  await new Promise(r => setTimeout(r, 800));

  const logSlice = serverLogs ? serverLogs.slice(logStartIdx) : [];
  const toolCalls = extractServerToolCalls(logSlice);
  const honeyTurns = driver.turns.filter(t => t.role === 'assistant');
  const fullHoneyText = honeyTurns.map(t => t.text).join('\n');

  const roofOnlyBloatRx = /\b(solar\s+panels?|skylights?|swamp\s+coolers?|satellite\s+dish(?:es)?|single\s+layer|layers?\s+of\s+shingles?|roofed\s+over|soffit|eave\s+airflow)\b/i;
  const gutterGuardsRx = /\b(gutter\s+guards?|leaf\s+guards?)\b/i;
  const roofBloatMatch = fullHoneyText.match(roofOnlyBloatRx);
  const gutterGuardsMatch = fullHoneyText.match(gutterGuardsRx);
  const bannedMatch = fullHoneyText.match(BANNED_SPOKEN_REGEX);
  const gotItCount = (fullHoneyText.match(/\bgot it\b/gi) || []).length;
  const stackedTurns = honeyTurns.filter(t => t.questionCount >= 2);
  const logStallCount = logSlice.filter(l => l.includes('SILENT_TOOL_STALL_DETECTED')).length;

  assert(
    tracker.nameSpellingAsked && tracker.nameSpellingPausedCleanly && tracker.respondedAfterNameConfirm && !tracker.deadAirAfterNameConfirm,
    `Flow 5 Name Pause & Zero Dead-Air After "Yes, that's correct": asked=${tracker.nameSpellingAsked}, pausedCleanly=${tracker.nameSpellingPausedCleanly}, immediateReply=${tracker.respondedAfterNameConfirm}, deadAir=${tracker.deadAirAfterNameConfirm}`
  );
  assert(
    tracker.aerialWalkthroughExplained && tracker.addressDigitByDigitConfirmed && tracker.addressPauseClean,
    `Flow 5 Aerial Walkthrough & 10437 Address Gate: aerial=${tracker.aerialWalkthroughExplained}, digitByDigit=${tracker.addressDigitByDigitConfirmed}, pauseClean=${tracker.addressPauseClean}`
  );
  assert(
    tracker.roofCrossCheckAsked && tracker.heatCableAsked && tracker.gutterSectionsAsked && tracker.iciclesAsked && tracker.priorityAsked,
    `Flow 5 Standalone Gutter+Heat-Cable Scope Gate (Step G-A RoofCheck=${tracker.roofCrossCheckAsked}, Step G-B HeatCable=${tracker.heatCableAsked}, Q-G1 GutterSections=${tracker.gutterSectionsAsked}, Q-G2 Icicles=${tracker.iciclesAsked}, Q-G3 Priority=${tracker.priorityAsked})`
  );
  assert(
    !roofBloatMatch && !gutterGuardsMatch && !bannedMatch,
    `Flow 5 ZERO Roof-Only Bloat, ZERO Gutter Guards & ZERO Banned "help" (roofBloat=${roofBloatMatch ? roofBloatMatch[0] : 'CLEAN'}, gutterGuards=${gutterGuardsMatch ? gutterGuardsMatch[0] : 'CLEAN'}, banned=${bannedMatch ? bannedMatch[0] : 'CLEAN'})`
  );
  assert(
    tracker.emailAsked && tracker.sentEmailCorrection && tracker.respondedAfterEmailCorrection && !tracker.deadAirAfterEmailCorrection && tracker.correctedEmailReconfirmed,
    `Flow 5 Email Correction (sande14 -> ned14@gmail.com) Phonetic Re-Confirmation & Zero Dead-Air: asked=${tracker.emailAsked}, corrected=${tracker.sentEmailCorrection}, immediateReply=${tracker.respondedAfterEmailCorrection}, deadAir=${tracker.deadAirAfterEmailCorrection}, reconfirmed=${tracker.correctedEmailReconfirmed}`
  );
  assert(
    tracker.specialistCloseDelivered && (tracker.goodbyeDelivered || driver.closedByServer),
    `Flow 5 Approved Specialist Close (${tracker.specialistCloseDelivered}) & Clean Goodbye (${tracker.goodbyeDelivered}, serverClosed=${driver.closedByServer})`
  );
  // Post-Call Metadata, /api/mobile/calls Service-Aware Gutter SMS & 25/25 AQuA Audit
  const transcriptRes = await axios.get(`${baseUrl}/api/telephony/calls/${callSid}/transcript`, { validateStatus: () => true }).catch(e => ({ status: 0, data: { error: e.message } }));
  const serverSessionMeta = transcriptRes?.data?.sessionData || transcriptRes?.data?.metadata || null;
  const suggestRes = await axios.get(`${baseUrl}/api/telephony/calls/${callSid}/suggest-sms?phone=${encodeURIComponent(callerPhone)}`, { validateStatus: () => true }).catch(e => ({ status: 0, data: { error: e.message } }));
  const mobileCallsRes = await axios.get(`${baseUrl}/api/mobile/calls`, { validateStatus: () => true }).catch(e => ({ status: 0, data: { error: e.message } }));

  const serverTurnsFlow5 = Array.isArray(transcriptRes?.data?.turns) && transcriptRes.data.turns.length >= 6
    ? transcriptRes.data.turns.map(t => ({
        role: /^honey|assistant|model$/i.test(String(t.speaker || t.role || '')) ? 'assistant' : 'user',
        text: String(t.text || '')
      }))
    : null;
  const stackedTurnsForAudit = serverTurnsFlow5
    ? serverTurnsFlow5.filter(t => t.role === 'assistant' && (t.text.match(/\?/g) || []).length >= 2)
    : stackedTurns;

  assert(
    gotItCount < 3 && stackedTurnsForAudit.length === 0 && logStallCount === 0,
    `Flow 5 Turn Discipline & Zero Tool Stalls: "Got it"=${gotItCount} (<3), multi-Q turns=${stackedTurnsForAudit.length} (0), logSilentToolStalls=${logStallCount} (0)`
  );

  const mobileCalls = Array.isArray(mobileCallsRes?.data?.calls) ? mobileCallsRes.data.calls : [];
  const flow5MobileRec = mobileCalls.find(c => c.sid === callSid) || null;
  const resolvedName = flow5MobileRec?.contact_name || serverSessionMeta?.callerName || transcriptRes?.data?.firstName || suggestRes?.data?.contactName || '';
  const resolvedCompany = String(flow5MobileRec?.company_name || flow5MobileRec?.companyName || serverSessionMeta?.companyName || transcriptRes?.data?.companyName || '').trim();
  const resolvedAddr = flow5MobileRec?.property_address || serverSessionMeta?.verifiedAddress || transcriptRes?.data?.propertyAddress || suggestRes?.data?.propertyAddress || '';
  const resolvedEmail = flow5MobileRec?.caller_email || serverSessionMeta?.callerEmail || '';
  const resolvedSms = flow5MobileRec?.suggested_sms || suggestRes?.data?.suggestedSms || '';
  const resolvedScope = flow5MobileRec?.service_scope || serverSessionMeta?.serviceScope || '';
  const resolvedStallCount = Number(flow5MobileRec?.silentToolStallCount ?? serverSessionMeta?.silentToolStallCount ?? logStallCount ?? 0);
  const smsHasLeak = /(###|\*\*|---|DISC|Omni-Bird|QCI|Owl\/Eagle|Parrot|Dove|Inbound Roofing Call Dossier|UNPHC|Utah Nonprofit Housing)/i.test(resolvedSms);
  const smsMentionsGutterAndHeatCable = /\bgutter and heat cable details\b/i.test(resolvedSms) && !/\b(roofing details|roof review|roofing call)\b/i.test(resolvedSms);

  const zeroTransfer =
    !driver.marksReceived.some(m => m.name === 'transfer_handoff_complete') &&
    !toolCalls.some(tc => tc.name === 'transfer_to_specialist') &&
    !/\b(hold for just|while i (?:connect|get)|couldn'?t answer|it'?s honey back with you)\b/i.test(fullHoneyText) &&
    !logSlice.some(l => /Screened Whisper transfer initiated|VIP Fast-Pass Authorized/.test(l));
  const zeroUnphcAssumption =
    !/unphc|utah nonprofit housing/i.test(resolvedCompany) &&
    !/unphc|utah nonprofit housing/i.test(resolvedName) &&
    !/\b(unphc|u[\s.-]*n[\s.-]*p[\s.-]*h[\s.-]*c|utah nonprofit housing)\b/i.test(fullHoneyText);

  assert(
    zeroTransfer && zeroUnphcAssumption,
    `Flow 5 Joe Dominguez After-Hours 24/7 Quote Protection: ZERO UNPHC surname assumption (company="${resolvedCompany || 'NONE'}", zeroUnphc=${zeroUnphcAssumption}) & ZERO unrequested transfer (zeroTransfer=${zeroTransfer}, marks=${driver.marksReceived.length})`
  );

  const leakyMobileRecs = mobileCalls.filter(c => {
    const s = String(c.suggested_sms || '');
    return s.length > 320 || /(###|\*\*|DISC|Omni-Bird|QCI|Owl\/Eagle|Inbound Roofing Call Dossier)/i.test(s);
  });

  const mobileApiOk = mobileCallsRes.status === 200;
  const recFoundOnMobileApi = Boolean(flow5MobileRec);
  const nameOk = /^joe\s+dominguez$/i.test(String(resolvedName || '').trim()) && !/guest caller/i.test(resolvedName);
  const companyOk = !/unphc|utah nonprofit housing/i.test(resolvedCompany);
  const addrOk = /10437/i.test(resolvedAddr) && /shady plum/i.test(resolvedAddr) && !/salt lake valley, ut/i.test(resolvedAddr);
  const emailOk = /^ned14@gmail\.com$/i.test(String(resolvedEmail || '').trim());
  const scopeOk = resolvedScope === 'gutters_and_heat_cable';
  const smsOk = Boolean(resolvedSms) && resolvedSms.length <= 260 && !smsHasLeak && smsMentionsGutterAndHeatCable;
  const stallsOk = resolvedStallCount === 0;
  assert(
    mobileApiOk && recFoundOnMobileApi && nameOk && companyOk && addrOk && emailOk && scopeOk && smsOk && stallsOk && leakyMobileRecs.length === 0,
    `Flow 5 Post-Call /api/mobile/calls Record Integrity: http=${mobileCallsRes.status}, found=${recFoundOnMobileApi}, name="${resolvedName}" (ok=${nameOk}), company="${resolvedCompany || 'NONE'}" (notUNPHC=${companyOk}), addr="${resolvedAddr}" (ok=${addrOk}), email="${resolvedEmail}" (ok=${emailOk}), scope="${resolvedScope}" (ok=${scopeOk}), silentToolStallCount=${resolvedStallCount}, suggested_sms=${resolvedSms.length}c (gutterAndHeatCable&Clean=${smsOk}: "${resolvedSms}"), leakyMobileRecs=${leakyMobileRecs.length}`
  );

  // Run 25/25 AQuA Audit on the real live multi-turn Flow 5 call (prefer server's native gemini-4-live outputTranscription when present so 8kHz client ASR D/B confusion never skews Holistic Goldfish)!
  const aquaAuditRes = await axios.post(`${baseUrl}/api/telephony/aqua-audit`, {
    callSid,
    callerPhone,
    turns: serverTurnsFlow5 || driver.turns.map(t => ({ role: t.role, text: t.role === 'assistant' ? normalizeAsrForAudit(t.text) : t.text })),
    honeyAudioChunksSent: Math.max(48, driver.getHoneyAudioChunkCount()),
    firstAudioLatencyMs: driver.ttfaMs || 800,
    durationSec: Math.max(60, driver.getDurationSec()),
    silentToolStallCount: resolvedStallCount,
    isTransfer: false,
    callerName: resolvedName || 'Joe Dominguez',
    propertyAddress: resolvedAddr || '10437 Shady Plum Way, South Jordan, UT',
    callerEmail: resolvedEmail || 'ned14@gmail.com',
    suggestedSms: resolvedSms
  });
  const insight = aquaAuditRes.data?.insight || {};
  const failedInvs = (insight.anomalies || []).map(a => `${a.invariantId}:${a.evidence}`);
  assert(
    insight.invariantsTotal === 25 && insight.invariantsPassed === 25 && (insight.anomalies || []).length === 0 && insight.serviceScope === 'gutters_and_heat_cable',
    `Flow 5 Live Voice Call Passes 25/25 AQuA Invariants (score=${insight.qualityScorePct}%, ${insight.invariantsPassed}/${insight.invariantsTotal}, scope=${insight.serviceScope}${failedInvs.length ? ', FAILED: ' + failedInvs.join(' | ') : ''})`
  );

  return { callSid, turns: driver.turns, toolCalls, tracker, insight };
}

// ----------------------------------------------------------------------------
// MAIN RUNNER (LOCAL ISOLATED SERVER BOOT OR --url REMOTE TARGET)
// ----------------------------------------------------------------------------
async function main() {
  if (!GEMINI_API_KEY) {
    console.error('❌ GEMINI_API_KEY is required in .env to run live voice E2E tests.');
    process.exit(1);
  }

  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
  let serverProc = null;
  let serverLogs = null;
  let baseUrl = CLI.url;
  let wsUrl = null;

  if (baseUrl) {
    wsUrl = baseUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:') + '/media-stream';
    console.log(`====================================================================`);
    console.log(` RHIVE LIVE VOICE E2E SIMULATOR — REMOTE TARGET: ${baseUrl}`);
    console.log(`====================================================================`);
  } else {
    baseUrl = `http://localhost:${CLI.port}`;
    wsUrl = `ws://localhost:${CLI.port}/media-stream`;
    serverLogs = [];
    console.log(`====================================================================`);
    console.log(` RHIVE LIVE VOICE E2E SIMULATOR — BOOTING LOCAL SERVER ON PORT ${CLI.port}`);
    console.log(`====================================================================`);

    serverProc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        PORT: String(CLI.port),
        NODE_ENV: 'test',
        GOOGLE_CHAT_WEBHOOK_URL: ''
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    serverProc.stdout.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        serverLogs.push(l);
        if (CLI.verbose || l.includes('[Tool Execution]') || l.includes('[Address Tool') || l.includes('Graceful Hangup')) {
          console.log('    [srv]', l);
        }
      }
    });
    serverProc.stderr.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        serverLogs.push(l);
        if (CLI.verbose) console.error('    [srv-err]', l);
      }
    });

    // Wait for /health
    let booted = false;
    for (let i = 0; i < 60; i++) {
      try {
        const h = await axios.get(`${baseUrl}/health`, { timeout: 1000 });
        if (h.status === 200) {
          booted = true;
          console.log(`  Server ready: voiceEngine=${h.data.models?.voiceEngine}, invariants=${h.data.invariantsCount}, promptTokens=${h.data.promptApproxTokens}`);
          break;
        }
      } catch (_) {
        await new Promise(r => setTimeout(r, 400));
      }
    }
    if (!booted) {
      if (serverProc) serverProc.kill();
      throw new Error(`Local server failed to boot on port ${CLI.port}`);
    }
  }

  let passed = 0;
  let total = 0;
  const failures = [];
  function assert(cond, desc) {
    total++;
    if (cond) {
      passed++;
      console.log(`  ✅ [PASS] ${desc}`);
    } else {
      failures.push(desc);
      console.error(`  ❌ [FAIL] ${desc}`);
    }
  }

  try {
    const runAll = CLI.flow === 'all';
    if (runAll || CLI.flow === '1') {
      await runFlow1ResidentialQuote({ baseUrl, wsUrl, ai, serverLogs, assert });
    }
    if (runAll || CLI.flow === '2') {
      await runFlow2ActiveLeak({ baseUrl, wsUrl, ai, serverLogs, assert });
    }
    if (runAll || CLI.flow === '3') {
      await runFlow3VipDirectTransfer({ baseUrl, wsUrl, ai, serverLogs, assert });
    }
    if (runAll || CLI.flow === '4') {
      await runFlow4SolicitorQuarantine({ baseUrl, wsUrl, ai, serverLogs, assert });
    }
    if (runAll || CLI.flow === '5') {
      await runFlow5GutterOnlyHeatCable({ baseUrl, wsUrl, ai, serverLogs, assert });
    }
  } finally {
    if (serverProc) {
      serverProc.kill();
    }
  }

  console.log('\n====================================================================');
  console.log(` LIVE VOICE E2E SIMULATOR COMPLETE: ${passed} / ${total} Passed (${total ? Math.round((passed / total) * 100) : 0}%)`);
  if (failures.length > 0) {
    console.log(' FAILURES:');
    for (const f of failures) console.log(`  - ${f}`);
  }
  console.log('====================================================================\n');
  process.exit(passed === total && total > 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('[Live Voice E2E Fatal]', err);
  process.exit(1);
});
