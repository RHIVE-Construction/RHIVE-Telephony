/**
 * ============================================================================
 * RHIVE TELEPHONY V2.0 (Rev 76) - GEMINI 3.8 FLASH TTS WHISPER ENGINE
 * ============================================================================
 * Synthesizes outbound specialist screening whispers (`/screen-whisper`,
 * `/screen-decision`) in Honey's authentic `Laomedeia` voice via `gemini-3.8-flash-tts`,
 * eliminating legacy Google Neural2-F voice mismatch on internal whispers.
 * Includes bounded in-memory WAV cache and fast timeout fallback.
 * ============================================================================
 */
const crypto = require('crypto');
const { applyG2pBrandLock } = require('./roofingLexicon');

const FLASH_TTS_MODEL = process.env.FLASH_TTS_MODEL || 'gemini-3.8-flash-tts';
const WHISPER_VOICE_NAME = process.env.HONEY_VOICE_NAME || 'Laomedeia';
const MAX_CACHE_ENTRIES = 80;
const CACHE_TTL_MS = 15 * 60 * 1000;

const whisperClipCache = new Map(); // clipId -> { buffer, mimeType, createdAt, textPreview }
const inFlightSyntheses = new Map(); // clipId -> Promise<result>
let whisperStore = { initFirestore: null, safeUpsert: null };

function configureWhisperStore({ initFirestore = null, safeUpsert = null } = {}) {
  whisperStore = { initFirestore, safeUpsert };
}

function downsampleWav24kTo8k(wavBuffer) {
  try {
    if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length < 48) return wavBuffer;
    if (wavBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') return wavBuffer;
    const channels = wavBuffer.readUInt16LE(22);
    const sampleRate = wavBuffer.readUInt32LE(24);
    const bitsPerSample = wavBuffer.readUInt16LE(34);
    if (channels !== 1 || sampleRate !== 24000 || bitsPerSample !== 16) return wavBuffer;
    const dataIdx = wavBuffer.indexOf(Buffer.from('data'), 12);
    if (dataIdx === -1 || dataIdx + 8 >= wavBuffer.length) return wavBuffer;
    const dataSize = wavBuffer.readUInt32LE(dataIdx + 4);
    const pcmStart = dataIdx + 8;
    const pcmEnd = Math.min(wavBuffer.length, pcmStart + dataSize);
    const totalSamples24k = Math.floor((pcmEnd - pcmStart) / 2);
    const totalSamples8k = Math.floor(totalSamples24k / 3);
    if (totalSamples8k < 400) return wavBuffer;
    const outPcm = Buffer.alloc(totalSamples8k * 2);
    for (let i = 0; i < totalSamples8k; i++) {
      const base = pcmStart + (i * 6);
      const s0 = wavBuffer.readInt16LE(base);
      const s1 = wavBuffer.readInt16LE(base + 2);
      const s2 = wavBuffer.readInt16LE(base + 4);
      const avg = Math.round((s0 + s1 + s2) / 3);
      outPcm.writeInt16LE(Math.max(-32768, Math.min(32767, avg)), i * 2);
    }
    return pcm16ToWavBuffer(outPcm, 8000, 1, 16);
  } catch (_) {
    return wavBuffer;
  }
}

