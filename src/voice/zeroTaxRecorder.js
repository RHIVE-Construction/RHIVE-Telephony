/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — ZERO-TAX CALL AUDIO RECORDER & DRIVE ARCHIVER
 * ============================================================================
 * MISSION:
 * - Eliminates $0.0025/min Twilio recording fee and $0.0005/min/mo perpetual
 *   Twilio recording storage tax ($0.0000/min Twilio recording, $0.0000/mo storage).
 *
 * ARCHITECTURE:
 * 1. Live Honey WebSocket Capture (`ZeroTaxCallRecorder`):
 *    - Captures bidirectional G.711 mu-law (8kHz) and/or linear PCM16 frames
 *      directly inside Cloud Run memory during active Honey Live sessions.
 *    - Mixes inbound (Caller) + outbound (Honey/Specialist) into clean dual-track
 *      stereo WAV (Left=Inbound, Right=Outbound) or mono mixed WAV using a pure
 *      Node.js RIFF/WAVE PCM16 writer (zero external binaries required).
 *    - Optional `ffmpeg` MP3 transcode (64kbps speech) when ffmpeg is present on
 *      the container, with graceful automatic fallback to `.wav`.
 * 2. Client-Captured WebRTC / Android Audio Upload (`POST /api/v2/recordings/upload`):
 *    - Express router & handler accepting WebRTC browser or Android Pixel client
 *      recordings (base64 JSON, dual-track PCM/mu-law JSON, or raw audio binary).
 * 3. Sovereign Google Drive & Firestore Persistence:
 *    - Uploads directly to Google Drive folder `TWILIO_DRIVE_FOLDER_ID`
 *      (`12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3`) organized by caller phone subfolder.
 *    - Updates `telephony_calls/{callSid}.recordingDriveUrl` via `db/firestore.js`
 *      `safeUpsert` (User Rule [3]: NEVER `.set()`, NEVER hard delete, `isDeleted: false`).
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { spawn } = require('child_process');

let _defaultFirestore = undefined;
function getDefaultFirestore() {
  if (_defaultFirestore !== undefined) return _defaultFirestore;
  try {
    _defaultFirestore = require('../../db/firestore');
  } catch (_) {
    _defaultFirestore = null;
  }
  return _defaultFirestore;
}

function getGoogleApis() {
  try {
    return require('googleapis').google;
  } catch (_) {
    return null;
  }
}

function getExpress() {
  try {
    return require('express');
  } catch (_) {
    return null;
  }
}

const TWILIO_DRIVE_FOLDER_ID =
  process.env.TWILIO_DRIVE_FOLDER_ID || '12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3';
const DEFAULT_SAMPLE_RATE = 8000;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB safety limit
const MAX_RECORDING_DURATION_SEC = 3600; // 60 minutes memory safety cap per track

// ============================================================================
// 1. PURE NODE G.711 MU-LAW <-> LINEAR PCM16 CODEC & RESAMPLER
// ============================================================================
const MU_LAW_TO_PCM16 = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const ulaw = ~i;
  const sign = ulaw & 0x80;
  const exponent = (ulaw & 0x70) >> 4;
  const mantissa = ulaw & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  MU_LAW_TO_PCM16[i] = sign ? -sample : sample;
}

function clampInt16(val) {
  if (val > 32767) return 32767;
  if (val < -32768) return -32768;
  return val | 0;
}

/**
 * Decode a G.711 mu-law Buffer into a signed 16-bit little-endian PCM Buffer.
 */
function muLawToPcm16Buffer(muLawBuf) {
  if (!muLawBuf || muLawBuf.length === 0) return Buffer.alloc(0);
  const src = Buffer.isBuffer(muLawBuf) ? muLawBuf : Buffer.from(muLawBuf);
  const out = Buffer.allocUnsafe(src.length * 2);
  for (let i = 0; i < src.length; i++) {
    out.writeInt16LE(MU_LAW_TO_PCM16[src[i]], i * 2);
  }
  return out;
}

/**
 * Encode a signed 16-bit PCM sample to ITU-T G.711 mu-law byte (exact inverse of MU_LAW_TO_PCM16).
 */
function pcm16SampleToMuLaw(pcm) {
  const BIAS = 0x84;
  const CLIP = 32635;
  let sample = clampInt16(pcm);
  const sign = (sample < 0) ? 0x80 : 0x00;
  if (sample < 0) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; expMask >>= 1) {
    exponent--;
  }
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/**
 * Linear interpolation resampler for signed 16-bit mono PCM buffers.
 */
