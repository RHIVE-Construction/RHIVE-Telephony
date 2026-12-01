#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — ZERO-TAX AUDIO, CARRIER ROUTER & HYBRID VOICE
 * SELF-CONTAINED VERIFICATION SUITE (ZERO LIVE NETWORK REQUIRED)
 * ============================================================================
 * Run: node tests/verify_carrier_router.test.js
 * ============================================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const carrierRouterMod = require('../src/services/carrierRouter');
const fcmMod = require('../src/services/fcmPushService');
const recorderMod = require('../src/voice/zeroTaxRecorder');
const hybridMod = require('../src/voice/hybridRouter');
const purgeMod = require('../scripts/purge_twilio_recordings');

const ROOT_DIR = path.resolve(__dirname, '..');

let totalTests = 0;
let passedTests = 0;

async function test(name, fn) {
  totalTests += 1;
  try {
    await fn();
    passedTests += 1;
    console.log(`  ✅ [PASS] ${name}`);
  } catch (err) {
    console.error(`  ❌ [FAIL] ${name}: ${err.message}`);
    if (err.stack) {
      console.error(err.stack.split('\n').slice(1, 5).join('\n'));
    }
    throw err;
  }
}

function makeMockResponse({ ok = true, status = 200, jsonData = null, textData = null, bufferData = null }) {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'ERROR',
    async text() {
      if (textData !== null) return textData;
      if (jsonData !== null) return JSON.stringify(jsonData);
      return '';
    },
    async json() {
      if (jsonData !== null) return jsonData;
      return JSON.parse(textData || '{}');
    },
    async arrayBuffer() {
      const buf = bufferData || Buffer.from(textData || '');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
  };
}

/**
 * In-memory Firestore Tier double adhering strictly to db/firestore.js API
 * (detects and rejects any accidental .set() or hard .delete() calls).
 */
function createMockFirestore(initialCollections = {}) {
  const store = new Map();
  let getCalls = 0;
  const writes = [];

  for (const [col, docs] of Object.entries(initialCollections)) {
    const colMap = new Map();
    for (const [id, data] of Object.entries(docs)) {
      colMap.set(id, { ...data });
    }
    store.set(col, colMap);
  }

  function getColMap(col) {
    if (!store.has(col)) store.set(col, new Map());
    return store.get(col);
  }

  const db = {
    collection(colName) {
      return {
        doc(docId) {
          const id = docId || `auto_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          return {
            id,
            async get() {
              getCalls += 1;
              const colMap = getColMap(colName);
              const exists = colMap.has(id);
              const val = exists ? { ...colMap.get(id) } : undefined;
              return { exists, id, data: () => val };
            },
            async create(payload) {
              getColMap(colName).set(id, { ...payload });
              writes.push({ op: 'create', colName, id, payload });
            },
            async update(payload) {
              const prev = getColMap(colName).get(id) || {};
              getColMap(colName).set(id, { ...prev, ...payload });
              writes.push({ op: 'update', colName, id, payload });
            },
            set() {
              throw new Error('USER RULE [3] VIOLATION: .set() is strictly banned!');
            },
            delete() {
              throw new Error('USER RULE [3] VIOLATION: hard .delete() is strictly banned!');
            }
          };
        }
      };
    }
  };

  return {
    store,
    writes,
    getReadCount: () => getCalls,
    setDoc(col, id, data) {
      getColMap(col).set(id, { ...data });
    },
    getDoc(col, id) {
      return getColMap(col).get(id) || null;
    },
    initFirestore: () => db,
    async createDocument(colName, docId, data) {
      const id = docId || `doc_${writes.length + 1}`;
      const payload = { ...data, id, isDeleted: false, createdAt: new Date().toISOString() };
      getColMap(colName).set(id, payload);
      writes.push({ op: 'createDocument', colName, id, payload });
      return payload;
    },
    async safeUpsert(colName, docId, patchData, defaultCreate = {}) {
      const existing = getColMap(colName).get(docId) || {};
      const payload = {
        ...defaultCreate,
        ...existing,
        ...patchData,
        id: docId,
        isDeleted: existing.isDeleted === true ? true : false,
        updatedAt: new Date().toISOString()
      };
      getColMap(colName).set(docId, payload);
      writes.push({ op: 'safeUpsert', colName, id: docId, payload });
      return payload;
    },
    smsRepository: {
      async recordSmsLog(entry) {
        const id = `smslog_${writes.length + 1}`;
        const payload = { ...entry, id, isDeleted: false, timestamp: new Date().toISOString() };
        getColMap('sms_logs').set(id, payload);
        writes.push({ op: 'recordSmsLog', colName: 'sms_logs', id, payload });
        return id;
      }
    }
  };
}

/**
 * In-memory Google Drive v3 API double.
 */
function createMockDrive({ existingFiles = [], failUploads = false } = {}) {
  const files = existingFiles.map(f => ({ ...f }));
  const createdFolders = [];
  const uploadedFiles = [];

  return {
    filesList: files,
    createdFolders,
    uploadedFiles,
    files: {
      async list({ q }) {
        // Folder lookup
        if (q && q.includes("mimeType = 'application/vnd.google-apps.folder'")) {
          const nameMatch = q.match(/name = '([^']+)'/);
          const targetName = nameMatch ? nameMatch[1] : '';
          const hit = createdFolders.find(f => f.name === targetName);
          return { data: { files: hit ? [hit] : [] } };
        }
        // Recording existence check (faithfully mirrors Drive OR-clause matching)
        const matched = files.filter(f => {
          const propRec = f.appProperties?.recordingSid;
          if (propRec && q.includes(`value='${propRec}'`)) return true;
          const nameMatches = [...q.matchAll(/name contains '([^']+)'/g)].map(m => m[1]);
          if (f.name && nameMatches.some(tok => f.name.includes(tok))) return true;
          return false;
        });
        return { data: { files: matched } };
      },
      async create({ requestBody, media }) {
        if (requestBody.mimeType === 'application/vnd.google-apps.folder') {
          const folder = {
            id: `folder_${createdFolders.length + 1}`,
            name: requestBody.name,
            parents: requestBody.parents,
            webViewLink: `https://drive.google.com/drive/folders/folder_${createdFolders.length + 1}`
          };
          createdFolders.push(folder);
          return { data: folder };
        }
        if (failUploads) {
          throw new Error('Simulated Google Drive 503 storage outage');
        }
        // Consume media stream into a Buffer to verify payload integrity
        const chunks = [];
        if (media && media.body) {
          for await (const chunk of media.body) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        }
        const rawBytes = Buffer.concat(chunks);
        const fileId = `drive_file_${uploadedFiles.length + 1}`;
        const file = {
          id: fileId,
          name: requestBody.name,
          parents: requestBody.parents,
          mimeType: requestBody.mimeType,
          appProperties: requestBody.appProperties || {},
          size: rawBytes.length,
          buffer: rawBytes,
          webViewLink: `https://drive.google.com/file/d/${fileId}/view`
        };
        uploadedFiles.push(file);
        files.push(file);
        return { data: file };
      }
    }
  };
}