function pcm16ToWavBuffer(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function pruneWhisperCache() {
  const now = Date.now();
  for (const [k, v] of whisperClipCache.entries()) {
    if (!v.persistent && now - v.createdAt > CACHE_TTL_MS) whisperClipCache.delete(k);
  }
  while (whisperClipCache.size > MAX_CACHE_ENTRIES) {
    let evictKey = null;
    for (const [k, v] of whisperClipCache.entries()) {
      if (!v.persistent) { evictKey = k; break; }
    }
    if (!evictKey) evictKey = whisperClipCache.keys().next().value;
    if (!evictKey) break;
    whisperClipCache.delete(evictKey);
  }
}

function getWhisperClipId(spokenText) {
  const cleanText = applyG2pBrandLock(String(spokenText || '').trim());
  if (!cleanText) return null;
  return crypto.createHash('sha1').update(`${WHISPER_VOICE_NAME}:${cleanText}`).digest('hex').slice(0, 20);
}

function getWhisperClip(clipId) {
  if (!clipId) return null;
  const entry = whisperClipCache.get(String(clipId).trim());
  if (!entry) return null;
  if (!entry.persistent && Date.now() - entry.createdAt > CACHE_TTL_MS) {
    whisperClipCache.delete(String(clipId));
    return null;
  }
  return entry;
}

async function getWhisperClipAsync(clipId) {
  const local = getWhisperClip(clipId);
  if (local) return local;
  if (!clipId || typeof whisperStore.initFirestore !== 'function') return null;
  try {
    const db = whisperStore.initFirestore();
    if (!db) return null;
    const doc = await db.collection('telephony_whisper_clips').doc(String(clipId).trim()).get();
    if (!doc.exists) return null;
    const data = doc.data() || {};
    if (data.isDeleted || !data.audioBase64) return null;
    const buffer = Buffer.from(data.audioBase64, 'base64');
    const entry = {
      buffer,
      mimeType: data.mimeType || 'audio/wav',
      createdAt: Date.now(),
      persistent: Boolean(data.persistent),
      textPreview: data.textPreview || ''
    };
    whisperClipCache.set(String(clipId).trim(), entry);
    pruneWhisperCache();
    return entry;
  } catch (_) {
    return null;
  }
}

function buildSanitizedTtsInput(cleanText) {
  // Strictly send ONLY the exact spoken words to gemini-3.8-flash-tts (never prompt/stage instructions, which Flash TTS reads aloud!)
  return applyG2pBrandLock(String(cleanText || '').trim());
}

/**
 * Generates or retrieves a cached WAV clip for Honey's Laomedeia voice via `gemini-3.8-flash-tts`.
 * Deduplicates concurrent in-flight requests and persists clips to Firestore so scaled containers
 * serve the exact Laomedeia voice cleanly.
 */
async function synthesizeHoneyWhisperClip(aiClient, spokenText, { timeoutMs = 4500, persistent = false } = {}) {
  const cleanText = buildSanitizedTtsInput(spokenText);
  if (!aiClient || !cleanText) {
    return { ok: false, error: 'missing_ai_or_text' };
  }

  const clipId = getWhisperClipId(cleanText);
  const existing = await getWhisperClipAsync(clipId);
  if (existing) {
    return { ok: true, clipId, byteLength: existing.buffer.length, cached: true, latencyMs: 0, model: FLASH_TTS_MODEL };
  }

  const startedAt = Date.now();
  let synthPromise = inFlightSyntheses.get(clipId);
  if (!synthPromise) {
    synthPromise = (async () => {
      const resp = await aiClient.models.generateContent({
        model: FLASH_TTS_MODEL,
        contents: cleanText,
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: WHISPER_VOICE_NAME }
            }
          }
        }
      });

      const part = (resp?.candidates?.[0]?.content?.parts || []).find(p => p.inlineData?.data);
      if (!part) {
        return { ok: false, error: 'no_audio_part_returned' };
      }

      const rawBytes = Buffer.from(part.inlineData.data, 'base64');
      const mime = String(part.inlineData.mimeType || 'audio/pcm').toLowerCase();
      const isAlreadyWav = mime.includes('wav') || (rawBytes.length > 12 && rawBytes.subarray(0, 4).toString('ascii') === 'RIFF');
      let rate = 24000;
      const rateMatch = mime.match(/rate=(\d+)/);
      if (rateMatch) rate = parseInt(rateMatch[1], 10) || 24000;

      const rawWav = isAlreadyWav ? rawBytes : pcm16ToWavBuffer(rawBytes, rate, 1, 16);
      const wavBuffer = downsampleWav24kTo8k(rawWav);

      whisperClipCache.set(clipId, {
        buffer: wavBuffer,
        mimeType: 'audio/wav',
        createdAt: Date.now(),
        persistent: Boolean(persistent),
        textPreview: cleanText.slice(0, 80)
      });
      pruneWhisperCache();

      if (typeof whisperStore.safeUpsert === 'function' && wavBuffer.length <= 650000) {
        whisperStore.safeUpsert('telephony_whisper_clips', clipId, {
          mimeType: 'audio/wav',
          byteLength: wavBuffer.length,
          persistent: Boolean(persistent),
          textPreview: cleanText.slice(0, 80),
          audioBase64: wavBuffer.toString('base64'),
          isDeleted: false
        }).catch(() => {});
      }

      return {
        ok: true,
        clipId,
        byteLength: wavBuffer.length,
        cached: false,
        model: FLASH_TTS_MODEL
      };
    })().finally(() => {
      inFlightSyntheses.delete(clipId);
    });
    synthPromise.catch(() => {});
    inFlightSyntheses.set(clipId, synthPromise);
  }

  try {
    const res = await Promise.race([
      synthPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('flash_tts_timeout')), timeoutMs))
    ]);
    if (!res || !res.ok) {
      return {
        ok: false,
        error: res?.error || 'no_audio_part_returned',
        latencyMs: Date.now() - startedAt,
        model: FLASH_TTS_MODEL
      };
    }
    return {
      ...res,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'flash_tts_failed',
      latencyMs: Date.now() - startedAt,
      model: FLASH_TTS_MODEL
    };
  }
}

module.exports = {
  FLASH_TTS_MODEL,
  WHISPER_VOICE_NAME,
  configureWhisperStore,
  downsampleWav24kTo8k,
  getWhisperClip,
  getWhisperClipAsync,
  getWhisperClipId,
  synthesizeHoneyWhisperClip
};