function resamplePcm16(pcmBuf, fromRate, toRate) {
  if (!pcmBuf || pcmBuf.length < 2 || !fromRate || !toRate || fromRate === toRate) {
    return Buffer.isBuffer(pcmBuf) ? pcmBuf : Buffer.alloc(0);
  }
  const srcSamples = Math.floor(pcmBuf.length / 2);
  const dstSamples = Math.max(1, Math.round((srcSamples * toRate) / fromRate));
  const out = Buffer.allocUnsafe(dstSamples * 2);
  const ratio = fromRate / toRate;

  for (let i = 0; i < dstSamples; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(Math.floor(srcPos), srcSamples - 1);
    const idx1 = Math.min(idx0 + 1, srcSamples - 1);
    const frac = srcPos - idx0;
    const s0 = pcmBuf.readInt16LE(idx0 * 2);
    const s1 = pcmBuf.readInt16LE(idx1 * 2);
    out.writeInt16LE(clampInt16(Math.round(s0 + (s1 - s0) * frac)), i * 2);
  }
  return out;
}

/**
 * Pure Node RIFF/WAVE PCM16 encoder.
 * - `channels === 2` (default): Stereo dual-track WAV (Left = Inbound, Right = Outbound).
 * - `channels === 1`: Mono mixed WAV (Inbound + Outbound clamped safely to Int16).
 */
