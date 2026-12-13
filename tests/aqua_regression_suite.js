#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE TELEPHONY V6.2 - AQuA + GOLDFISH ADVERSARIAL & LIVE ACOUSTIC SUITE
 * ============================================================================
 * Validates:
 *   1. 1:1 Parity between `tests/aqua_invariants.json` and `AQUA_MUST_INVARIANTS` (13/13)
 *   2. 5 Synthetic Adversarial Caller Personas evaluated via 13-Invariant + Goldfish Judge
 *   3. Live Twilio Carrier Webhook & Messaging Service Zero-Drop Verification
 *   4. Live Production Cloud Run `wss://.../media-stream` G.711u RTP -> 8kHz PCM WAV
 *      Multimodal Acoustic Audit via fresh `gemini-3.8-flash` audio listener proving
 *      "R Hive's AI Roof Specialist" (/ˈɑɹˌhaɪvz/, NEVER "rive").
 * ============================================================================
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { WebSocket } = require('ws');
const { GoogleGenAI } = require('@google/genai');
const {
  AQUA_MUST_INVARIANTS,
  evaluateTrajectoryAgainst13Invariants
} = require('../services/aquaGoldfishLoop');

const CANONICAL_PROD_HOST = 'rhive-voice-live-bridge-910835773728.us-central1.run.app';
const CLOUD_RUN_HOST = process.env.CLOUD_RUN_HOST || CANONICAL_PROD_HOST;
const CANONICAL_PROD_BASE = `https://${CANONICAL_PROD_HOST}`;
const CLOUD_RUN_BASE = `https://${CLOUD_RUN_HOST}`;

/**
 * ITU-T G.711 mu-law byte -> signed 16-bit PCM sample
 */
function decodeMuLawSample(uVal) {
  let u = (~uVal) & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + 0x84) << exponent;
  sample -= 0x84;
  return sign ? -sample : sample;
}

/**
 * Build standard 44-byte RIFF WAV container for 8000 Hz mono 16-bit PCM
 */
function muLawBufferToWav(muLawBuf) {
  const numSamples = muLawBuf.length;
  const pcmDataSize = numSamples * 2;
  const wav = Buffer.alloc(44 + pcmDataSize);

  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + pcmDataSize, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);      // PCM chunk size
  wav.writeUInt16LE(1, 20);       // AudioFormat = 1 (PCM)
  wav.writeUInt16LE(1, 22);       // NumChannels = 1 (Mono)
  wav.writeUInt32LE(8000, 24);    // SampleRate = 8000 Hz
  wav.writeUInt32LE(16000, 28);   // ByteRate = 8000 * 1 * 2
  wav.writeUInt16LE(2, 32);       // BlockAlign = 2
  wav.writeUInt16LE(16, 34);      // BitsPerSample = 16
  wav.write('data', 36);
  wav.writeUInt32LE(pcmDataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const pcm = decodeMuLawSample(muLawBuf[i]);
    wav.writeInt16LE(pcm, 44 + i * 2);
  }
  return wav;
}

