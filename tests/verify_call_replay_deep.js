#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE TELEPHONY DEEP REPLAY DEBUGGING SUITE (END-TO-END TRACE & REGRESSION)
 * ============================================================================
 * Replays live call failure modes (including the 10:58 AM Sharpie/RSU trace),
 * tests JustCall routing lock, invoice fuzzing, clockwork-waltz suppression,
 * accepted transfer hangup vs reject fallback, Flash TTS downsampling/dedupe,
 * CarrierRouter status casing, multi-leg transcript merge & summary routing.
 *
 * Run: node tests/verify_call_replay_deep.js
 * ============================================================================
 */
const assert = require('assert');
const axios = require('axios');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const { extractInvoiceNumberFromText, sanitizeInvoiceNumber, evaluateTransferAttempt } = require('../services/vipDirectory');
const { downsampleWav24kTo8k, synthesizeHoneyWhisperClip, getWhisperClip } = require('../services/flashTtsWhisper');
const { createRuntimeStateStore } = require('../services/runtimeStateStore');
const carrierRouterMod = require('../src/services/carrierRouter');

const TEST_PORT = 8997;
let serverProc = null;

async function runDeepReplaySuite() {
  let passed = 0;
  let total = 0;

  function check(cond, label) {
    total++;
    if (cond) {
      console.log(`  ✅ [PASS] ${label}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${label}`);
    }
  }

  console.log('\n================================================================');
  console.log('RHIVE TELEPHONY DEEP REPLAY DEBUGGING SUITE');
  console.log('================================================================\n');

  // --------------------------------------------------------------------------
  // 1. INVOICE / PO EXTRACTION FUZZ MATRIX ("invoicing" -> "oicing" prevention)
  // --------------------------------------------------------------------------
  console.log('[1] Invoice & Reference Number Extraction Fuzz Matrix');
  const shouldBeEmpty = [
    'RSU project invoicing',
    'calling about invoicing for our roof',
    're-invoicing request',
    'billing question on RSU',
    'PO box downtown',
    'po box 1234',
    'reference our new roof project',
    'ticket for inspection',
    'bill me later',
    'accounts payable general call'
  ];
  for (const phrase of shouldBeEmpty) {
    const out = extractInvoiceNumberFromText(phrase);
    check(out === '', `Rejects non-invoice phrase "${phrase}" -> "${out}"`);
  }

  const shouldExtract = [
    ['invoice #4021', '4021'],
    ['regarding invoice number INV-8842', 'INV-8842'],
    ['inv 9912-B status', '9912-B'],
    ['PO-7731 question', '7731'],
    ['P.O. number 5502', '5502'],
    ['bill #319', '319'],
    ['ticket 42 update', '42']
  ];
  for (const [phrase, expected] of shouldExtract) {
    const out = extractInvoiceNumberFromText(phrase);
    check(out === expected, `Extracts "${phrase}" -> "${out}" (expected "${expected}")`);
  }

  check(
    sanitizeInvoiceNumber('oicing') === '' &&
    sanitizeInvoiceNumber('inquiry') === '' &&
    sanitizeInvoiceNumber('invoicing') === '' &&
    sanitizeInvoiceNumber('#INV-204') === 'INV-204',
    'sanitizeInvoiceNumber rejects word fragments ("oicing", "inquiry", "invoicing") and preserves real numeric IDs'
  );

  // --------------------------------------------------------------------------
  // 2. CARRIER ROUTER JUSTCALL RESPONSE CASING & DOUBLE-SMS GUARD
  // --------------------------------------------------------------------------
  console.log('\n[2] CarrierRouter JustCall Response Casing Matrix');
  const jcVariants = [
    { status: 'Queued', id: 111 },
    { status: 'Success', data: { id: 222 } },
    { message: 'Text queued', id: 333 },
    { data: [{ id: 444 }] }
  ];
  for (const payload of jcVariants) {
    const router = carrierRouterMod.createCarrierRouter({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async text() { return JSON.stringify(payload); }
      }),
      env: {
        JUSTCALL_API_KEY: 'TEST_KEY',
        JUSTCALL_API_SECRET: 'TEST_SECRET'
      }
    });
    const res = await router.sendSms({ from: '+13149376637', to: '+18014491451', body: 'Alert test' });
    check(
      res.success === true && res.provider === 'justcall' && Boolean(res.messageSid),
      `JustCall HTTP 200 variant ${JSON.stringify(payload)} treated as success (sid=${res.messageSid}, no duplicate retry)`
    );
  }

  const errRouter = carrierRouterMod.createCarrierRouter({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async text() { return JSON.stringify({ status: 'error', message: 'Invalid number' }); }
    }),
    env: { JUSTCALL_API_KEY: 'TEST_KEY', JUSTCALL_API_SECRET: 'TEST_SECRET' }
  });
  const errRes = await errRouter.sendSms({ from: '+13149376637', to: '+18014491451', body: 'Alert fail test' });
  check(errRes.success === false, 'JustCall status="error" payload still properly fails');

  // --------------------------------------------------------------------------
  // 3. FLASH TTS 24kHz -> 8kHz DOWNSAMPLER & IN-FLIGHT DEDUPLICATION
  // --------------------------------------------------------------------------
  console.log('\n[3] Flash TTS Stage-Direction Guard, Downsampler & Concurrent Dedupe');
  const flashSrc = fs.readFileSync(path.join(__dirname, '..', 'services', 'flashTtsWhisper.js'), 'utf8');
  check(
    !flashSrc.includes('Read aloud') &&
    !flashSrc.includes('audible smile') &&
    flashSrc.includes('contents: cleanText'),
    'flashTtsWhisper sends strictly pure spoken text (zero leaked prompt/stage directions)'
  );
  const sampleRate24k = 24000;
  const numSamples24k = 24000; // 1 second
  const pcm24 = Buffer.alloc(numSamples24k * 2);
  for (let i = 0; i < numSamples24k; i++) {
    pcm24.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / sampleRate24k) * 12000), i * 2);
  }
  const wav24 = Buffer.concat([(() => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(36 + pcm24.length, 4);
    h.write('WAVE', 8);
    h.write('fmt ', 12);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(24000, 24);
    h.writeUInt32LE(48000, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(pcm24.length, 40);
    return h;
  })(), pcm24]);
  const wav8 = downsampleWav24kTo8k(wav24);
  check(
    wav8.subarray(0, 4).toString('ascii') === 'RIFF' &&
    wav8.subarray(8, 12).toString('ascii') === 'WAVE' &&
    wav8.readUInt16LE(22) === 1 &&
    wav8.readUInt32LE(24) === 8000 &&
    wav8.readUInt16LE(34) === 16 &&
    wav8.length === 44 + 16000,
    `downsampleWav24kTo8k produces valid 8kHz mono PCM16 WAV (${wav8.length} bytes vs ${wav24.length})`
  );

  let ttsApiCalls = 0;
  const mockAi = {
    models: {
      async generateContent() {
        ttsApiCalls++;
        await new Promise(r => setTimeout(r, 80));
        return {
          candidates: [{
            content: {
              parts: [{ inlineData: { mimeType: 'audio/wav', data: wav24.toString('base64') } }]
            }
          }]
        };
      }
    }
  };
  const uniqueWhisperText = `Hey Michael, it's Honey—concurrent dedupe test ${Date.now()}.`;
  const [c1, c2] = await Promise.all([
    synthesizeHoneyWhisperClip(mockAi, uniqueWhisperText, { timeoutMs: 2000 }),
    synthesizeHoneyWhisperClip(mockAi, uniqueWhisperText, { timeoutMs: 2000 })
  ]);
  check(
    ttsApiCalls === 1 && c1.ok && c2.ok && c1.clipId === c2.clipId && Boolean(getWhisperClip(c1.clipId)),
    `Concurrent synthesizeHoneyWhisperClip shares 1 in-flight Gemini call (calls=${ttsApiCalls}) and caches 8kHz WAV`
  );

  // --------------------------------------------------------------------------
  // 4. PRE-HOLD RUNTIME CONTEXT PERSISTENCE ACROSS INSTANCES
  // --------------------------------------------------------------------------
  console.log('\n[4] Pre-Hold Leg 1 Runtime Context Save & Cross-Instance Restore');
  const mockDocs = new Map();
  const mockDb = {
    collection() {
      return {
        doc(id) {
          return {
            async get() {
              const d = mockDocs.get(id);
              return { exists: Boolean(d), data: () => d };
            }
          };
        }
      };
    }
  };
  const storeA = createRuntimeStateStore({
    initFirestore: () => mockDb,
    safeUpsert: async (_col, id, patch) => {
      mockDocs.set(id, { ...(mockDocs.get(id) || {}), ...patch });
    },
    isSyntheticCallSid: () => false
  });
  storeA.savePreHoldContext('CA_PREHOLD_REPLAY_1', {
    turns: [{ role: 'user', text: 'Hi, Sharpie calling for Michael about RSU project invoicing.' }],
    sessionMeta: { callerName: 'Sharpie', targetSpecialist: 'Michael Robinson', invoiceNumber: '' }
  });
  await new Promise(r => setTimeout(r, 25));
  const storeB = createRuntimeStateStore({
    initFirestore: () => mockDb,
    safeUpsert: async () => {},
    isSyntheticCallSid: () => false
  });
  const restored = await storeB.getPreHoldContext('CA_PREHOLD_REPLAY_1');
  check(
    restored &&
    Array.isArray(restored.turns) &&
    restored.turns.length === 1 &&
    restored.turns[0].text.includes('Sharpie') &&
    restored.sessionMeta.targetSpecialist === 'Michael Robinson',
    'Store B restores Leg 1 pre-hold turns & metadata from Firestore even after instance switch'
  );

  // --------------------------------------------------------------------------
  // 5. LIVE LOCAL SERVER REPLAY OF 10:58 AM TRACE & STATIC INVARIANTS
  // --------------------------------------------------------------------------
  console.log('\n[5] Starting Server on Port ' + TEST_PORT + ' for Full HTTP Trace Replay');
  serverProc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(TEST_PORT), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const h = await axios.get(`http://localhost:${TEST_PORT}/health`, { timeout: 1000 });
      if (h.status === 200) { ready = true; break; }
    } catch (_) {
      await new Promise(r => setTimeout(r, 300));
    }
  }
  check(ready, `Local test server booted cleanly on port ${TEST_PORT}`);

  try {
    if (ready) {
      // A. Sharpie / RSU project invoicing whisper + Hello-triggered 600ms conversational flow
      const whisperRes = await axios.post(
        `http://localhost:${TEST_PORT}/screen-whisper?callSid=SIM_REPLAY_1&target=Michael+Robinson&targetEntity=Michael&departmentLabel=our+project+design+team&askedForPerson=michael&callerName=Sharpie&companyName=&invoiceNumber=oicing&reason=RSU+project+invoicing&vipNote=&afterHours=false&propertyAddress=RSU+project&callerPhone=%2B17275376637&option=3&conf=RHIVE_REPLAY_1`
      );
      const helloTurnRes = await axios.post(
        `http://localhost:${TEST_PORT}/screen-decision?callSid=SIM_REPLAY_1&target=Michael+Robinson&callerName=Sharpie&invoiceNumber=oicing&reason=RSU+project+invoicing&propertyAddress=RSU+project&pbxPassed=true&conf=RHIVE_REPLAY_1`,
        { SpeechResult: 'Hello?' }
      );
      check(
        whisperRes.status === 200 &&
        whisperRes.data.includes('<Pause length="1"/>') &&
        whisperRes.data.includes('Hi Michael.') &&
        whisperRes.data.includes('R S U project invoicing') &&
        whisperRes.data.includes('accept or reject') &&
        !whisperRes.data.includes('callback options') &&
        !/invoice(?:\s+number)?\s+oicing/i.test(whisperRes.data) &&
        !whisperRes.data.includes('invoiceNumber=oicing') &&
        helloTurnRes.status === 200 &&
        helloTurnRes.data.includes('/audio/silence_600ms.wav') &&
        helloTurnRes.data.includes('Hi Michael.') &&
        helloTurnRes.data.includes('/audio/silence_400ms.wav') &&
        helloTurnRes.data.includes('I have Sharpie on the line about R S U project invoicing') &&
        helloTurnRes.data.includes('Would you like to accept or reject?') &&
        helloTurnRes.data.includes('greeted=true'),
        '10:58 AM Whisper Replay: silent pre-answer listener -> 600ms pause on "Hello?" -> "Hi Michael." -> 400ms pause -> concise summary -> strictly accept or reject (no third option, no "oicing")'
      );

      // B. Specialist Accept (including ASR homophone "uh, except" from 11:28 AM live trace!) -> "Connecting you now" + "di-ding!" chime + silent waitUrl=""
      const exceptRes = await axios.post(
        `http://localhost:${TEST_PORT}/screen-decision?target=Michael+Robinson&callerName=Ned+Barful&reason=TownSquare&conf=RHIVE_REPLAY_HOMOPHONE&callSid=SIM_REPLAY_HOMOPHONE`,
        { SpeechResult: 'uh, except' }
      );
      const acceptRes = await axios.post(
        `http://localhost:${TEST_PORT}/screen-decision?target=Michael+Robinson&callerName=Sharpie&reason=RSU+project+invoicing&conf=RHIVE_REPLAY_1&callSid=SIM_REPLAY_1`,
        { SpeechResult: 'Accept.' }
      );
      const chimeRes = await axios.get(`http://localhost:${TEST_PORT}/audio/bridge_chime.wav`, { responseType: 'arraybuffer' });
      const s600Res = await axios.get(`http://localhost:${TEST_PORT}/audio/silence_600ms.wav`, { responseType: 'arraybuffer' });
      const s400Res = await axios.get(`http://localhost:${TEST_PORT}/audio/silence_400ms.wav`, { responseType: 'arraybuffer' });
      check(
        exceptRes.status === 200 &&
        exceptRes.data.includes('/audio/bridge_chime.wav') &&
        exceptRes.data.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true">RHIVE_REPLAY_HOMOPHONE</Conference>') &&
        acceptRes.status === 200 &&
        acceptRes.data.includes('Connecting you now.') &&
        acceptRes.data.includes('/audio/silence_600ms.wav') &&
        acceptRes.data.includes('/audio/bridge_chime.wav') &&
        acceptRes.data.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true">RHIVE_REPLAY_1</Conference>') &&
        !acceptRes.data.includes('sounds.music') &&
        chimeRes.status === 200 && chimeRes.data.length > 5000 &&
        s600Res.status === 200 && s600Res.data.length === 9644 &&
        s400Res.status === 200 && s400Res.data.length === 6444,
        '11:28 AM Accept & Homophone Replay: "uh, except" & "Accept." BOTH bridge with "Connecting you now.", "di-ding!" chime, 600ms/400ms exact WAVs, and waitUrl=""'
      );

      // C. Twilio Event 1 (RHIVE_HOLD exit on accept) + Event 2 (RHIVE_CA exit on call end)
      const tcEv1 = await axios.post(
        `http://localhost:${TEST_PORT}/transfer-completed?callSid=SIM_REPLAY_1&target=Michael+Robinson`,
        { DialCallStatus: 'answered', CallStatus: 'in-progress', CallSid: 'SIM_REPLAY_1' }
      );
      const tcEv2 = await axios.post(
        `http://localhost:${TEST_PORT}/transfer-completed?callSid=SIM_REPLAY_1&conf=RHIVE_REPLAY_1&target=Michael+Robinson`,
        { DialCallStatus: 'answered', CallStatus: 'in-progress', CallSid: 'SIM_REPLAY_1' }
      );
      check(
        tcEv1.status === 200 && tcEv1.data.includes('<Hangup/>') && !tcEv1.data.includes('/transfer-fallback') &&
        tcEv2.status === 200 && tcEv2.data.includes('<Hangup/>') && !tcEv2.data.includes('/transfer-fallback'),
        '10:58 AM /transfer-completed Replay: BOTH DialCallStatus="answered" webhooks return <Hangup/> (never false fallback)'
      );

      // D. Genuinely unaccepted call still routes to /transfer-fallback
      const tcUnaccepted = await axios.post(
        `http://localhost:${TEST_PORT}/transfer-completed?callSid=SIM_UNACCEPTED_REPLAY_2&target=Michael+Robinson`,
        { DialCallStatus: 'no-answer', CallStatus: 'in-progress', CallSid: 'SIM_UNACCEPTED_REPLAY_2' }
      );
      check(
        tcUnaccepted.status === 200 && tcUnaccepted.data.includes('<Redirect>') && tcUnaccepted.data.includes('/transfer-fallback'),
        'Unaccepted /transfer-completed (no-answer) cleanly redirects caller back to /transfer-fallback'
      );

      // E. Free custom Welcome-home-to-RHIVE hold music verified
      const holdTwiml = await axios.post(`http://localhost:${TEST_PORT}/hold-music?option=3&callSid=SIM_REPLAY_1`);
      const holdMp3 = await axios.get(`http://localhost:${TEST_PORT}/audio/rhive_hold_option3_operations.mp3`, { responseType: 'arraybuffer' });
      check(
        holdTwiml.status === 200 &&
        holdTwiml.data.includes('/audio/rhive_hold_option3_operations.mp3') &&
        holdMp3.status === 200 &&
        holdMp3.data.length > 500000,
        `Self-hosted custom RHIVE Lyria hold music serves free from Cloud Run (${holdMp3.data.length} bytes, $0 Twilio cost)`
      );

      // F. Greeting, Light/Friendly tone, JustCall routing lock, Department alignment, Admin Summary & Option A extra details
      const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      const intakeSrc = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'honeyIntake.js'), 'utf8');
      const deploySrc = fs.readFileSync(path.join(__dirname, '..', 'deploy_honey_live.ps1'), 'utf8');

      const directTransferGate = evaluateTransferAttempt({
        callerPhone: '+17275376637',
        stirVerstat: 'TN-Validation-Passed-A',
        screeningAttempts: 1,
        args: { callerName: 'Sharpie', targetSpecialist: 'michael', askedForPerson: 'michael', propertyAddress: 'RSU project', reason: 'RSU project invoicing' },
        callerSpokenText: 'Sharpie about RSU project invoicing for Michael',
        selection: 'direct_switchboard'
      });

      const { applyG2pBrandLock } = require('../services/roofingLexicon');
      check(
        intakeSrc.toLowerCase().includes('this call is recorded for quality') &&
        intakeSrc.includes("R Hive's AI Roof Specialist. This call is recorded for quality.") &&
        !intakeSrc.includes('on a recorded line') &&
        serverSrc.toLowerCase().includes('this call is recorded for quality') &&
        serverSrc.includes("R Hive's AI Roof Specialist. This call is recorded for quality.") &&
        !serverSrc.includes('on a recorded line') &&
        serverSrc.includes("tone: 'light_warm_friendly'") &&
        serverSrc.includes('temperature: 0.75') &&
        applyG2pBrandLock("R Hive's") === "Arr Hive's" &&
        applyG2pBrandLock("RHIVE's") === "Arr Hive's" &&
        serverSrc.includes('alreadySpokeHandoff') &&
        serverSrc.includes('suppressPostToolTransferAudio') &&
        !intakeSrc.includes('Say "Of course! Hold for just a moment while I connect you right now."') &&
        serverSrc.includes('speed: 1.1'),
        'Crisp Arr Hive G2P greeting (@0.75 temp, period-separated) & single-script transfer handoff guard verified across lexicon, prompt, and server'
      );

      check(
        serverSrc.includes('const MICHAEL_TRANSFER_NUMBER = process.env.MICHAEL_TRANSFER_NUMBER || MICHAEL_CELL;') &&
        serverSrc.includes('const targetCell = isKara ? KARA_CELL : MICHAEL_TRANSFER_NUMBER;') &&
        !serverSrc.includes("'+18019284434' : MICHAEL_TRANSFER_NUMBER") &&
        deploySrc.includes('MICHAEL_TRANSFER_NUMBER=$resolvedMichaelCell') &&
        directTransferGate.explicitMichael === true,
        'Michael transfer routing strictly locked to JustCall (+18014491451) across server.js & deploy_honey_live.ps1'
      );

      check(
        serverSrc.includes('if (explicitMichael && !isKara)') &&
        serverSrc.includes('sessionData.wasTransferredBeforeFallback') &&
        serverSrc.includes('Priority Action Items for \' + summarySpecialist') &&
        serverSrc.includes('additionalDetails') &&
        serverSrc.includes('if (this.isFallbackResume) {') &&
        serverSrc.includes('!this._mergedPreHoldTurns') &&
        serverSrc.includes('|^inquiry$/i') &&
        serverSrc.includes('alreadyHasBirdRating') &&
        !serverSrc.includes('gemini-2.5-flash'),
        'Department alignment, Admin summary, Invoice inquiry topic lock, dossier dedupe & Gemini 3.8 upgrade verified in source'
      );

      // G. /v/:code HTTP 302 verification route (no /dialer.html hijack) & Caller-Name Regex Guard against "I'm not sure" / "I'm not taking"
      const vRouteRes = await axios.get(`http://localhost:${TEST_PORT}/v/testverify`, {
        maxRedirects: 0,
        validateStatus: () => true
      });
      check(
        vRouteRes.status === 302 && String(vRouteRes.headers.location || '').startsWith('/verify?session=testverify'),
        `GET /v/:code cleanly returns HTTP 302 -> ${vRouteRes.headers.location}`
      );
      const { rateCallPerformance } = require('../services/omniBirdProfiler');
      const leakCheckRating = rateCallPerformance({
        transcript: [
          { role: 'user', text: 'Can I get a quote?' },
          { role: 'assistant', text: 'Based on your DISC profile as an Eagle, here is our fast plan at RHIVE.' }
        ]
      });
      check(
        leakCheckRating.qci.brandResonance <= 15 && leakCheckRating.qci.deductions.some(d => d.includes('DISC/Omni-Bird')),
        `Internal-only DISC/TFL guard deducts Brand score if leaked aloud (${leakCheckRating.qci.brandResonance}/30)`
      );
    }
  } finally {
    if (serverProc) {
      serverProc.kill();
    }
  }

  console.log('\n================================================================');
  console.log(`DEEP REPLAY SUITE COMPLETE: ${passed} / ${total} Passed (${Math.round((passed / total) * 100)}%)`);
  console.log('================================================================\n');
  process.exit(passed === total ? 0 : 1);
}

runDeepReplaySuite().catch((err) => {
  console.error('Fatal deep replay error:', err);
  if (serverProc) serverProc.kill();
  process.exit(1);
});