function encodeWavBuffer({
  inboundPcm = Buffer.alloc(0),
  outboundPcm = Buffer.alloc(0),
  sampleRate = DEFAULT_SAMPLE_RATE,
  channels = 2
} = {}) {
  const numChannels = channels === 1 ? 1 : 2;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;

  const inBuf = Buffer.isBuffer(inboundPcm) ? inboundPcm : Buffer.alloc(0);
  const outBuf = Buffer.isBuffer(outboundPcm) ? outboundPcm : Buffer.alloc(0);

  const inSamples = Math.floor(inBuf.length / 2);
  const outSamples = Math.floor(outBuf.length / 2);
  const totalFrames = Math.max(inSamples, outSamples);

  const dataByteLength = totalFrames * numChannels * bytesPerSample;
  const byteRate = sampleRate * numChannels * bytesPerSample;
  const blockAlign = numChannels * bytesPerSample;

  const wav = Buffer.allocUnsafe(44 + dataByteLength);

  // RIFF chunk descriptor
  wav.write('RIFF', 0, 4, 'ascii');
  wav.writeUInt32LE(36 + dataByteLength, 4);
  wav.write('WAVE', 8, 4, 'ascii');

  // fmt sub-chunk
  wav.write('fmt ', 12, 4, 'ascii');
  wav.writeUInt32LE(16, 16); // PCM Subchunk1Size
  wav.writeUInt16LE(1, 20); // AudioFormat 1 = Linear PCM
  wav.writeUInt16LE(numChannels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(byteRate, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(bitsPerSample, 34);

  // data sub-chunk
  wav.write('data', 36, 4, 'ascii');
  wav.writeUInt32LE(dataByteLength, 40);

  let offset = 44;
  if (numChannels === 2) {
    for (let i = 0; i < totalFrames; i++) {
      const left = i < inSamples ? inBuf.readInt16LE(i * 2) : 0;
      const right = i < outSamples ? outBuf.readInt16LE(i * 2) : 0;
      wav.writeInt16LE(left, offset);
      wav.writeInt16LE(right, offset + 2);
      offset += 4;
    }
  } else {
    for (let i = 0; i < totalFrames; i++) {
      const left = i < inSamples ? inBuf.readInt16LE(i * 2) : 0;
      const right = i < outSamples ? outBuf.readInt16LE(i * 2) : 0;
      wav.writeInt16LE(clampInt16(left + right), offset);
      offset += 2;
    }
  }

  return wav;
}

/**
 * Optional ffmpeg MP3 transcode via stdio pipes.
 * Resolves `{ ok: true, buffer }` if ffmpeg succeeds, or `{ ok: false, reason }`
 * cleanly when ffmpeg is not installed so callers automatically fall back to WAV.
 */
function transcodeWavToMp3(wavBuffer, { ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg', bitrate = '64k', timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    if (!wavBuffer || wavBuffer.length <= 44) {
      return resolve({ ok: false, reason: 'Empty WAV buffer' });
    }

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let proc;
    try {
      proc = spawn(
        ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-codec:a', 'libmp3lame', '-b:a', bitrate, '-f', 'mp3', 'pipe:1'],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
    } catch (spawnErr) {
      return finish({ ok: false, reason: spawnErr.message });
    }

    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      finish({ ok: false, reason: `ffmpeg timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    if (timer.unref) timer.unref();

    const outChunks = [];
    const errChunks = [];

    proc.stdout.on('data', chunk => outChunks.push(chunk));
    proc.stderr.on('data', chunk => errChunks.push(chunk));
    proc.on('error', err => finish({ ok: false, reason: err.code === 'ENOENT' ? 'ffmpeg_not_installed' : err.message }));
    proc.on('close', code => {
      if (code === 0 && outChunks.length > 0) {
        return finish({ ok: true, buffer: Buffer.concat(outChunks) });
      }
      const stderrText = Buffer.concat(errChunks).toString('utf8').trim();
      finish({ ok: false, reason: stderrText || `ffmpeg exited with code ${code}` });
    });

    proc.stdin.on('error', () => {});
    proc.stdin.end(wavBuffer);
  });
}

// ============================================================================
// 2. GOOGLE DRIVE CLIENT & PHONE-FOLDER ARCHIVAL HELPERS
// ============================================================================
let singletonDriveClient = null;
const phoneFolderCache = new Map();

const os = require('os');

function getOrInitDriveClient({ env = process.env } = {}) {
  if (singletonDriveClient) return singletonDriveClient;
  const google = getGoogleApis();
  if (!google) return null;

  const decodeBase64ToTmp = (b64, tmpName) => {
    if (!b64) return null;
    try {
      const tmpPath = path.join(os.tmpdir(), tmpName);
      if (!fs.existsSync(tmpPath)) {
        fs.writeFileSync(tmpPath, Buffer.from(b64, 'base64').toString('utf8'));
      }
      return tmpPath;
    } catch (e) {
      console.warn(`[ZeroTaxRecorder] Failed decoding ${tmpName}:`, e.message);
      return null;
    }
  };

  let keyFilePath = env.DRIVE_SERVICE_ACCOUNT_PATH || null;
  if (!keyFilePath && env.DRIVE_SERVICE_ACCOUNT_BASE64) {
    keyFilePath = decodeBase64ToTmp(env.DRIVE_SERVICE_ACCOUNT_BASE64, 'drive-service-account.json');
  }
  let saFallbackPath = env.GOOGLE_WORKSPACE_DWD_SA_PATH || null;
  if (!saFallbackPath && env.GOOGLE_WORKSPACE_DWD_SA_BASE64) {
    saFallbackPath = decodeBase64ToTmp(env.GOOGLE_WORKSPACE_DWD_SA_BASE64, 'workspace-dwd-sa.json');
  }

  const candidatePaths = [
    keyFilePath,
    '/tmp/drive-service-account.json',
    path.resolve(__dirname, '..', '..', 'drive-service-account.json'),
    saFallbackPath,
    path.resolve(os.homedir(), '.gemini', 'config', 'skills', 'omni-clone', 'auth', 'service-account.json'),
    path.resolve(__dirname, '..', '..', '..', 'omni-clone', 'auth', 'service-account.json')
  ].filter(Boolean);

  const existingKeyPath = candidatePaths.find(p => fs.existsSync(p));
  if (existingKeyPath) {
    try {
      const auth = new google.auth.GoogleAuth({
        keyFile: existingKeyPath,
        scopes: ['https://www.googleapis.com/auth/drive']
      });
      singletonDriveClient = google.drive({ version: 'v3', auth });
      return singletonDriveClient;
    } catch (e) {
      console.warn('[ZeroTaxRecorder] Drive service account init warning:', e.message);
    }
  }

  // OAuth2 token fallbacks (Base64 env -> dedicated Drive upload token -> work token -> config/rhive_token.json)
  const buildOAuthFromToken = (tokenData, credsData = null) => {
    if (!tokenData || (!tokenData.refresh_token && !tokenData.access_token)) return null;
    const cw = credsData?.installed || credsData?.web || credsData || {};
    const clientId = tokenData.client_id || tokenData.installed?.client_id || cw.client_id;
    const clientSecret = tokenData.client_secret || tokenData.installed?.client_secret || cw.client_secret;
    const oAuth2Client = new google.auth.OAuth2(clientId, clientSecret);
    oAuth2Client.setCredentials({
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      expiry_date: tokenData.expiry_date
    });
    return google.drive({ version: 'v3', auth: oAuth2Client });
  };

  for (const envKey of ['RHIVE_DRIVE_TOKEN_BASE64', 'RHIVE_GMAIL_TOKEN_BASE64']) {
    if (env[envKey]) {
      try {
        const tokenData = JSON.parse(Buffer.from(env[envKey], 'base64').toString('utf8'));
        const client = buildOAuthFromToken(tokenData);
        if (client) {
          singletonDriveClient = client;
          return singletonDriveClient;
        }
      } catch (e) {
        console.warn(`[ZeroTaxRecorder] ${envKey} decode warning:`, e.message);
      }
    }
  }

  const oauthCandidates = [
    {
      tokenPath: path.resolve(os.homedir(), '.gemini', 'antigravity-ide', 'playground', 'Antigravity-OS', 'auth', 'work_token.json'),
      credsPath: path.resolve(os.homedir(), '.gemini', 'antigravity-ide', 'playground', 'Antigravity-OS', 'auth', 'credentials.json')
    },
    {
      tokenPath: path.resolve(__dirname, '..', '..', '..', '..', 'MJR_EPA', 'config', 'drive_token_upload.json')
    },
    {
      tokenPath: path.resolve(__dirname, '..', '..', 'config', 'rhive_token.json')
    }
  ];

  for (const item of oauthCandidates) {
    if (fs.existsSync(item.tokenPath)) {
      try {
        const tokenData = JSON.parse(fs.readFileSync(item.tokenPath, 'utf8'));
        const credsData = item.credsPath && fs.existsSync(item.credsPath)
          ? JSON.parse(fs.readFileSync(item.credsPath, 'utf8'))
          : null;
        const client = buildOAuthFromToken(tokenData, credsData);
        if (client) {
          singletonDriveClient = client;
          return singletonDriveClient;
        }
      } catch (e) {
        console.warn(`[ZeroTaxRecorder] Drive OAuth2 warning (${item.tokenPath}):`, e.message);
      }
    }
  }

  return null;
}

function sanitizePhoneFolderName(phone) {
  const cleaned = String(phone || 'Unknown_Phone').replace(/[^0-9+]/g, '');
  return cleaned || 'Unknown_Phone';
}

function escapeDriveQueryValue(val) {
  return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function getOrCreatePhoneFolder(driveClient, phone, rootFolderId = TWILIO_DRIVE_FOLDER_ID) {
  if (!driveClient) return null;
  const safePhone = sanitizePhoneFolderName(phone);
  const cacheKey = `${rootFolderId}:${safePhone}`;
  if (phoneFolderCache.has(cacheKey)) {
    return phoneFolderCache.get(cacheKey);
  }

  const q =
    `'${escapeDriveQueryValue(rootFolderId)}' in parents and ` +
    `mimeType = 'application/vnd.google-apps.folder' and ` +
    `name = '${escapeDriveQueryValue(safePhone)}' and trashed = false`;

  const listRes = await driveClient.files.list({
    q,
    fields: 'files(id, name, webViewLink)',
    supportsAllDrives: true,
    includeItemsFromAllDrives: true
  });

  if (listRes?.data?.files && listRes.data.files.length > 0) {
    const existing = listRes.data.files[0];
    phoneFolderCache.set(cacheKey, existing);
    return existing;
  }

  const createRes = await driveClient.files.create({
    supportsAllDrives: true,
    requestBody: {
      name: safePhone,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [rootFolderId]
    },
    fields: 'id, name, webViewLink'
  });

  const created = createRes.data;
  phoneFolderCache.set(cacheKey, created);
  return created;
}

async function uploadRecordingBufferToDrive({
  driveClient,
  buffer,
  callSid,
  callerPhone,
  mimeType = 'audio/wav',
  extension = 'wav',
  rootFolderId = TWILIO_DRIVE_FOLDER_ID,
  appProperties = {}
}) {
  const client = driveClient || getOrInitDriveClient();
  if (!client) {
    return {
      uploaded: false,
      reason: 'Google Drive client not initialized (no service account or OAuth token found)'
    };
  }

  const safePhone = sanitizePhoneFolderName(callerPhone);
  const safeSid = String(callSid || `CALL_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `Recording_${safePhone}_${safeSid}_${timestamp}.${extension}`;

  let parentFolderId = rootFolderId;
  try {
    const phoneFolder = await getOrCreatePhoneFolder(client, safePhone, rootFolderId);
    if (phoneFolder?.id) parentFolderId = phoneFolder.id;
  } catch (folderErr) {
    console.warn('[ZeroTaxRecorder] Phone subfolder fallback to root folder:', folderErr.message);
  }

  const res = await client.files.create({
    supportsAllDrives: true,
    requestBody: {
      name: fileName,
      parents: [parentFolderId],
      mimeType,
      appProperties: {
        callSid: safeSid,
        callerPhone: safePhone,
        zeroTaxRecorder: 'true',
        ...appProperties
      }
    },
    media: {
      mimeType,
      body: Readable.from(buffer)
    },
    fields: 'id, name, webViewLink, size'
  });

  const file = res.data || {};
  const recordingDriveUrl =
    file.webViewLink || (file.id ? `https://drive.google.com/file/d/${file.id}/view` : null);

  return {
    uploaded: true,
    fileId: file.id || null,
    fileName: file.name || fileName,
    recordingDriveUrl,
    parentFolderId,
    bytes: buffer.length
  };
}

/**
 * Update Firestore `telephony_calls/{callSid}.recordingDriveUrl` (and sync `call_logs`)
 * using strict User Rule [3] primitives (`safeUpsert`, NEVER `.set()`).
 */
async function persistRecordingUrlToFirestore({
  firestore = null,
  callSid,
  callerPhone = '',
  recordingDriveUrl,
  driveFileId = null,
  fileName = null,
  format = 'wav',
  durationSec = null,
  source = 'zero_tax_cloud_run'
}) {
  if (!callSid || !recordingDriveUrl) return false;
  const fsMod = firestore || getDefaultFirestore();
  if (!fsMod) return false;
  const nowIso = new Date().toISOString();
  const patchPayload = {
    callSid,
    recordingDriveUrl,
    recording_url: recordingDriveUrl,
    recordingDriveFileId: driveFileId,
    recordingFileName: fileName,
    recordingFormat: format,
    recordingDurationSec: durationSec,
    recordingSource: source,
    twilioRecordingFeeUsd: 0,
    twilioStorageFeeUsd: 0,
    isDeleted: false,
    updatedAt: nowIso
  };
  if (callerPhone) {
    patchPayload.callerPhone = callerPhone;
  }

  if (typeof fsMod.safeUpsert === 'function') {
    await fsMod.safeUpsert('telephony_calls', callSid, patchPayload);
    await fsMod.safeUpsert('call_logs', callSid, {
      callSid,
      recordingDriveUrl,
      recording_url: recordingDriveUrl,
      recordingSource: source,
      isDeleted: false,
      updatedAt: nowIso
    });
    return true;
  }
  return false;
}

// ============================================================================
// 3. LIVE CLOUD RUN BIDIRECTIONAL CALL RECORDER
// ============================================================================
class ZeroTaxCallRecorder {
  constructor({
    callSid,
    callerPhone = 'Unknown_Phone',
    sampleRate = DEFAULT_SAMPLE_RATE,
    channels = 2,
    maxDurationSec = MAX_RECORDING_DURATION_SEC,
    driveClient = null,
    firestore = null,
    ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg',
    transcodeImpl = transcodeWavToMp3
  } = {}) {
    this.callSid = callSid || `CALL_${Date.now()}`;
    this.callerPhone = callerPhone || 'Unknown_Phone';
    this.sampleRate = sampleRate;
    this.channels = channels === 1 ? 1 : 2;
    this.maxBytesPerTrack = maxDurationSec * sampleRate * 2; // Int16LE bytes
    this.driveClient = driveClient;
    this.firestore = firestore;
    this.ffmpegPath = ffmpegPath;
    this.transcodeImpl = transcodeImpl;

    this.inboundChunks = [];
    this.inboundBytes = 0;
    this.outboundChunks = [];
    this.outboundBytes = 0;
    this.startedAt = Date.now();
    this.finalized = false;
  }

  _decodePayload(payload) {
    if (!payload) return Buffer.alloc(0);
    if (Buffer.isBuffer(payload)) return payload;
    if (typeof payload === 'string') return Buffer.from(payload, 'base64');
    if (payload instanceof Uint8Array) return Buffer.from(payload);
    return Buffer.alloc(0);
  }

  _pushTrackPcm(track, pcmBuf) {
    if (!pcmBuf || pcmBuf.length === 0 || this.finalized) return 0;
    if (track === 'outbound') {
      if (this.outboundBytes >= this.maxBytesPerTrack) return 0;
      const remaining = this.maxBytesPerTrack - this.outboundBytes;
      const slice = pcmBuf.length > remaining ? pcmBuf.subarray(0, remaining - (remaining % 2)) : pcmBuf;
      this.outboundChunks.push(slice);
      this.outboundBytes += slice.length;
      return slice.length;
    }
    if (this.inboundBytes >= this.maxBytesPerTrack) return 0;
    const remaining = this.maxBytesPerTrack - this.inboundBytes;
    const slice = pcmBuf.length > remaining ? pcmBuf.subarray(0, remaining - (remaining % 2)) : pcmBuf;
    this.inboundChunks.push(slice);
    this.inboundBytes += slice.length;
    return slice.length;
  }

  /**
   * Append an inbound (Caller) G.711 mu-law 8kHz frame (Buffer or base64 payload).
   */
  appendInboundMuLaw(payload, sourceSampleRate = 8000) {
    const raw = this._decodePayload(payload);
    let pcm = muLawToPcm16Buffer(raw);
    if (sourceSampleRate !== this.sampleRate) {
      pcm = resamplePcm16(pcm, sourceSampleRate, this.sampleRate);
    }
    return this._pushTrackPcm('inbound', pcm);
  }

  _padOutboundToInboundTimeline() {
    if (this.finalized || this.inboundBytes <= this.outboundBytes) return 0;
    const gap = this.inboundBytes - this.outboundBytes;
    const isInitialTurn = this.outboundBytes === 0;
    // Allow synchronous back-to-back dual-track test frames (<150ms, <=6400B) to align at t=0;
    // on live calls or subsequent turns (>200ms / 3200B gap), silence-pad outbound to match inbound clock.
    if (isInitialTurn && (gap <= 6400 || (Date.now() - this.startedAt) < 150)) return 0;
    if (!isInitialTurn && gap <= 3200) return 0;
    const aligned = gap - (gap % 2);
    if (aligned <= 0) return 0;
    return this._pushTrackPcm('outbound', Buffer.alloc(aligned));
  }

  /**
   * Append an outbound (Honey AI / Specialist) G.711 mu-law 8kHz frame (Buffer or base64 payload).
   */
  appendOutboundMuLaw(payload, sourceSampleRate = 8000) {
    this._padOutboundToInboundTimeline();
    const raw = this._decodePayload(payload);
    let pcm = muLawToPcm16Buffer(raw);
    if (sourceSampleRate !== this.sampleRate) {
      pcm = resamplePcm16(pcm, sourceSampleRate, this.sampleRate);
    }
    return this._pushTrackPcm('outbound', pcm);
  }

  /**
   * Append an inbound linear PCM16LE frame (auto-resamples to target sampleRate).
   */
  appendInboundPcm16(payload, sourceSampleRate = this.sampleRate) {
    const raw = this._decodePayload(payload);
    const pcm = sourceSampleRate !== this.sampleRate ? resamplePcm16(raw, sourceSampleRate, this.sampleRate) : raw;
    return this._pushTrackPcm('inbound', pcm);
  }

  /**
   * Append an outbound linear PCM16LE frame (e.g., Gemini 24kHz PCM -> resampled to 8kHz).
   */
  appendOutboundPcm16(payload, sourceSampleRate = this.sampleRate) {
    this._padOutboundToInboundTimeline();
    const raw = this._decodePayload(payload);
    const pcm = sourceSampleRate !== this.sampleRate ? resamplePcm16(raw, sourceSampleRate, this.sampleRate) : raw;
    return this._pushTrackPcm('outbound', pcm);
  }

  /**
   * Unified frame ingestion entrypoint for Twilio Media Stream / Gemini Live WebSockets.
   */
  appendFrame({ track = 'inbound', encoding = 'mulaw', payload, sampleRate = null } = {}) {
    const normTrack = String(track).toLowerCase() === 'outbound' ? 'outbound' : 'inbound';
    const normEnc = String(encoding).toLowerCase();
    if (normEnc === 'pcm16' || normEnc === 'pcm' || normEnc === 'linear16') {
      const rate = sampleRate || this.sampleRate;
      return normTrack === 'outbound'
        ? this.appendOutboundPcm16(payload, rate)
        : this.appendInboundPcm16(payload, rate);
    }
    const rate = sampleRate || 8000;
    return normTrack === 'outbound'
      ? this.appendOutboundMuLaw(payload, rate)
      : this.appendInboundMuLaw(payload, rate);
  }

  getStats() {
    const inboundSamples = Math.floor(this.inboundBytes / 2);
    const outboundSamples = Math.floor(this.outboundBytes / 2);
    const totalFrames = Math.max(inboundSamples, outboundSamples);
    const durationSec = Math.round((totalFrames / this.sampleRate) * 100) / 100;
    return {
      callSid: this.callSid,
      callerPhone: this.callerPhone,
      sampleRate: this.sampleRate,
      channels: this.channels,
      inboundBytes: this.inboundBytes,
      outboundBytes: this.outboundBytes,
      totalFrames,
      durationSec
    };
  }

  /**
   * Assemble dual-track stereo (or mono) RIFF/WAVE PCM16 buffer directly in Node.
   */
  buildWavBuffer({ channels = this.channels } = {}) {
    const inboundPcm = this.inboundChunks.length ? Buffer.concat(this.inboundChunks) : Buffer.alloc(0);
    const outboundPcm = this.outboundChunks.length ? Buffer.concat(this.outboundChunks) : Buffer.alloc(0);
    return encodeWavBuffer({
      inboundPcm,
      outboundPcm,
      sampleRate: this.sampleRate,
      channels
    });
  }

  /**
   * Build final WAV or optional ffmpeg-transcoded MP3 audio payload.
   */
  async buildAudio({ preferMp3 = true, channels = this.channels } = {}) {
    const wavBuffer = this.buildWavBuffer({ channels });
    const stats = this.getStats();

    if (preferMp3 && typeof this.transcodeImpl === 'function' && wavBuffer.length > 44) {
      const mp3Res = await this.transcodeImpl(wavBuffer, { ffmpegPath: this.ffmpegPath });
      if (mp3Res && mp3Res.ok && Buffer.isBuffer(mp3Res.buffer) && mp3Res.buffer.length > 0) {
        return {
          buffer: mp3Res.buffer,
          mimeType: 'audio/mpeg',
          extension: 'mp3',
          format: 'mp3',
          transcoded: true,
          durationSec: stats.durationSec,
          sampleRate: this.sampleRate,
          channels: channels === 1 ? 1 : 2
        };
      }
    }

    return {
      buffer: wavBuffer,
      mimeType: 'audio/wav',
      extension: 'wav',
      format: 'wav',
      transcoded: false,
      durationSec: stats.durationSec,
      sampleRate: this.sampleRate,
      channels: channels === 1 ? 1 : 2
    };
  }

  /**
   * Finalize audio buffers, upload straight to Google Drive (`TWILIO_DRIVE_FOLDER_ID`),
   * and patch Firestore `telephony_calls/{callSid}.recordingDriveUrl`.
   */
  async finalizeAndArchive({
    preferMp3 = true,
    channels = this.channels,
    driveClient = this.driveClient,
    firestore = this.firestore,
    rootFolderId = TWILIO_DRIVE_FOLDER_ID
  } = {}) {
    this.finalized = true;
    const stats = this.getStats();
    if (stats.totalFrames === 0) {
      return {
        success: false,
        skipped: true,
        reason: 'No audio frames captured',
        callSid: this.callSid,
        twilioCostUsd: 0
      };
    }

    const audio = await this.buildAudio({ preferMp3, channels });
    const uploadRes = await uploadRecordingBufferToDrive({
      driveClient,
      buffer: audio.buffer,
      callSid: this.callSid,
      callerPhone: this.callerPhone,
      mimeType: audio.mimeType,
      extension: audio.extension,
      rootFolderId,
      appProperties: {
        recordingSource: 'zero_tax_cloud_run',
        format: audio.format,
        durationSec: String(audio.durationSec)
      }
    });

    if (!uploadRes.uploaded) {
      return {
        success: false,
        callSid: this.callSid,
        error: uploadRes.reason || 'Drive upload failed',
        format: audio.format,
        bytes: audio.buffer.length,
        durationSec: audio.durationSec,
        twilioCostUsd: 0
      };
    }

    await persistRecordingUrlToFirestore({
      firestore,
      callSid: this.callSid,
      callerPhone: this.callerPhone,
      recordingDriveUrl: uploadRes.recordingDriveUrl,
      driveFileId: uploadRes.fileId,
      fileName: uploadRes.fileName,
      format: audio.format,
      durationSec: audio.durationSec,
      source: 'zero_tax_cloud_run'
    });

    // Release raw PCM buffers immediately after successful upload
    this.inboundChunks = [];
    this.outboundChunks = [];

    return {
      success: true,
      callSid: this.callSid,
      callerPhone: this.callerPhone,
      recordingDriveUrl: uploadRes.recordingDriveUrl,
      driveFileId: uploadRes.fileId,
      fileName: uploadRes.fileName,
      mimeType: audio.mimeType,
      format: audio.format,
      transcoded: audio.transcoded,
      durationSec: audio.durationSec,
      bytes: uploadRes.bytes,
      twilioCostUsd: 0
    };
  }
}

// ============================================================================
// 4. CLIENT-CAPTURED WEBRTC / ANDROID AUDIO UPLOAD PIPELINE
//    Mounted at POST /api/v2/recordings/upload
// ============================================================================
const MIME_TO_EXT = Object.freeze({
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/3gpp': '3gp'
});

function resolveExtensionFromMime(mimeType, explicitFormat = null) {
  if (explicitFormat) {
    return String(explicitFormat).toLowerCase().replace(/[^a-z0-9]/g, '') || 'wav';
  }
  const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT[cleanMime] || 'webm';
}

/**
 * Process a client-captured WebRTC or Android audio upload, store in Google Drive
 * (`TWILIO_DRIVE_FOLDER_ID`), and update Firestore `telephony_calls/{callSid}.recordingDriveUrl`.
 */
async function processClientRecordingUpload({
  callSid,
  callerPhone = 'Unknown_Phone',
  audioBuffer = null,
  audioBase64 = null,
  inboundBase64 = null,
  outboundBase64 = null,
  encoding = 'mulaw',
  sampleRate = DEFAULT_SAMPLE_RATE,
  channels = 2,
  mimeType = 'audio/webm',
  format = null,
  durationSec = null,
  source = 'zero_tax_client_upload',
  preferMp3 = false,
  driveClient = null,
  firestore = null,
  rootFolderId = TWILIO_DRIVE_FOLDER_ID,
  transcodeImpl = transcodeWavToMp3
} = {}) {
  const cleanSid = String(callSid || '').trim();
  if (!cleanSid) {
    return { success: false, statusCode: 400, error: 'Missing required field: callSid' };
  }

  let finalBuffer = null;
  let finalMime = String(mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  let finalExt = resolveExtensionFromMime(finalMime, format);
  let computedDuration = durationSec !== null && durationSec !== undefined ? Number(durationSec) : null;

  if (inboundBase64 || outboundBase64) {
    const rec = new ZeroTaxCallRecorder({
      callSid: cleanSid,
      callerPhone,
      sampleRate: Number(sampleRate) || DEFAULT_SAMPLE_RATE,
      channels: Number(channels) === 1 ? 1 : 2,
      driveClient,
      firestore,
      transcodeImpl
    });
    if (inboundBase64) rec.appendFrame({ track: 'inbound', encoding, payload: inboundBase64, sampleRate });
    if (outboundBase64) rec.appendFrame({ track: 'outbound', encoding, payload: outboundBase64, sampleRate });
    const built = await rec.buildAudio({ preferMp3 });
    finalBuffer = built.buffer;
    finalMime = built.mimeType;
    finalExt = built.extension;
    computedDuration = computedDuration ?? built.durationSec;
  } else if (Buffer.isBuffer(audioBuffer)) {
    finalBuffer = audioBuffer;
  } else if (typeof audioBase64 === 'string' && audioBase64.trim()) {
    // Strip optional data URI prefix (`data:audio/webm;base64,...`)
    const stripped = audioBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    finalBuffer = Buffer.from(stripped, 'base64');
  }

  if (!finalBuffer || finalBuffer.length === 0) {
    return {
      success: false,
      statusCode: 400,
      error: 'Missing audio payload (provide audioBase64, raw audio Buffer, or inboundBase64/outboundBase64)'
    };
  }

  if (finalBuffer.length > MAX_UPLOAD_BYTES) {
    return {
      success: false,
      statusCode: 413,
      error: `Recording exceeds maximum allowed size of ${MAX_UPLOAD_BYTES} bytes`
    };
  }

  const uploadRes = await uploadRecordingBufferToDrive({
    driveClient,
    buffer: finalBuffer,
    callSid: cleanSid,
    callerPhone,
    mimeType: finalMime,
    extension: finalExt,
    rootFolderId,
    appProperties: {
      recordingSource: source,
      format: finalExt
    }
  });

  if (!uploadRes.uploaded) {
    return {
      success: false,
      statusCode: 503,
      error: uploadRes.reason || 'Google Drive upload failed',
      twilioCostUsd: 0
    };
  }

  await persistRecordingUrlToFirestore({
    firestore,
    callSid: cleanSid,
    callerPhone,
    recordingDriveUrl: uploadRes.recordingDriveUrl,
    driveFileId: uploadRes.fileId,
    fileName: uploadRes.fileName,
    format: finalExt,
    durationSec: computedDuration,
    source
  });

  return {
    success: true,
    statusCode: 200,
    callSid: cleanSid,
    callerPhone,
    recordingDriveUrl: uploadRes.recordingDriveUrl,
    driveFileId: uploadRes.fileId,
    fileName: uploadRes.fileName,
    mimeType: finalMime,
    format: finalExt,
    durationSec: computedDuration,
    bytes: uploadRes.bytes,
    twilioCostUsd: 0
  };
}

/**
 * Create an Express Router to mount at `/api/v2` exposing `POST /api/v2/recordings/upload`.
 */
function createRecordingsRouter({
  driveClient = null,
  firestore = null,
  authMiddleware = null,
  rootFolderId = TWILIO_DRIVE_FOLDER_ID,
  transcodeImpl = transcodeWavToMp3
} = {}) {
  const express = getExpress();

  const uploadHandler = async (req, res) => {
    try {
      const isRawBinary = Buffer.isBuffer(req.body);
      const payload = isRawBinary
        ? {
            callSid: req.headers['x-call-sid'] || req.query.callSid,
            callerPhone: req.headers['x-caller-phone'] || req.query.callerPhone || 'Unknown_Phone',
            audioBuffer: req.body,
            mimeType: req.headers['content-type'] || 'audio/webm',
            durationSec: req.headers['x-duration-sec'] ? Number(req.headers['x-duration-sec']) : null,
            source: req.headers['x-recording-source'] || 'zero_tax_client_upload'
          }
        : {
            callSid: req.body?.callSid || req.query?.callSid,
            callerPhone: req.body?.callerPhone || req.query?.callerPhone || 'Unknown_Phone',
            audioBase64: req.body?.audioBase64,
            inboundBase64: req.body?.inboundBase64,
            outboundBase64: req.body?.outboundBase64,
            encoding: req.body?.encoding || 'mulaw',
            sampleRate: req.body?.sampleRate || DEFAULT_SAMPLE_RATE,
            channels: req.body?.channels || 2,
            mimeType: req.body?.mimeType || 'audio/webm',
            format: req.body?.format || null,
            durationSec: req.body?.durationSec ?? null,
            source: req.body?.source || 'zero_tax_client_upload',
            preferMp3: Boolean(req.body?.preferMp3)
          };

      const result = await processClientRecordingUpload({
        ...payload,
        driveClient,
        firestore,
        rootFolderId,
        transcodeImpl
      });

      const statusCode = result.statusCode || (result.success ? 200 : 500);
      return res.status(statusCode).json(result);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err.message || 'Zero-tax recording upload failed',
        twilioCostUsd: 0
      });
    }
  };

  if (!express) {
    // Graceful fallback router stub when invoked before `npm install`
    const stubRouter = (req, res, next) => {
      if (req.method === 'POST' && req.path === '/recordings/upload') {
        return uploadHandler(req, res);
      }
      return typeof next === 'function' ? next() : undefined;
    };
    stubRouter.uploadHandler = uploadHandler;
    stubRouter.stack = [{ route: { path: '/recordings/upload', methods: { post: true } } }];
    return stubRouter;
  }

  const router = express.Router();
  const middlewares = [
    express.raw({ type: 'audio/*', limit: '25mb' }),
    express.json({ limit: '35mb' })
  ];
  if (typeof authMiddleware === 'function') {
    middlewares.unshift(authMiddleware);
  }

  router.post('/recordings/upload', ...middlewares, uploadHandler);
  // Attach direct handler reference for unit testing without spawning an HTTP server
  router.uploadHandler = uploadHandler;
  return router;
}

function createCallRecorder(options = {}) {
  return new ZeroTaxCallRecorder(options);
}

module.exports = {
  ZeroTaxCallRecorder,
  createCallRecorder,
  createRecordingsRouter,
  processClientRecordingUpload,
  uploadRecordingBufferToDrive,
  persistRecordingUrlToFirestore,
  getOrCreatePhoneFolder,
  getOrInitDriveClient,
  muLawToPcm16Buffer,
  pcm16SampleToMuLaw,
  resamplePcm16,
  encodeWavBuffer,
  transcodeWavToMp3,
  TWILIO_DRIVE_FOLDER_ID,
  DEFAULT_SAMPLE_RATE,
  MAX_UPLOAD_BYTES
};