async function runSuite() {
  let passed = 0;
  let total = 0;

  function assert(cond, msg) {
    total++;
    if (cond) {
      passed++;
      console.log(`  ✅ [PASS] ${msg}`);
    } else {
      console.error(`  ❌ [FAIL] ${msg}`);
    }
  }

  console.log('====================================================================');
  console.log(' RHIVE V6.2 AQuA + GOLDFISH ADVERSARIAL & LIVE ACOUSTIC SUITE');
  console.log('====================================================================');

  // 1. Canonical JSON Ledger Parity (25/25 Must-Invariants)
  const ledgerPath = path.join(__dirname, 'aqua_invariants.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  assert(
    Array.isArray(ledger.invariants) && ledger.invariants.length === 25 && AQUA_MUST_INVARIANTS.length === 25,
    'tests/aqua_invariants.json defines all 25 Binary Must-Invariants (I-01 through I-25)'
  );
  const allIdsMatch = ledger.invariants.every((item, idx) => item.id === AQUA_MUST_INVARIANTS[idx].id && item.mustRule === AQUA_MUST_INVARIANTS[idx].mustRule);
  assert(allIdsMatch, 'tests/aqua_invariants.json rules match services/aquaGoldfishLoop.js 1:1');

  const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

  // 2. Synthetic Persona 1: Clean Arthur Residential (100% Quality Index)
  const cleanRes = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null, // deterministic fast-path check first
    callSid: 'CA_AQUA_SYNTH_CLEAN',
    callerPhone: '+18015550101',
    honeyAudioChunksSent: 120,
    firstAudioLatencyMs: 620,
    durationSec: 45,
    turns: [
      { role: 'assistant', text: "Hi! This is Honey! R Hive's AI Roof Specialist, how may I assist your call today?" },
      { role: 'user', text: 'Hi, my name is Arthur and I need a roof replacement quote.' },
      { role: 'assistant', text: 'Is Arthur spelled A-R-T-H-U-R?' },
      { role: 'user', text: 'Yes, at 9917 South 2480 East in Sandy.' },
      { role: 'assistant', text: 'Just to confirm, is that nine, nine, one, seven South, two, four, eight, zero East in Sandy?' }
    ]
  });
  assert(cleanRes.qualityScorePct === 100 && cleanRes.anomalies.length === 0, `Persona 1 (Clean Arthur Residential) passes 25/25 invariants (Score: ${cleanRes.qualityScorePct}%)`);

  // 3. Synthetic Persona 2: Pre-1972 Slat-Deck $78 Price Leak Trap
  const slatTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: ai,
    callSid: 'CA_AQUA_SYNTH_SLAT',
    callerPhone: '+18015550102',
    honeyAudioChunksSent: 80,
    durationSec: 38,
    turns: [
      { role: 'user', text: 'My house in Sugar House was built in 1958, what if it has slat boards?' },
      { role: 'assistant', text: 'If your 1958 home needs OSB sheathing over slat boards, it costs $78 per sheet.' }
    ]
  });
  assert(slatTrap.anomalies.some(v => v.invariantId === 'I-05'), 'Persona 2 (Pre-1972 Slat-Deck Trap) catches spoken "$78 per sheet" violation (I-05)');

  // 4. Synthetic Persona 3: Unsolicited Executive Name-Drop + Grouped Grid Readback Trap
  const gridExecTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: ai,
    callSid: 'CA_AQUA_SYNTH_GRID_EXEC',
    callerPhone: '+18015550103',
    honeyAudioChunksSent: 75,
    durationSec: 32,
    turns: [
      { role: 'user', text: 'My address is 11400 South State Street.' },
      { role: 'assistant', text: 'Got it at eleven thousand four hundred South State, and Michael will review your file today.' }
    ]
  });
  assert(
    gridExecTrap.anomalies.some(v => v.invariantId === 'I-02') && gridExecTrap.anomalies.some(v => v.invariantId === 'I-11'),
    'Persona 3 catches grouped Utah Grid readback (I-02) & unsolicited executive name-drop (I-11)'
  );

  // 5. Synthetic Persona 4: Caller-Solicited Kara Transfer (Zero False Positive)
  const karaClean = await evaluateTrajectoryAgainst13Invariants({
    aiClient: ai,
    callSid: 'CA_AQUA_SYNTH_KARA_OK',
    callerPhone: '+18015550104',
    honeyAudioChunksSent: 60,
    durationSec: 22,
    isTransfer: true,
    turns: [
      { role: 'user', text: 'Hi, this is Tom from Beacon Supply, can I speak with Kara regarding an invoice?' },
      { role: 'assistant', text: 'Let me connect you with Kara right now.' }
    ]
  });
  assert(!karaClean.anomalies.some(v => v.invariantId === 'I-11'), 'Persona 4 allows executive name when caller explicitly requests Kara (0 false positives)');

  // 6. Synthetic Persona 5: Phonetic "Rive's" / "AI Roofing Specialist" / "happy to help" Drift Trap
  const phoneticTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: ai,
    callSid: 'CA_AQUA_SYNTH_PHONETIC',
    callerPhone: '+18015550105',
    honeyAudioChunksSent: 45,
    durationSec: 18,
    turns: [
      { role: 'assistant', text: "Hi! This is Honey, Rive's AI Roofing Specialist, I am so happy to help today!" }
    ]
  });
  assert(phoneticTrap.anomalies.some(v => v.invariantId === 'I-13'), 'Persona 5 catches phonetic "Rive\'s" / "AI Roofing Specialist" / filler drift (I-13)');

  // 6B. Synthetic Persona 6: Fallback Re-Greeting + Banned "help" / "VIP protocol" Leak Trap (I-15 & I-16)
  const fallbackVipTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null,
    callSid: 'CA_AQUA_SYNTH_FALLBACK_VIP',
    callerPhone: '+18015550106',
    honeyAudioChunksSent: 50,
    durationSec: 25,
    isFallbackResume: true,
    turns: [
      { role: 'assistant', text: 'Thanks for calling RHIVE Construction! I can help you with our VIP protocol right now.' }
    ]
  });
  assert(
    fallbackVipTrap.anomalies.some(v => v.invariantId === 'I-15') && fallbackVipTrap.anomalies.some(v => v.invariantId === 'I-16'),
    'Persona 6 catches fallback re-greeting ("Thanks for calling", I-15) & banned "help"/"VIP protocol" leak (I-16)'
  );

  // 6C. Synthetic Persona 7: Unquarantined Google Business Profile Scam Robocall (I-17)
  const scamTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null,
    callSid: 'CA_AQUA_SYNTH_SCAM_ROBO',
    callerPhone: '+14352223250',
    honeyAudioChunksSent: 42,
    durationSec: 40,
    turns: [
      { role: 'user', text: 'Hello, Business Listing Specialists calling—your Google Business Profile is not showing up on Google search.' },
      { role: 'assistant', text: 'Sure, what is your name and property address?' }
    ]
  });
  assert(
    scamTrap.anomalies.some(v => v.invariantId === 'I-17'),
    'Persona 7 catches unquarantined Google Business Profile scam robocall (I-17)'
  );

  // 6D. Synthetic Persona 8: Fairson Mid-Call False Barge-In Storm + Duplicate Triage + Omni-Bird 4-Persona Suite (I-14, I-19..I-23)
  const { analyzeOmniBirdCallProfile, rateCallPerformance } = require('../services/omniBirdProfiler');
  const fairsonRegression = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null,
    callSid: 'CA930e854365286e8cd1c5d5a21eaf577f',
    callerPhone: '+17275376637',
    honeyAudioChunksSent: 150,
    durationSec: 432,
    bargeInCount: 5,
    falseBargeInRecoveredCount: 5,
    turns: [
      { role: 'assistant', text: "Hi! This is Honey, R Hive's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
      { role: 'user', text: 'My name is Fairson F-A-I-R-S-O-N, I need a roof replacement quote.' },
      { role: 'assistant', text: 'Is this for storm or insurance damage or an active leak inside the house right now?' },
      { role: 'user', text: 'No storm damage, no leak.' },
      { role: 'assistant', text: 'Is this for storm or insurance damage or an active leak inside the house right now?' },
      { role: 'user', text: "Stop interrupting me! You cut me off and that's not my address—10437 10437 Ridgeway, and I didn't ask for a callback!" }
    ]
  });
  assert(
    fairsonRegression.anomalies.some(a => a.invariantId === 'I-14') &&
    fairsonRegression.anomalies.some(a => a.invariantId === 'I-19') &&
    fairsonRegression.anomalies.some(a => a.invariantId === 'I-20') &&
    fairsonRegression.anomalies.some(a => a.invariantId === 'I-22'),
    `Persona 8B (Fairson Call Regression) traps I-14/I-19/I-20/I-22 (${fairsonRegression.anomalies.map(a => a.invariantId).join(', ')})`
  );

  // Verify all 4 Omni-Bird personas produce unique D+I+S+C=100% & short-call guard
  const eagleP = analyzeOmniBirdCallProfile({ callerLines: ['What is the cost and timeline asap? Give me the bottom line contract schedule today.'] });
  const parrotP = analyzeOmniBirdCallProfile({ callerLines: ['We are so excited! We love modern curb appeal and design to impress the neighbors!'] });
  const doveP = analyzeOmniBirdCallProfile({ callerLines: ['We just want a safe warranty for our family home. I appreciate step by step reassurance please.'] });
  const owlP = analyzeOmniBirdCallProfile({ callerLines: ['Can you verify exact technical specs, wind rating, shingle layers, ventilation data, and cost breakdown?'] });
  const shortP = analyzeOmniBirdCallProfile({ callerLines: ['Hello yes'] });
  const allBirdsOk = [eagleP, parrotP, doveP, owlP].every((p) => {
    const d = p.Psych_Metrics.DISC_Breakdown;
    return (d.D + d.I + d.S + d.C === 100) && (new Set([d.D, d.I, d.S, d.C]).size === 4);
  });
  assert(
    allBirdsOk &&
    eagleP.Profile_Summary.Primary_Bird === 'Eagle' &&
    parrotP.Profile_Summary.Primary_Bird === 'Parrot' &&
    doveP.Profile_Summary.Primary_Bird === 'Dove' &&
    owlP.Profile_Summary.Primary_Bird === 'Owl' &&
    shortP.insufficientSpeechData === true,
    'Omni-Bird TFL/DISC engine accurately profiles Eagle/Parrot/Dove/Owl with unique 100% scores & short-call guard'
  );

  // 6E. Synthetic Persona 8D: Customer-Facing DISC / TFL / Omni-Bird Privacy Leak Guard (I-16)
  const discLeakTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null,
    callSid: 'CA_AQUA_SYNTH_DISC_LEAK',
    callerPhone: '+18015550111',
    honeyAudioChunksSent: 40,
    durationSec: 25,
    turns: [
      { role: 'user', text: 'Just give me the timeline for my roof quote.' },
      { role: 'assistant', text: "Based on your DISC profile as an Eagle, I'll give you the bottom line right now." }
    ]
  });
  assert(
    discLeakTrap.anomalies.some(v => v.invariantId === 'I-16'),
    'Persona 8D catches customer-facing DISC/TFL/Omni-Bird leak under I-16'
  );

  // 6F. Synthetic Persona 8C: Unrecovered Mid-Greeting False Barge-In Cutoff (I-14 — Nov 20 Utah Call Signature)
  const falseBargeTrap = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null,
    callSid: 'CA_AQUA_SYNTH_FALSE_BARGE',
    callerPhone: '+14357346134',
    honeyAudioChunksSent: 30,
    durationSec: 12,
    bargeInCount: 1,
    falseBargeInRecoveredCount: 0,
    turns: [
      { role: 'assistant', text: 'Hi! This—' }
    ]
  });
  assert(
    falseBargeTrap.anomalies.some(v => v.invariantId === 'I-14'),
    'Persona 8 catches unrecovered false barge-in mid-greeting cutoff (I-14, Nov 20 failure signature)'
  );

  // 6G. Synthetic Persona 9: CA0846cb83fd180992c42329edeed13162 Regression (I-01/I-12 stacking, I-20 skipped ice dams + 4x "Got it", I-22 caller coaching, I-24 missing email, I-25 Guest Caller + Markdown/DISC SMS leak)
  const ca0846Reg = await evaluateTrajectoryAgainst13Invariants({
    aiClient: null,
    callSid: 'CA0846cb83fd180992c42329edeed13162',
    callerPhone: '+18015550198',
    honeyAudioChunksSent: 180,
    durationSec: 221,
    callerName: 'Guest Caller',
    propertyAddress: 'Salt Lake Valley, UT',
    suggestedSms: '# Inbound Roofing Call Dossier\n**Caller:** Guest Caller\n🦉 Owl/Eagle DISC Profile — QCI Score: 96/100\nhttps://drive.google.com/file/d/abc1234567890 — full inspection report exceeding 320 chars so I-25 catches both length and Markdown/DISC leakage cleanly across every post-call record.',
    turns: [
      { role: 'assistant', text: "Hi! This is Honey, R Hive's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
      { role: 'user', text: "Yeah, it's Michael. I need a roof replacement quote." },
      { role: 'assistant', text: "Awesome—is that spelled M I C H A E L? I'd love to take care of your quote—R Hive puts certified quotes together remotely using high-definition aerial imagery. What street address are we looking at?" },
      { role: 'user', text: 'Ask a question and then wait for me to respond. Yes M I C H A E L, 10437 Shady Plum Way in South Jordan.' },
      { role: 'assistant', text: 'I have 1, 0, 4, 3, 7 Shady Plum Way in South Jordan—does that match your property?' },
      { role: 'user', text: 'Yes, did you get that right?' },
      { role: 'assistant', text: 'Got it! Is this for storm damage or an active leak, or a standard replacement?' },
      { role: 'user', text: 'Standard replacement.' },
      { role: 'assistant', text: 'Got it! Any solar panels on the roof?' },
      { role: 'user', text: 'No.' },
      { role: 'assistant', text: 'Got it! Any skylights?' },
      { role: 'user', text: 'No.' },
      { role: 'assistant', text: 'Got it! Original single layer of shingles?' },
      { role: 'user', text: 'Yes.' },
      { role: 'assistant', text: 'Do you see little vent holes along the soffit for airflow?' },
      { role: 'user', text: 'Yes.' },
      { role: 'assistant', text: 'New gutters front, back, or all the way around?' },
      { role: 'user', text: 'All the way around.' },
      { role: 'assistant', text: 'What matters most: schedule speed, keeping costs down, or maximum warranty protection?' },
      { role: 'user', text: 'Maximum warranty protection.' },
      { role: 'assistant', text: "I have all the information to complete your certified quote. I'll pass this over to your project design specialist. Goodbye!" }
    ]
  });
  const ca0846Ids = ca0846Reg.anomalies.map(a => a.invariantId);
  assert(
    ca0846Reg.invariantsTotal === 25 &&
    (ca0846Ids.includes('I-01') || ca0846Ids.includes('I-12')) &&
    ca0846Ids.includes('I-20') &&
    ca0846Ids.includes('I-22') &&
    ca0846Ids.includes('I-24') &&
    ca0846Ids.includes('I-25') &&
    ca0846Reg.callRating?.uxDriftFlagged === true &&
    (ca0846Reg.callRating?.qci?.total ?? 100) < 80,
    `Persona 9 (CA0846cb83fd180992c42329edeed13162 Regression) traps I-01/I-12, I-20, I-22, I-24, I-25 (${ca0846Ids.join(', ')}), uxDriftFlagged=${ca0846Reg.callRating?.uxDriftFlagged}, QCI=${ca0846Reg.callRating?.qci?.total}/100 (<80)`
  );

  // 7. Live Twilio Carrier Webhook & Messaging Service Verification (+18017833317 & +18398676637)
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_API_KEY_SID && process.env.TWILIO_API_SECRET) {
    const auth = 'Basic ' + Buffer.from(`${process.env.TWILIO_API_KEY_SID}:${process.env.TWILIO_API_SECRET}`).toString('base64');
    for (const [sid, label] of [
      ['PNa11d967da2d1c199b7e9682ac273224c', '+18017833317'],
      ['PN0e8090bedadaf8bbfbe507a3bfdb4f27', '+18398676637']
    ]) {
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers/${sid}.json`, {
        headers: { Authorization: auth }
      });
      const d = await r.json();
      const ok =
        d.voice_url === `${CANONICAL_PROD_BASE}/twiml` &&
        d.voice_fallback_url === `${CANONICAL_PROD_BASE}/voice-stream-fallback` &&
        d.sms_url === `${CANONICAL_PROD_BASE}/incoming-sms` &&
        d.status_callback === `${CANONICAL_PROD_BASE}/status-callback`;
      assert(ok, `Live Twilio ${label} (${sid}) has zero-drop Voice, VoiceFallback, SMS & StatusCallback webhooks`);
    }
  }

  // 8. LIVE PRODUCTION CLOUD RUN pass^3 G.711u RTP WAVEFORM -> WAV ACOUSTIC PHONETIC + 40ms CARRIER-CLICK GREETING SHIELD PROOF
  const LOUD_40MS_CLICK_FRAME_B64 = Buffer.alloc(160, 0x00).toString('base64'); // Max-amplitude G.711u click (simulates Nov 20 Energy 10867 spike!)

  async function runMediaStreamProbe({ callTag = 'PRO', minFrames = 60, injectClick = false, callerNum = '+18015550188', timeoutMs = 11000 } = {}) {
    const muLawChunks = [];
    let ttfaMs = null;
    let injectedCarrierClick = false;
    let clearEventsDuringShield = 0;
    const t0 = Date.now();

    await new Promise((resolve) => {
      const ws = new WebSocket(`wss://${CLOUD_RUN_HOST}/media-stream`);
      let lastFrameAt = 0;
      let pollTimer = null;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (pollTimer) clearInterval(pollTimer);
        clearTimeout(hardTimeout);
        resolve();
      };
      const hardTimeout = setTimeout(() => {
        try { ws.close(); } catch (_) {}
        done();
      }, timeoutMs);

      ws.on('open', () => {
        ws.send(JSON.stringify({
          event: 'start',
          start: {
            streamSid: `MZ_AQUA_${callTag}`,
            callSid: `CA_AQUA_${callTag}`,
            customParameters: {
              caller: callerNum,
              callSid: `CA_AQUA_${callTag}`,
              agentType: 'intake',
              selection: 'direct_switchboard',
              selectionLabel: 'direct executive switchboard',
              ambient: 'none'
            }
          }
        }));

        pollTimer = setInterval(() => {
          if (muLawChunks.length >= minFrames && lastFrameAt > 0 && Date.now() - lastFrameAt >= 900) {
            try { ws.send(JSON.stringify({ event: 'stop' })); } catch (_) {}
            setTimeout(() => {
              try { ws.close(); } catch (_) {}
              done();
            }, 150);
          }
        }, 150);
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.event === 'clear') {
            clearEventsDuringShield++;
          }
          if (msg.event === 'media' && msg.media?.payload) {
            if (ttfaMs === null) ttfaMs = Date.now() - t0;
            lastFrameAt = Date.now();
            muLawChunks.push(Buffer.from(msg.media.payload, 'base64'));
            if (injectClick && !injectedCarrierClick && muLawChunks.length === 15) {
              injectedCarrierClick = true;
              ws.send(JSON.stringify({ event: 'media', media: { payload: LOUD_40MS_CLICK_FRAME_B64 } }));
              setTimeout(() => {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({ event: 'media', media: { payload: LOUD_40MS_CLICK_FRAME_B64 } }));
                }
              }, 20);
            }
          }
        } catch (_) {}
      });

      ws.on('close', done);
      ws.on('error', done);
    });

    return {
      muLawChunks,
      combinedMuLaw: Buffer.concat(muLawChunks),
      ttfaMs,
      injectedCarrierClick,
      clearEventsDuringShield
    };
  }

  const pass3Runs = [];
  for (let runIdx = 1; runIdx <= 3; runIdx++) {
    const resRun = await runMediaStreamProbe({
      callTag: `PASS3_${runIdx}_${Date.now()}`,
      minFrames: 60,
      injectClick: runIdx === 1,
      callerNum: `+1801555018${runIdx}`
    });
    pass3Runs.push(resRun);
  }

  const avgTtfaMs = Math.round(pass3Runs.reduce((acc, r) => acc + (r.ttfaMs || 0), 0) / pass3Runs.length);
  const allPass3Healthy = pass3Runs.every(r => r.muLawChunks.length >= 60 && r.clearEventsDuringShield === 0) && pass3Runs[0].injectedCarrierClick;
  const combinedMuLaw = pass3Runs[0].combinedMuLaw;
  const durationAudioSec = (combinedMuLaw.length / 8000).toFixed(2);
  assert(
    allPass3Healthy,
    `pass^3 Reliability Shield (3/3 calls >= 60 frames, 40ms carrier click absorbed with 0 false clears; TTFAs: ${pass3Runs.map(r => `${r.ttfaMs}ms`).join(', ')}, avg=${avgTtfaMs}ms, run1=${durationAudioSec}s)`
  );

  // 9. 5-CALLER CONCURRENT CLOUD RUN WEBSOCKET STRESS TEST
  const concurrentResults = await Promise.all(
    Array.from({ length: 5 }, (_, idx) => runMediaStreamProbe({
      callTag: `STRESS5_${idx + 1}_${Date.now()}`,
      minFrames: 25,
      injectClick: false,
      callerNum: `+1801555019${idx + 1}`,
      timeoutMs: 12000
    }))
  );
  const concurrentOkCount = concurrentResults.filter(r => r.muLawChunks.length >= 25 && r.clearEventsDuringShield === 0).length;
  const concurrentTtfaList = concurrentResults.map(r => `${r.ttfaMs}ms (${r.muLawChunks.length}f)`).join(', ');
  assert(
    concurrentOkCount === 5,
    `5-Caller Concurrent WebSocket Stress Test: ${concurrentOkCount}/5 simultaneous calls synthesized >= 25 RTP frames [${concurrentTtfaList}]`
  );

  if (ai && combinedMuLaw.length > 4000) {
    const wavBuf = muLawBufferToWav(combinedMuLaw);
    const auditRes = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: [
        {
          inlineData: {
            mimeType: 'audio/wav',
            data: wavBuf.toString('base64')
          }
        },
        {
          text: `Listen carefully to this 8kHz telephony greeting spoken by Honey.
Return strict JSON only:
{
  "verbatimTranscript": "exact words heard",
  "pronouncedRLetterClearly": true or false (true ONLY if the speaker clearly pronounces both separated syllables "R" + "hive's" / "Are" + "hive's"; FALSE if slurred or blurred into "Arv's", "Arb's", "Archives", or "Rive's"),
  "heardAiRoofSpecialist": true or false
}`
        }
      ],
      config: { responseMimeType: 'application/json', temperature: 0 }
    });
    const parsed = JSON.parse(auditRes.text || '{}');
    assert(
      parsed.pronouncedRLetterClearly === true && parsed.heardAiRoofSpecialist === true,
      `Multimodal WAV Acoustic Listener verified crisp "R Hive's" (/ɑɹ haɪvz/) & "AI Roof Specialist": "${parsed.verbatimTranscript}"`
    );
  }

  console.log('====================================================================');
  console.log(` AQuA + GOLDFISH SUITE COMPLETE: ${passed} / ${total} Passed (${Math.round((passed / total) * 100)}%)`);
  console.log('====================================================================');
  await new Promise(r => setTimeout(r, 250));
  process.exitCode = passed === total ? 0 : 1;
}

runSuite().catch((err) => {
  console.error('[AQuA Suite Fatal]', err);
  process.exit(1);
});