function generateSineMuLawBuffer(sampleRate, durationSec, freqHz, amplitude = 16000) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const out = Buffer.alloc(numSamples);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate));
    out[i] = recorderMod.pcm16SampleToMuLaw(sample);
  }
  return out;
}

function generateSinePcm16Buffer(sampleRate, durationSec, freqHz, amplitude = 14000) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const out = Buffer.alloc(numSamples * 2);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate));
    out.writeInt16LE(sample, i * 2);
  }
  return out;
}

async function runAll() {
  console.log('========================================================================');
  console.log('RHIVE SOVEREIGN TELEPHONY OS — ZERO-TAX AUDIO & CARRIER ROUTER SUITE');
  console.log('========================================================================');

  // --------------------------------------------------------------------------
  // SUITE 1: STATIC SECURITY & ZERO-HARDCODED-SECRET AUDIT
  // --------------------------------------------------------------------------
  console.log('\n[1] Security & Zero-Hardcoded-Secret Static Audit');

  await test('Zero hardcoded JustCall API keys/secrets across all 5 owned source files', async () => {
    const ownedFiles = [
      'src/services/carrierRouter.js',
      'src/services/fcmPushService.js',
      'src/voice/zeroTaxRecorder.js',
      'src/voice/hybridRouter.js',
      'scripts/purge_twilio_recordings.js'
    ];
    const bannedPatterns = [
      /a17cfb9db5b7c22cea29a7137fa8155747fa7f3a/i,
      /6a26fc50edf3b5444898c311e4c8b13c9af42615/i,
      /JUSTCALL_API_KEY\s*\|\|\s*['"`][a-f0-9]{16,}['"`]/i,
      /JUSTCALL_API_SECRET\s*\|\|\s*['"`][a-f0-9]{16,}['"`]/i,
      /(?:doc\([^)]*\)|docRef|ref)\s*\.\s*set\s*\(/i,
      /(?:doc\([^)]*\)|docRef|ref)\s*\.\s*delete\s*\(/i,
      /record\s*=\s*["']record-from-/i
    ];

    for (const relPath of ownedFiles) {
      const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
      for (const rx of bannedPatterns) {
        assert.strictEqual(
          rx.test(content),
          false,
          `${relPath} matched banned pattern: ${rx}`
        );
      }
    }
  });

  // --------------------------------------------------------------------------
  // SUITE 2: DYNAMIC PER-DID CARRIER ROUTER
  // --------------------------------------------------------------------------
  console.log('\n[2] Dynamic Per-DID Carrier Router (Twilio vs JustCall vs Telnyx)');

  await test('DID with provider="twilio" dispatches exclusively via Messaging Service MG9e8bff30d3f2a2807c01157822c3a16d & logs to Firestore', async () => {
    const mockFs = createMockFirestore({
      telephony_numbers: {
        '+18398676637': { provider: 'twilio', routingPolicy: 'honey_first', isDeleted: false }
      }
    });
    const requests = [];
    const mockFetch = async (url, opts) => {
      requests.push({ url, opts });
      return makeMockResponse({
        ok: true,
        status: 201,
        jsonData: {
          sid: 'SM_TWILIO_1001',
          status: 'queued',
          messaging_service_sid: 'MG9e8bff30d3f2a2807c01157822c3a16d'
        }
      });
    };

    const router = carrierRouterMod.createCarrierRouter({
      firestore: mockFs,
      fetchImpl: mockFetch,
      env: {
        TWILIO_ACCOUNT_SID: 'AC_TEST_123',
        TWILIO_API_KEY_SID: 'SK_TEST_456',
        TWILIO_API_SECRET: 'SECRET_789'
      }
    });

    const res = await router.sendSms({
      from: '8398676637',
      to: '8015551234',
      body: 'RHIVE roof inspection confirmed for 10am!'
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.provider, 'twilio');
    assert.strictEqual(res.messageSid, 'SM_TWILIO_1001');
    assert.strictEqual(res.messagingServiceSid, 'MG9e8bff30d3f2a2807c01157822c3a16d');
    assert.strictEqual(res.campaignId, 'CQRSSYM');
    assert.strictEqual(requests.length, 1);
    assert(requests[0].url.includes('https://api.twilio.com/2010-04-01/Accounts/AC_TEST_123/Messages.json'));
    const bodyParams = new URLSearchParams(requests[0].opts.body);
    assert.strictEqual(bodyParams.get('MessagingServiceSid'), 'MG9e8bff30d3f2a2807c01157822c3a16d');
    assert.strictEqual(bodyParams.get('From'), '+18398676637');
    assert.strictEqual(bodyParams.get('To'), '+18015551234');

    // Verify Firestore audit trail with isDeleted: false
    const logged = mockFs.writes.filter(w => w.colName === 'sms_logs' || w.colName === 'sms_messages');
    assert(logged.length >= 2, 'Must log to sms_logs and sms_messages');
    for (const w of logged) {
      assert.strictEqual(w.payload.isDeleted, false, 'Every SMS log must set isDeleted: false');
      assert.strictEqual(w.payload.provider, 'twilio');
    }
  });

  await test('DID with provider="justcall" falls back to JustCall v2.1 ONLY when env credentials are explicitly set', async () => {
    const mockFs = createMockFirestore({
      telephony_numbers: {
        '+17438876637': { provider: 'justcall', routingPolicy: 'honey_first', isDeleted: false }
      }
    });

    // Part A: Missing JUSTCALL env creds -> refuses cleanly with ZERO HTTP calls
    const blockedRequests = [];
    const routerNoCreds = carrierRouterMod.createCarrierRouter({
      firestore: mockFs,
      fetchImpl: async (url, opts) => {
        blockedRequests.push({ url, opts });
        return makeMockResponse({ ok: true, jsonData: { status: 'sent' } });
      },
      env: {
        TWILIO_ACCOUNT_SID: 'AC_TEST_123',
        TWILIO_API_KEY_SID: 'SK_TEST_456',
        TWILIO_API_SECRET: 'SECRET_789'
        // Explicitly NO JUSTCALL_API_KEY or JUSTCALL_API_SECRET
      }
    });

    const blockedRes = await routerNoCreds.sendSms({
      from: '+17438876637',
      to: '+18015559999',
      body: 'Should not leak hardcoded JustCall keys'
    });
    assert.strictEqual(blockedRes.success, false);
    assert.strictEqual(blockedRes.code, 'JUSTCALL_CREDENTIALS_MISSING');
    assert.strictEqual(blockedRequests.length, 0, 'Must make ZERO HTTP calls when JustCall credentials are unset');

    // Part B: Explicit JUSTCALL env creds -> dispatches via JustCall v2.1 API
    const jcRequests = [];
    const routerWithCreds = carrierRouterMod.createCarrierRouter({
      firestore: mockFs,
      fetchImpl: async (url, opts) => {
        jcRequests.push({ url, opts });
        return makeMockResponse({ ok: true, status: 200, jsonData: { status: 'success', id: 98765 } });
      },
      env: {
        JUSTCALL_API_KEY: 'ENV_JC_KEY_ONLY',
        JUSTCALL_API_SECRET: 'ENV_JC_SECRET_ONLY'
      }
    });

    const okRes = await routerWithCreds.sendSms({
      from: '+17438876637',
      to: '+18015559999',
      body: 'Transitional JustCall message before FOC'
    });
    assert.strictEqual(okRes.success, true);
    assert.strictEqual(okRes.provider, 'justcall');
    assert.strictEqual(okRes.messageSid, '98765');
    assert.strictEqual(jcRequests.length, 1);
    assert.strictEqual(jcRequests[0].url, 'https://api.justcall.io/v2.1/texts/new');
    assert.strictEqual(jcRequests[0].opts.headers.Authorization, 'ENV_JC_KEY_ONLY:ENV_JC_SECRET_ONLY');
  });

  await test('15s TTL DID cache + explicit invalidateDidCache() flips Canary DID from porting -> twilio instantly', async () => {
    let clockMs = 1_700_000_000_000;
    const mockFs = createMockFirestore({
      telephony_numbers: {
        '+17438876637': { provider: 'porting', isDeleted: false }
      }
    });

    const router = carrierRouterMod.createCarrierRouter({
      firestore: mockFs,
      ttlMs: 15000,
      nowFn: () => clockMs
    });

    const r1 = await router.resolveDidProvider('+17438876637');
    assert.strictEqual(r1.provider, 'porting');
    assert.strictEqual(r1.cacheHit, false);
    assert.strictEqual(mockFs.getReadCount(), 1);

    // Within 15s window -> cache hit, zero extra Firestore reads
    clockMs += 10_000;
    const r2 = await router.resolveDidProvider('+17438876637');
    assert.strictEqual(r2.provider, 'porting');
    assert.strictEqual(r2.cacheHit, true);
    assert.strictEqual(mockFs.getReadCount(), 1);

    // FOC completes! Update Firestore doc to twilio and explicitly invalidate
    mockFs.setDoc('telephony_numbers', '+17438876637', { provider: 'twilio', isDeleted: false });
    router.invalidateDidCache('+17438876637');

    const r3 = await router.resolveDidProvider('+17438876637');
    assert.strictEqual(r3.provider, 'twilio');
    assert.strictEqual(r3.cacheHit, false);
    assert.strictEqual(mockFs.getReadCount(), 2);

    // Advance past 15s TTL -> cache expires naturally
    clockMs += 16_000;
    const r4 = await router.resolveDidProvider('+17438876637');
    assert.strictEqual(r4.cacheHit, false);
    assert.strictEqual(mockFs.getReadCount(), 3);
  });

  await test('Pluggable CarrierAdapter interface supports drop-in Telnyx SMS adapter', async () => {
    const mockFs = createMockFirestore({
      telephony_numbers: {
        '+18015550100': { provider: 'telnyx', isDeleted: false }
      }
    });
    const telnyxCalls = [];
    const router = carrierRouterMod.createCarrierRouter({
      firestore: mockFs,
      env: { TELNYX_API_KEY: 'KEY_TELNYX_TEST', TELNYX_MESSAGING_PROFILE_ID: 'MP_123' },
      fetchImpl: async (url, opts) => {
        telnyxCalls.push({ url, opts });
        return makeMockResponse({
          ok: true,
          status: 200,
          jsonData: { data: { id: 'telnyx_msg_77', to: [{ status: 'queued' }] } }
        });
      }
    });

    assert(router.getAdapter('telnyx') instanceof carrierRouterMod.CarrierAdapter);
    const res = await router.sendSms({
      from: '+18015550100',
      to: '+18015550200',
      body: 'Hello from drop-in Telnyx adapter'
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.provider, 'telnyx');
    assert.strictEqual(res.messageSid, 'telnyx_msg_77');
    assert.strictEqual(telnyxCalls[0].url, 'https://api.telnyx.com/v2/messages');
  });

  // --------------------------------------------------------------------------
  // SUITE 3: FCM HTTP v1 PUSH SERVICE
  // --------------------------------------------------------------------------
  console.log('\n[3] FCM HTTP v1 Push Service (VoIP Wakeup & Pixel Glance Sync)');

  await test('sendVoipCallPush emits Android HIGH priority, 30s TTL, data-only payload (no notification block)', async () => {
    const fcmRequests = [];
    const fcm = fcmMod.createFcmPushService({
      projectId: 'rhive-quantum-quoter',
      getAccessToken: async () => 'mock_oauth2_fcm_token',
      fetchImpl: async (url, opts) => {
        fcmRequests.push({ url, body: JSON.parse(opts.body), headers: opts.headers });
        return makeMockResponse({
          ok: true,
          status: 200,
          jsonData: { name: 'projects/rhive-quantum-quoter/messages/0:17000001' }
        });
      }
    });

    const res = await fcm.sendVoipCallPush({
      fcmToken: 'pixel_fcm_token_abc123',
      callData: {
        callSid: 'CA_VOIP_123',
        from: '+18015554321',
        to: '+18398676637',
        isVip: true,
        ringTimeoutSec: 15
      }
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(fcmRequests.length, 1);
    assert.strictEqual(
      fcmRequests[0].url,
      'https://fcm.googleapis.com/v1/projects/rhive-quantum-quoter/messages:send'
    );
    assert.strictEqual(fcmRequests[0].headers.Authorization, 'Bearer mock_oauth2_fcm_token');
    const msg = fcmRequests[0].body.message;
    assert.strictEqual(msg.token, 'pixel_fcm_token_abc123');
    assert.strictEqual(msg.notification, undefined, 'VoIP call push MUST be strictly data-only');
    assert.strictEqual(msg.android.priority, 'HIGH');
    assert.strictEqual(msg.android.ttl, '30s');
    assert.strictEqual(msg.data.type, 'voip_incoming_call');
    assert.strictEqual(msg.data.isVip, 'true', 'FCM v1 data values must be strings');
    assert.strictEqual(msg.data.ringTimeoutSec, '15', 'FCM v1 numeric data values must be strings');
  });

  await test('sendWidgetSyncPush fans out to Pixel devices, reports stale tokens, and degrades gracefully without creds', async () => {
    const fcm = fcmMod.createFcmPushService({
      projectId: 'rhive-quantum-quoter',
      getAccessToken: async () => 'mock_oauth2_fcm_token',
      fetchImpl: async (_url, opts) => {
        const parsed = JSON.parse(opts.body);
        if (parsed.message.token === 'stale_token_99') {
          return makeMockResponse({
            ok: false,
            status: 404,
            jsonData: { error: { status: 'NOT_FOUND', message: 'Requested entity was not found.' } }
          });
        }
        return makeMockResponse({ ok: true, status: 200, jsonData: { name: 'projects/rhive-quantum-quoter/messages/ok' } });
      },
      logger: { warn: () => {}, log: () => {} }
    });

    const res = await fcm.sendWidgetSyncPush({
      fcmTokens: ['active_pixel_1', 'stale_token_99', 'active_pixel_1'],
      payload: { event: 'presence_changed', presenceMode: 'ring_me', pendingApprovals: 3 }
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.deliveredCount, 1);
    assert.strictEqual(res.failedCount, 1);
    assert.deepStrictEqual(res.staleTokens, ['stale_token_99']);

    // Graceful degradation without credentials locally
    const warnings = [];
    const degradedFcm = fcmMod.createFcmPushService({
      env: {},
      logger: { warn: msg => warnings.push(msg), log: () => {} }
    });
    const degradedRes = await degradedFcm.sendVoipCallPush({
      fcmToken: 'local_dev_token',
      callData: { callSid: 'CA_LOCAL' }
    });
    assert.strictEqual(degradedRes.success, false);
    assert.strictEqual(degradedRes.degraded, true);
    assert(warnings.length >= 1, 'Must emit structured warning log when FCM creds absent');
    const parsedLog = JSON.parse(warnings[0]);
    assert.strictEqual(parsedLog.event, 'fcm_credentials_not_configured');
  });

  // --------------------------------------------------------------------------
  // SUITE 4: ZERO-TAX AUDIO RECORDER (WAV/PCM + DRIVE + FIRESTORE + UPLOAD API)
  // --------------------------------------------------------------------------
  console.log('\n[4] Zero-Tax Audio Recorder (Bidirectional WAV/PCM + Drive Archival)');

  await test('ZeroTaxCallRecorder mixes live inbound mu-law 8kHz + outbound PCM16 24kHz into valid dual-track stereo WAV', async () => {
    const rec = recorderMod.createCallRecorder({
      callSid: 'CA_WAV_DUAL_01',
      callerPhone: '+18015552222',
      sampleRate: 8000,
      channels: 2
    });

    // 0.25s inbound caller tone (440 Hz G.711 mu-law 8kHz -> 2000 samples)
    const inboundMuLaw = generateSineMuLawBuffer(8000, 0.25, 440, 18000);
    rec.appendInboundMuLaw(inboundMuLaw.toString('base64'));

    // 0.25s outbound Honey tone (880 Hz Linear PCM16 24kHz -> resampled to 2000 samples @ 8kHz)
    const outboundPcm24k = generateSinePcm16Buffer(24000, 0.25, 880, 15000);
    rec.appendOutboundPcm16(outboundPcm24k, 24000);

    const wav = rec.buildWavBuffer({ channels: 2 });
    assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF');
    assert.strictEqual(wav.toString('ascii', 8, 12), 'WAVE');
    assert.strictEqual(wav.toString('ascii', 12, 16), 'fmt ');
    assert.strictEqual(wav.readUInt16LE(20), 1, 'AudioFormat must be 1 (PCM)');
    assert.strictEqual(wav.readUInt16LE(22), 2, 'Dual-track NumChannels must be 2');
    assert.strictEqual(wav.readUInt32LE(24), 8000, 'SampleRate must be 8000 Hz');
    assert.strictEqual(wav.readUInt16LE(34), 16, 'BitsPerSample must be 16');
    assert.strictEqual(wav.toString('ascii', 36, 40), 'data');

    const expectedDataBytes = 2000 * 2 * 2; // 2000 frames * 2 channels * 2 bytes/sample = 8000 bytes
    assert.strictEqual(wav.readUInt32LE(40), expectedDataBytes);
    assert.strictEqual(wav.length, 44 + expectedDataBytes);
    assert.strictEqual(wav.readUInt32LE(4), 36 + expectedDataBytes);

    // Verify non-silent audio energy on BOTH Left (inbound) and Right (outbound) channels
    let leftPeak = 0;
    let rightPeak = 0;
    for (let i = 0; i < 2000; i++) {
      leftPeak = Math.max(leftPeak, Math.abs(wav.readInt16LE(44 + i * 4)));
      rightPeak = Math.max(rightPeak, Math.abs(wav.readInt16LE(44 + i * 4 + 2)));
    }
    assert(leftPeak > 10000, `Left inbound channel should carry strong signal (peak=${leftPeak})`);
    assert(rightPeak > 10000, `Right outbound channel should carry strong signal (peak=${rightPeak})`);

    // Also verify mono mixed WAV mode (channels = 1)
    const monoWav = rec.buildWavBuffer({ channels: 1 });
    assert.strictEqual(monoWav.readUInt16LE(22), 1);
    assert.strictEqual(monoWav.length, 44 + 2000 * 2);
  });

  await test('finalizeAndArchive() uploads to Google Drive TWILIO_DRIVE_FOLDER_ID & patches telephony_calls/{callSid}.recordingDriveUrl ($0.0000 Twilio fee)', async () => {
    const mockDrive = createMockDrive();
    const mockFs = createMockFirestore();

    const rec = recorderMod.createCallRecorder({
      callSid: 'CA_ARCHIVE_99',
      callerPhone: '+18015553333',
      sampleRate: 8000,
      channels: 2,
      driveClient: mockDrive,
      firestore: mockFs,
      // Simulate container without ffmpeg -> automatic WAV fallback
      transcodeImpl: async () => ({ ok: false, reason: 'ffmpeg_not_installed' })
    });

    rec.appendFrame({ track: 'inbound', encoding: 'mulaw', payload: generateSineMuLawBuffer(8000, 0.2, 440) });
    rec.appendFrame({ track: 'outbound', encoding: 'mulaw', payload: generateSineMuLawBuffer(8000, 0.2, 660) });

    const res = await rec.finalizeAndArchive({ preferMp3: true });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.format, 'wav');
    assert.strictEqual(res.twilioCostUsd, 0);
    assert(res.recordingDriveUrl.includes('https://drive.google.com/file/d/'));

    // Verify Drive phone folder was created inside TWILIO_DRIVE_FOLDER_ID
    assert.strictEqual(mockDrive.createdFolders.length, 1);
    assert.strictEqual(mockDrive.createdFolders[0].parents[0], '12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3');
    assert.strictEqual(mockDrive.createdFolders[0].name, '+18015553333');
    assert.strictEqual(mockDrive.uploadedFiles.length, 1);
    assert.strictEqual(mockDrive.uploadedFiles[0].buffer.toString('ascii', 0, 4), 'RIFF');

    // Verify Firestore telephony_calls/{callSid}.recordingDriveUrl updated with isDeleted: false
    const callDoc = mockFs.getDoc('telephony_calls', 'CA_ARCHIVE_99');
    assert(callDoc, 'telephony_calls/{callSid} must exist');
    assert.strictEqual(callDoc.recordingDriveUrl, res.recordingDriveUrl);
    assert.strictEqual(callDoc.twilioRecordingFeeUsd, 0);
    assert.strictEqual(callDoc.isDeleted, false);
  });

  await test('POST /api/v2/recordings/upload handler stores client WebRTC/Android blob in Drive & Firestore', async () => {
    const mockDrive = createMockDrive();
    const mockFs = createMockFirestore();
    const router = recorderMod.createRecordingsRouter({
      driveClient: mockDrive,
      firestore: mockFs
    });

    let capturedStatus = null;
    let capturedBody = null;
    const fakeReq = {
      headers: {},
      query: {},
      body: {
        callSid: 'CA_WEBRTC_CLIENT_55',
        callerPhone: '+18015554444',
        audioBase64: Buffer.from('OggS_mock_webrtc_opus_stream_data').toString('base64'),
        mimeType: 'audio/ogg',
        durationSec: 42.5,
        source: 'pixel_android_recorder'
      }
    };
    const fakeRes = {
      status(code) {
        capturedStatus = code;
        return {
          json(body) {
            capturedBody = body;
            return body;
          }
        };
      }
    };

    await router.uploadHandler(fakeReq, fakeRes);
    assert.strictEqual(capturedStatus, 200);
    assert.strictEqual(capturedBody.success, true);
    assert.strictEqual(capturedBody.twilioCostUsd, 0);
    assert.strictEqual(capturedBody.format, 'ogg');
    assert(capturedBody.recordingDriveUrl.includes('drive.google.com'));

    const callDoc = mockFs.getDoc('telephony_calls', 'CA_WEBRTC_CLIENT_55');
    assert.strictEqual(callDoc.recordingDriveUrl, capturedBody.recordingDriveUrl);
    assert.strictEqual(callDoc.recordingSource, 'pixel_android_recorder');
    assert.strictEqual(callDoc.isDeleted, false);
  });

  // --------------------------------------------------------------------------
  // SUITE 5: ZERO-TAX HYBRID VOICE & TWIML ROUTER
  // --------------------------------------------------------------------------
  console.log('\n[5] Zero-Tax Hybrid Voice & TwiML Router');

  await test('hybrid_sim_ring + presenceMode="ring_me" uses PLAIN <Dial> (ZERO record=, ZERO <Conference>) ringing Pixel + Chrome with 15s Honey rollover', async () => {
    const decision = await hybridMod.resolveInboundRoute({
      to: '+18014491451',
      from: '+18015557777',
      callSid: 'CA_HYBRID_01',
      didConfig: {
        e164: '+18014491451',
        routingPolicy: 'hybrid_sim_ring',
        ringUserUids: ['uid_michael'],
        ringTimeoutSec: 15,
        failoverCellE164: '+18019998888'
      },
      users: [
        {
          uid: 'uid_michael',
          presenceMode: 'ring_me',
          clientIdentities: ['client:pixel_michael', 'client:chrome_michael']
        }
      ],
      isVip: false,
      enableCellFailover: false
    });

    assert.strictEqual(decision.mode, 'hybrid_sim_ring');
    assert.strictEqual(decision.usedConference, false);
    assert.strictEqual(decision.twilioRecordingEnabled, false);
    assert.strictEqual(decision.estimatedTwilioAddonCostPerMin, 0);
    assert.deepStrictEqual(decision.targetClients, ['pixel_michael', 'chrome_michael']);

    // TwiML strict zero-tax assertions
    assert(decision.twiml.includes('<Dial '), 'Must use plain <Dial>');
    assert(decision.twiml.includes('timeout="15"'), 'Must configure timeout="15"');
    assert(decision.twiml.includes('answerOnBridge="true"'));
    assert(decision.twiml.includes('<Identity>pixel_michael</Identity>'));
    assert(decision.twiml.includes('<Identity>chrome_michael</Identity>'));
    assert(decision.twiml.includes('/api/v2/voice/dial-action'), 'Must wire rollover action callback to Honey AI');
    assert(!decision.twiml.includes('record="record-from-answer"'), 'MUST NOT contain Twilio recording attribute');
    assert(!/\brecord\s*=/i.test(decision.twiml), 'MUST contain ZERO record= attributes');
    assert(!decision.twiml.includes('<Conference'), '1:1 direct call MUST NOT incur <Conference> fee');
    assert(!decision.twiml.includes('<Number'), 'Cell failover MUST NOT ring unless weak-signal failover enabled');
  });

  await test('Weak-signal cellular SIM failover leg adds guarded <Number url="..."> inside plain <Dial> without carrier voicemail pickup', async () => {
    const decision = await hybridMod.resolveInboundRoute({
      to: '+18014491451',
      from: '+18015557777',
      callSid: 'CA_FAILOVER_01',
      didConfig: {
        e164: '+18014491451',
        routingPolicy: 'hybrid_sim_ring',
        ringUserUids: ['uid_michael'],
        ringTimeoutSec: 15,
        failoverCellE164: '+18019998888'
      },
      users: [{ uid: 'uid_michael', presenceMode: 'ring_me', twilioIdentity: 'client:michael_uid' }],
      isVip: false,
      enableCellFailover: true
    });

    assert.strictEqual(decision.failoverCellE164, '+18019998888');
    assert(decision.twiml.includes('<Number url="https://'));
    assert(decision.twiml.includes('/api/v2/voice/cell-failover-screen'));
    assert(decision.twiml.includes('>'+ '+18019998888' +'</Number>'));
    assert(!/\brecord\s*=/i.test(decision.twiml));
    assert(!decision.twiml.includes('<Conference'));
  });

  await test('Presence modes (honey_shield / dnd) & VIP bypass route accurately with ZERO recording tax', async () => {
    // 1. honey_shield + non-VIP -> Honey AI
    const shielded = await hybridMod.resolveInboundRoute({
      to: '+18014491451',
      from: '+18015550001',
      callSid: 'CA_SHIELD_01',
      didConfig: { routingPolicy: 'hybrid_sim_ring', ringUserUids: ['uid_m'], ringTimeoutSec: 15 },
      users: [{ uid: 'uid_m', presenceMode: 'honey_shield', twilioIdentity: 'client:michael' }],
      isVip: false
    });
    assert.strictEqual(shielded.mode, 'honey_ai');
    assert(shielded.twiml.includes('<Connect>') && shielded.twiml.includes('<Stream '));
    assert(!/\brecord\s*=/i.test(shielded.twiml));

    // 2. honey_shield + VIP caller -> VIP bypasses directly to plain <Dial>
    const vipBypass = await hybridMod.resolveInboundRoute({
      to: '+18398676637',
      from: '+13852598179',
      callSid: 'CA_VIP_01',
      didConfig: { routingPolicy: 'honey_first', ringUserUids: ['uid_k'], ringTimeoutSec: 15, vipBypassEnabled: true },
      users: [{ uid: 'uid_k', presenceMode: 'honey_shield', twilioIdentity: 'client:kara' }],
      isVip: true,
      vipInfo: { accountName: 'UNPHC' }
    });
    assert.strictEqual(vipBypass.mode, 'vip_direct_ring');
    assert(vipBypass.twiml.includes('<Dial ') && vipBypass.twiml.includes('<Identity>kara</Identity>'));
    assert(!vipBypass.twiml.includes('<Conference'));
    assert(!/\brecord\s*=/i.test(vipBypass.twiml));

    // 3. DND -> ALWAYS rolls straight to Honey AI (even for VIP AND even with enableCellFailover: true!)
    const dndRoute = await hybridMod.resolveInboundRoute({
      to: '+18014491451',
      from: '+13852598179',
      callSid: 'CA_DND_01',
      didConfig: {
        routingPolicy: 'hybrid_sim_ring',
        ringUserUids: ['uid_m'],
        ringTimeoutSec: 15,
        failoverCellE164: '+18019998888',
        vipBypassEnabled: true
      },
      users: [{ uid: 'uid_m', presenceMode: 'dnd', twilioIdentity: 'client:michael' }],
      isVip: true,
      enableCellFailover: true
    });
    assert.strictEqual(dndRoute.mode, 'honey_ai', 'DND + VIP + cell failover MUST route straight to Honey AI');
    assert.strictEqual(dndRoute.failoverCellE164, null, 'DND user MUST NEVER be bypassed by cellular failover');
    assert(dndRoute.twiml.includes('<Connect>'));
    assert(!dndRoute.twiml.includes('<Dial'), 'DND MUST NOT emit <Dial>');
    assert(!dndRoute.twiml.includes('<Number'), 'DND MUST NOT emit failover <Number>');
  });

  await test('Dial rollover callback rolls no-answer/busy into Honey AI (never voicemail) & outbound 1:1 uses plain <Dial>', async () => {
    const noAnswerTwiml = hybridMod.generateDialActionRolloverTwiml({
      dialCallStatus: 'no-answer',
      caller: '+18015551111',
      called: '+18014491451',
      callSid: 'CA_ROLL_01'
    });
    assert(noAnswerTwiml.includes('<Connect>') && noAnswerTwiml.includes('/media-stream'));
    assert(!/\brecord\s*=/i.test(noAnswerTwiml));

    const completedTwiml = hybridMod.generateDialActionRolloverTwiml({
      dialCallStatus: 'completed',
      callSid: 'CA_ROLL_02'
    });
    assert(completedTwiml.includes('<Hangup/>'));
    assert(!completedTwiml.includes('<Connect>'));

    const outboundTwiml = hybridMod.generateOutboundDialTwiml({
      to: '8015556666',
      callerId: '8014491451',
      actionUrl: 'https://rhive.example/twiml/outbound-complete'
    });
    assert(outboundTwiml.includes('<Dial '));
    assert(outboundTwiml.includes('<Number>+18015556666</Number>'));
    assert(!outboundTwiml.includes('<Conference'));
    assert(!/\brecord\s*=/i.test(outboundTwiml));
  });

  await test('<Conference beep="false"> is reserved for warm transfers (3s whisper) and 3-way calls — still with ZERO Twilio recording', async () => {
    const warmTransferTwiml = hybridMod.generateWarmTransferTwiml({
      conferenceName: 'RHIVE_WARM_CA123',
      role: 'specialist',
      whisperText: 'Greg Wright from UNPHC on line one regarding Dominguez Park.',
      isThreeWay: false
    });
    assert(warmTransferTwiml.includes('<Say voice="Google.en-US-Neural2-F">Greg Wright from UNPHC'));
    assert(warmTransferTwiml.includes('<Conference beep="false"'));
    assert(warmTransferTwiml.includes('endConferenceOnExit="true"'));
    assert(warmTransferTwiml.includes('>RHIVE_WARM_CA123</Conference>'));
    assert(!/\brecord\s*=/i.test(warmTransferTwiml), 'Warm transfer conference MUST NOT enable Twilio recording');

    const threeWayTwiml = hybridMod.generateThreeWayConferenceTwiml({
      conferenceName: 'RHIVE_3WAY_CA999'
    });
    assert(threeWayTwiml.includes('<Conference beep="false"'));
    assert(threeWayTwiml.includes('endConferenceOnExit="false"'), '3-way conference must keep other two connected on exit');
    assert(!/\brecord\s*=/i.test(threeWayTwiml), '3-way conference MUST NOT enable Twilio recording');
  });

  // --------------------------------------------------------------------------
  // SUITE 6: TWILIO RECORDING PURGE CLI (--dry-run & --execute SAFETY GATE)
  // --------------------------------------------------------------------------
  console.log('\n[6] Twilio Recording Purge CLI (Pagination, Dry-Run & Zero-Data-Loss Gate)');

  await test('CLI arg parser defaults to safe --dry-run and respects --execute', async () => {
    const defArgs = purgeMod.parseCliArgs([]);
    assert.strictEqual(defArgs.dryRun, true);
    assert.strictEqual(defArgs.execute, false);

    const execArgs = purgeMod.parseCliArgs(['--execute', '--limit', '50', '--page-size', '25']);
    assert.strictEqual(execArgs.execute, true);
    assert.strictEqual(execArgs.dryRun, false);
    assert.strictEqual(execArgs.limit, 50);
    assert.strictEqual(execArgs.pageSize, 25);

    // Explicit --dry-run always beats --execute for safety
    const safetyOverride = purgeMod.parseCliArgs(['--execute', '--dry-run']);
    assert.strictEqual(safetyOverride.dryRun, true);
    assert.strictEqual(safetyOverride.execute, false);
  });

  await test('--dry-run paginates all Twilio pages, computes $0.0005/min/mo savings, and performs ZERO uploads or DELETEs', async () => {
    const mockDrive = createMockDrive({
      existingFiles: [
        {
          id: 'drive_existing_1',
          name: 'Recording_+18015550001_CA_01_RE_01.mp3',
          mimeType: 'audio/mpeg',
          appProperties: { recordingSid: 'RE_01', callSid: 'CA_01' },
          webViewLink: 'https://drive.google.com/file/d/drive_existing_1/view'
        }
      ]
    });
    const mockFs = createMockFirestore();
    const deleteCalls = [];

    const mockFetch = async (url, opts) => {
      if (opts.method === 'DELETE') {
        deleteCalls.push(url);
        return makeMockResponse({ ok: true, status: 204 });
      }
      if (url.includes('Page=1')) {
        return makeMockResponse({
          ok: true,
          status: 200,
          jsonData: {
            recordings: [
              { sid: 'RE_02', call_sid: 'CA_02', duration: '180', date_created: '2026-01-10T10:00:00Z' },
              { sid: 'RE_03', call_sid: 'CA_03', duration: '300', date_created: '2026-01-11T10:00:00Z' }
            ],
            next_page_uri: null
          }
        });
      }
      return makeMockResponse({
        ok: true,
        status: 200,
        jsonData: {
          recordings: [
            { sid: 'RE_01', call_sid: 'CA_01', duration: '120', date_created: '2026-01-09T10:00:00Z' }
          ],
          next_page_uri: '/2010-04-01/Accounts/AC_PURGE/Recordings.json?PageSize=100&Page=1'
        }
      });
    };

    const report = await purgeMod.purgeTwilioRecordings({
      execute: false,
      env: {
        TWILIO_ACCOUNT_SID: 'AC_PURGE',
        TWILIO_API_KEY_SID: 'SK_PURGE',
        TWILIO_API_SECRET: 'SEC_PURGE'
      },
      fetchImpl: mockFetch,
      driveClient: mockDrive,
      firestore: mockFs,
      logger: { log: () => {}, warn: () => {}, error: () => {} }
    });

    assert.strictEqual(report.mode, 'dry-run');
    assert.strictEqual(report.pagesFetched, 2);
    assert.strictEqual(report.totalScanned, 3);
    assert.strictEqual(report.totalStoredMinutes, 10); // (120 + 180 + 300) / 60 = 10 min
    assert.strictEqual(report.estimatedMonthlyStorageCostUsd, 0.005); // 10 * 0.0005
    assert.strictEqual(report.alreadyArchivedCount, 1);
    assert.strictEqual(report.wouldArchiveCount, 2);
    assert.strictEqual(report.wouldDeleteCount, 3);
    assert.strictEqual(report.deletedCount, 0);
    assert.strictEqual(deleteCalls.length, 0, 'Dry-run MUST issue ZERO DELETE requests');
    assert.strictEqual(mockDrive.uploadedFiles.length, 0, 'Dry-run MUST upload ZERO files');
  });

  await test('--execute uploads unarchived MP3s, skips already-archived uploads, deletes ONLY after confirmed Drive backup, and REFUSES delete on backup failure', async () => {
    const mockDrive = createMockDrive({
      existingFiles: [
        {
          id: 'drive_existing_1',
          name: 'Recording_+18015550001_CA_01_RE_01.mp3',
          mimeType: 'audio/mpeg',
          appProperties: { recordingSid: 'RE_01', callSid: 'CA_01' },
          webViewLink: 'https://drive.google.com/file/d/drive_existing_1/view'
        }
      ]
    });
    const mockFs = createMockFirestore({
      telephony_calls: {
        CA_02: { callerPhone: '+18015550002', isDeleted: false },
        CA_03: { callerPhone: '+18015550003', isDeleted: false }
      }
    });
    const deletedSids = [];

    const mockFetch = async (url, opts) => {
      if (opts.method === 'DELETE') {
        const m = url.match(/Recordings\/([^/.]+)\.json/);
        if (m) deletedSids.push(m[1]);
        return makeMockResponse({ ok: true, status: 204 });
      }
      if (url.endsWith('/Recordings/RE_02.mp3')) {
        return makeMockResponse({ ok: true, status: 200, bufferData: Buffer.from('ID3_FAKE_MP3_RE_02') });
      }
      if (url.endsWith('/Recordings/RE_03.mp3')) {
        // Simulate Twilio download failure on RE_03 -> MUST NOT DELETE RE_03!
        return makeMockResponse({ ok: false, status: 500, textData: 'Internal Twilio Error' });
      }
      return makeMockResponse({
        ok: true,
        status: 200,
        jsonData: {
          recordings: [
            { sid: 'RE_01', call_sid: 'CA_01', duration: '120', date_created: '2026-01-09T10:00:00Z' },
            { sid: 'RE_02', call_sid: 'CA_02', duration: '180', date_created: '2026-01-10T10:00:00Z' },
            { sid: 'RE_03', call_sid: 'CA_03', duration: '240', date_created: '2026-01-11T10:00:00Z' }
          ],
          next_page_uri: null
        }
      });
    };

    const report = await purgeMod.purgeTwilioRecordings({
      execute: true,
      env: {
        TWILIO_ACCOUNT_SID: 'AC_PURGE',
        TWILIO_API_KEY_SID: 'SK_PURGE',
        TWILIO_API_SECRET: 'SEC_PURGE'
      },
      fetchImpl: mockFetch,
      driveClient: mockDrive,
      firestore: mockFs,
      logger: { log: () => {}, warn: () => {}, error: () => {} }
    });

    assert.strictEqual(report.mode, 'execute');
    assert.strictEqual(report.alreadyArchivedCount, 1);
    assert.strictEqual(report.archivedCount, 1, 'Only RE_02 should be uploaded to Drive');
    assert.strictEqual(report.deletedCount, 2, 'RE_01 (already backed up) + RE_02 (newly backed up) deleted');
    assert.strictEqual(report.failedBackupCount, 1, 'RE_03 backup failure tracked');
    assert.deepStrictEqual(deletedSids, ['RE_01', 'RE_02'], 'RE_03 MUST NEVER be deleted after backup failure');
    assert.strictEqual(mockDrive.uploadedFiles.length, 1);

    // Verify Firestore updated for RE_02
    const ca02 = mockFs.getDoc('telephony_calls', 'CA_02');
    assert(ca02.recordingDriveUrl.includes('drive.google.com'));
    assert(ca02.twilioRecordingPurgedAt);
    assert.strictEqual(ca02.twilioStorageFeeUsd, 0);
    assert.strictEqual(ca02.isDeleted, false);
  });

  await test('Multi-recording same-callSid safety: 2nd recording on same callSid NEVER matches 1st recording and BOTH upload before DELETE', async () => {
    const mockDrive = createMockDrive({ existingFiles: [] });
    const mockFs = createMockFirestore({
      telephony_calls: {
        CA_MULTI_LEG: { callerPhone: '+18015559000', isDeleted: false }
      }
    });
    const downloadedSids = [];
    const deletedSids = [];

    const mockFetch = async (url, opts) => {
      if (opts.method === 'DELETE') {
        const m = url.match(/Recordings\/([^/.]+)\.json/);
        if (m) deletedSids.push(m[1]);
        return makeMockResponse({ ok: true, status: 204 });
      }
      if (url.endsWith('/Recordings/REaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1.mp3')) {
        downloadedSids.push('REaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1');
        return makeMockResponse({ ok: true, status: 200, bufferData: Buffer.from('ID3_LEG_1_AUDIO') });
      }
      if (url.endsWith('/Recordings/REbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2.mp3')) {
        downloadedSids.push('REbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2');
        return makeMockResponse({ ok: true, status: 200, bufferData: Buffer.from('ID3_LEG_2_AUDIO') });
      }
      return makeMockResponse({
        ok: true,
        status: 200,
        jsonData: {
          recordings: [
            {
              sid: 'REaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
              call_sid: 'CA_MULTI_LEG',
              duration: '90',
              date_created: '2026-02-01T10:00:00Z'
            },
            {
              sid: 'REbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2',
              call_sid: 'CA_MULTI_LEG',
              duration: '150',
              date_created: '2026-02-01T10:02:00Z'
            }
          ],
          next_page_uri: null
        }
      });
    };

    const report = await purgeMod.purgeTwilioRecordings({
      execute: true,
      env: {
        TWILIO_ACCOUNT_SID: 'AC_PURGE',
        TWILIO_API_KEY_SID: 'SK_PURGE',
        TWILIO_API_SECRET: 'SEC_PURGE'
      },
      fetchImpl: mockFetch,
      driveClient: mockDrive,
      firestore: mockFs,
      logger: { log: () => {}, warn: () => {}, error: () => {} }
    });

    assert.strictEqual(report.alreadyArchivedCount, 0, '2nd recording MUST NOT falsely match 1st recording via shared callSid');
    assert.strictEqual(report.archivedCount, 2, 'BOTH recordings on same callSid must be uploaded to Drive');
    assert.strictEqual(report.deletedCount, 2, 'BOTH recordings deleted only after individual Drive upload');
    assert.deepStrictEqual(downloadedSids, [
      'REaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
      'REbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2'
    ]);
    assert.deepStrictEqual(deletedSids, [
      'REaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
      'REbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2'
    ]);
    assert.strictEqual(mockDrive.uploadedFiles.length, 2);

    // Also verify standalone findExistingDriveRecording rejects a file tagged with a different recordingSid even if allowLegacyCallSidMatch=true
    const crossCheck = await purgeMod.findExistingDriveRecording({
      driveClient: mockDrive,
      recordingSid: 'REccccccccccccccccccccccccccccccc3',
      callSid: 'CA_MULTI_LEG',
      allowLegacyCallSidMatch: true
    });
    assert.strictEqual(crossCheck.found, false, 'File tagged with another recordingSid MUST NEVER satisfy a different recordingSid');
  });

  console.log('\n========================================================================');
  console.log(`ALL TESTS PASSED: ${passedTests}/${totalTests} (100% ZERO-TAX COMPLIANCE)`);
  console.log('========================================================================');
}

runAll().catch(err => {
  console.error(`\nTEST SUITE FAILED (${passedTests}/${totalTests} passed):`, err.message);
  process.exit(1);
});
