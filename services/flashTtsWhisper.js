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

/**
 * Generates or retrieves a cached WAV clip for Honey's Laomedeia voice via `gemini-3.8-flash-tts`.
 * Safely falls back on timeout/API errors so telephony whispers never stall.
 */
async function synthesizeHoneyWhisperClip(aiClient, spokenText, { timeoutMs = 4500, persistent = false } = {}) {
  const cleanText = applyG2pBrandLock(String(spokenText || '').trim());
  if (!aiClient || !cleanText) {
    return { ok: false, error: 'missing_ai_or_text' };
  }

  const clipId = getWhisperClipId(cleanText);
  const existing = getWhisperClip(clipId);
  if (existing) {
    return { ok: true, clipId, byteLength: existing.buffer.length, cached: true, latencyMs: 0, model: FLASH_TTS_MODEL };
  }

  const startedAt = Date.now();
  try {
    const ttsPromise = aiClient.models.generateContent({
      model: FLASH_TTS_MODEL,
      contents: `Read aloud with light, warm, feminine, genuinely bubbly smiling energy and a subtly quick, natural pace: ${cleanText}`,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: WHISPER_VOICE_NAME }
          }
        }
      }
    });
    ttsPromise.catch(() => {});

    const resp = await Promise.race([
      ttsPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('flash_tts_timeout')), timeoutMs))
    ]);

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

    const wavBuffer = isAlreadyWav ? rawBytes : pcm16ToWavBuffer(rawBytes, rate, 1, 16);

    whisperClipCache.set(clipId, {
      buffer: wavBuffer,
      mimeType: 'audio/wav',
      createdAt: Date.now(),
      persistent: Boolean(persistent),
      textPreview: cleanText.slice(0, 80)
    });
    pruneWhisperCache();

    return {
      ok: true,
      clipId,
      byteLength: wavBuffer.length,
      cached: false,
      latencyMs: Date.now() - startedAt,
      model: FLASH_TTS_MODEL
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
  getWhisperClip,
  getWhisperClipId,
  synthesizeHoneyWhisperClip
};
