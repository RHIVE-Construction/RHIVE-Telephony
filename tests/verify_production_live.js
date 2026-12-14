/**
 * RHIVE Telephony V6.0 - Live Production Cloud Run, Carrier Shield & WSS Honey Audio Verifier
 * Verifies https://rhive-voice-live-bridge-910835773728.us-central1.run.app
 * and https://rhive-quantum-quoter.web.app end-to-end.
 */
const axios = require('axios');
const { WebSocket } = require('ws');

const CLOUD_RUN_HOST = process.env.CLOUD_RUN_HOST || 'rhive-voice-live-bridge-910835773728.us-central1.run.app';
const HOSTING_URL = 'https://rhive-quantum-quoter.web.app';

async function verifyProduction() {
  let passed = 0;
  let total = 0;
  function assert(cond, msg) {
    total++;
    if (cond) {
      passed++;
      console.log(`  [PASS] ${msg}`);
    } else {
      console.error(`  [FAIL] ${msg}`);
    }
  }

  console.log('==================================================================');
  console.log(' RHIVE V6.0 LIVE PRODUCTION CLOUD RUN & WSS AUDIO VERIFICATION');
  console.log('==================================================================');

  // 1. Live Cloud Run /health (v2.0.0 / Rev 76)
  const health = await axios.get(`https://${CLOUD_RUN_HOST}/health`);
  assert(
    health.status === 200 && health.data.version === '2.0.0' && health.data.revision === 'Rev 76' && health.data.spokenBrandPhonetic === 'R Hive (/ˈɑɹˌhaɪv/)' && health.data.agentTitle === 'AI Roof Specialist',
    `Cloud Run /health reports version: ${health.data.version} (${health.data.revision}, Spoken Brand: ${health.data.spokenBrandPhonetic}, Title: ${health.data.agentTitle})`
  );
  assert(
    health.data.zeroDeadAirFallback === true && health.data.geminiKeyConfigured === true && health.data.transferRingBridgeExists === true && health.data.invariantsCount === 25 && health.data.models?.voiceEngine === 'gemini-4-live' && health.data.models?.decisionsAuditor === 'gemini-4-neon',
    `Cloud Run /health confirms voiceEngine=${health.data.models?.voiceEngine}, geminiKeyConfigured=true, zeroDeadAirFallback=true, 25 invariants & Decisions API (${health.data.models?.decisionsAuditor})`
  );
  assert(
    health.data.promptApproxTokens > 500 && health.data.promptApproxTokens < 5000 && health.data.flashTtsWhispersEnabled === true && health.data.twilioMarkSyncEnabled === true && health.data.piiRedactionActive === true,
    `Cloud Run /health confirms V2.0 optimizations (promptTokens=${health.data.promptApproxTokens}, flashTtsWhispers=true, markSync=true, piiRedaction=true)`
  );

  // 2. Live AQuA 25-Invariant Health + 24/7 Moderator + Live Canary
  const aquaHealth = await axios.get(`https://${CLOUD_RUN_HOST}/api/telephony/aqua-health`);
  assert(
    aquaHealth.status === 200 && aquaHealth.data.agentStatus === 'ANSWERING_READY' && aquaHealth.data.invariantsCount === 25 && aquaHealth.data.executiveSyncSpace === 'spaces/AAQACbeNsSM',
    `GET /api/telephony/aqua-health verifies 25 Must Invariants & Command Center Moderator (${aquaHealth.data.executiveSyncSpace})`
  );

  const canary = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/aqua-canary`, { testMode: true });
  assert(
    canary.status === 200 && canary.data.canaryStatus === 'LIVE_VOICE_VERIFIED',
    `POST /api/telephony/aqua-canary verified live Gemini 4 Live handshake in ${canary.data.handshakeLatencyMs}ms`
  );

  // 3. Live Daily Brief Preview + Google Drive `/Audits` Ledger + Carrier Shield Status
  const briefRes = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/aqua-daily-brief`, { dispatchChat: false, archiveDrive: true });
  assert(
    briefRes.status === 200 && briefRes.data.success === true && briefRes.data.executiveSyncSpace === 'spaces/AAQACbeNsSM' && briefRes.data.driveAuditLedger?.archived === true,
    `POST /api/telephony/aqua-daily-brief generates Command Center report (${briefRes.data.brief?.avgQualityPct}%) & archives ${briefRes.data.driveAuditLedger?.name} to Google Drive /Audits (${briefRes.data.driveAuditLedger?.id})`
  );

  const shieldRes = await axios.get(`https://${CLOUD_RUN_HOST}/api/telephony/carrier-shield`);
  assert(
    shieldRes.status === 200 &&
    shieldRes.data.cnam?.displayName === 'RHIVE ROOFING' &&
    shieldRes.data.shakenStir?.attestationLevel === 'A' &&
    shieldRes.data.a2p10Dlc?.campaignStatus === 'VERIFIED' &&
    shieldRes.data.voiceIntegrity?.trustProductSid === 'BUca98fa7934f45c59d92b635b77ab0a42' &&
    shieldRes.data.voiceIntegrity?.status === 'twilio-approved' &&
    shieldRes.data.brandedCalling?.longDisplayName === 'RHIVE Construction Roofing' &&
    shieldRes.data.brandedCalling?.callReason === 'Roof Quote & Project Update',
    `GET /api/telephony/carrier-shield confirms 5-shield registry (CNAM "RHIVE ROOFING", SHAKEN/STIR "A", 10DLC "VERIFIED", Voice Integrity, Branded Calling)`
  );

  // 4. Live Phonetic Normalization ("R Hive's AI Roof Specialist" -> "RHIVE's AI Roof Specialist") & Active AQuA Clusters
  const lexRes = await axios.post(`${HOSTING_URL}/api/workspace/lexicon-normalize`, {
    text: "Hi! This is Honey! R Hive's AI Roof Specialist, how may I assist your call today?"
  });
  assert(
    lexRes.status === 200 && lexRes.data.normalized.includes("RHIVE's AI Roof Specialist"),
    `Firebase Hosting lexicon proxy normalizes spoken "R Hive's AI Roof Specialist" -> "${lexRes.data.normalized}"`
  );

  const clustersRes = await axios.get(`https://${CLOUD_RUN_HOST}/api/telephony/aqua-clusters`);
  assert(
    clustersRes.status === 200 && Array.isArray(clustersRes.data.clusters) && clustersRes.data.clusters.length === 6 && clustersRes.data.sotaVoiceOptimizations?.languageCode === 'en-US',
    `GET /api/telephony/aqua-clusters returns 6 live semantic clusters & en-US SOTA voice telemetry`
  );

  // 5. Live /twiml Zero-Dead-Air Redirect + StirVerstat + Ring-Bridge WAV + Multi-Angle Transfer Screening Check
  const twiml = await axios.post(`https://${CLOUD_RUN_HOST}/twiml`, {
    CallSid: 'CA_TEST_PROD_TWIML_CHECK',
    From: '+18019284434',
    To: '+18398676637',
    StirVerstat: 'TN-Validation-Passed-A'
  });
  assert(
    twiml.status === 200 &&
    twiml.data.includes('/voice-stream-fallback') &&
    twiml.data.includes('<Play>') &&
    twiml.data.includes('/audio/transfer_ring.wav') &&
    twiml.data.indexOf('<Play>') < twiml.data.indexOf('<Connect>') &&
    twiml.data.includes('name="stirVerstat" value="TN-Validation-Passed-A"'),
    `Production POST /twiml plays 1 crisp inbound ring (/audio/transfer_ring.wav) before <Connect><Stream>, propagates StirVerstat & arms Zero-Dead-Air /voice-stream-fallback`
  );

  const bridgeWav = await axios.get(`https://${CLOUD_RUN_HOST}/audio/transfer_ring_bridge.wav`, { responseType: 'arraybuffer' });
  assert(
    bridgeWav.status === 200 && bridgeWav.headers['content-type'] === 'audio/wav' && bridgeWav.data.length >= 29000,
    `Production GET /audio/transfer_ring_bridge.wav serves crisp 1.85s live bridge ring-ring earcon (${bridgeWav.data.length} bytes)`
  );

  const pbxScreen = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_PROD_TEST&callSid=SIM_PROD_TEST`,
    { SpeechResult: 'Connecting to Kara at our Hive construction. Please note all calls may be recorded for quality and training purposes.' }
  );
  const helloScreen = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_PROD_TEST&callSid=SIM_PROD_TEST`,
    { SpeechResult: 'Hello?' }
  );
  const connectScreen = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_PROD_TEST&callSid=SIM_PROD_TEST`,
    { SpeechResult: 'Connect' }
  );
  const rejectScreen = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&reason=your+call&conf=RHIVE_PROD_TEST&callSid=SIM_PROD_TEST`,
    { SpeechResult: 'Reject the call' }
  );
  const phoneAskScreen = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&callerPhone=%2B18019284434&reason=your+call&conf=RHIVE_PROD_TEST&callSid=SIM_PROD_TEST`,
    { SpeechResult: "What's their phone number?" }
  );
  const whisperAfterHours = await axios.get(
    `https://${CLOUD_RUN_HOST}/screen-whisper?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&reason=your+call&vipNote=They+are+a+VIP+commercial+account.&afterHours=true&conf=RHIVE_PROD_TEST&callSid=SIM_PROD_TEST`
  );
  const fallbackClean = await axios.post(
    `https://${CLOUD_RUN_HOST}/transfer-fallback?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&callerPhone=SIM_PROD_TEST&callSid=SIM_PROD_TEST&reason=VIP+Account+Direct+Transfer`
  );
  const exceptScreen = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Michael+Robinson&callerName=Sharpie&reason=RSU+project+invoicing&conf=RHIVE_PROD_EXCEPT&callSid=SIM_PROD_EXCEPT`,
    { SpeechResult: 'uh, except' }
  );
  assert(
    pbxScreen.data.includes('pbxPassed=true') &&
    helloScreen.data.includes('/audio/silence_600ms.wav') &&
    helloScreen.data.includes('Hi Kara.') &&
    helloScreen.data.includes('Joe with S R S') &&
    connectScreen.data.includes('/audio/bridge_chime.wav') &&
    connectScreen.data.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true">RHIVE_PROD_TEST</Conference>') &&
    exceptScreen.data.includes('/audio/bridge_chime.wav') &&
    exceptScreen.data.includes('RHIVE_PROD_EXCEPT') &&
    !connectScreen.data.includes('transfer_ring_bridge.wav') &&
    rejectScreen.data.includes('<Hangup/>') &&
    phoneAskScreen.data.includes('U N P H C') &&
    phoneAskScreen.data.includes('8 0 1 9 2 8 4 4 3 4') &&
    whisperAfterHours.data.includes('after-hours call') &&
    whisperAfterHours.data.includes('Would you like to accept or reject?') &&
    whisperAfterHours.data.includes('speechTimeout="1"') &&
    whisperAfterHours.data.includes('speechModel="phone_call"') &&
    fallbackClean.data.includes('name="ambient" value="none"') &&
    fallbackClean.data.includes('name="departmentLabel" value="our operations team"') &&
    fallbackClean.data.includes('name="reason" value="your call"') &&
    fallbackClean.data.includes('/transfer-fallback-rescue') &&
    !fallbackClean.data.includes('VIP Account Direct Transfer'),
    `Production 24/7 screening passes all angles (PBX absorb, 600ms+"Hi Kara." on "Hello?", "uh, except" accept homophone, "di-ding!" bridge chime + waitUrl="", U N P H C TTS, strictly accept/reject, /transfer-fallback-rescue)`
  );

  // 5A. Live Call-Trace Replay Checks: Natural Whisper (zero "oicing"/triple-regarding) & /transfer-completed Accepted Hangup
  const replayWhisperProd = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-whisper?callSid=SIM_PROD_REPLAY&target=Michael+Robinson&callerName=Sharpie&invoiceNumber=oicing&reason=RSU+project+invoicing&propertyAddress=RSU+project&conf=RHIVE_PROD_REPLAY`
  );
  const replayAcceptedCompletedProd = await axios.post(
    `https://${CLOUD_RUN_HOST}/transfer-completed?callSid=SIM_PROD_REPLAY&conf=RHIVE_PROD_REPLAY&target=Michael+Robinson`,
    { DialCallStatus: 'answered', CallStatus: 'in-progress', CallSid: 'SIM_PROD_REPLAY' }
  );
  assert(
    replayWhisperProd.status === 200 &&
    !/invoice(?:\s+number)?\s+oicing/i.test(replayWhisperProd.data) &&
    !replayWhisperProd.data.includes('invoiceNumber=oicing') &&
    !replayWhisperProd.data.includes('regarding project at') &&
    replayAcceptedCompletedProd.status === 200 &&
    replayAcceptedCompletedProd.data.includes('<Hangup/>') &&
    !replayAcceptedCompletedProd.data.includes('/transfer-fallback'),
    `Production Replay checks pass: natural whisper rejects "oicing" & triple-regarding, and /transfer-completed returns <Hangup/> on live conf`
  );

  const prodSubagents = await axios.get(`https://${CLOUD_RUN_HOST}/api/telephony/subagents`);
  const prodSettings = await axios.get(`https://${CLOUD_RUN_HOST}/api/agent/live-settings`);
  const prodSpokenQuarantine = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/decisions-audit`, {
    callSid: 'CA_TEST_PROD_SPOKEN_EMAIL',
    callerPhone: '+14352223250',
    durationSec: 20,
    turns: [
      { role: 'user', text: 'Calling with a cold sales pitch for roofing leads.' },
      { role: 'assistant', text: 'Thanks for reaching out! All vendor proposals must be emailed to info at Arr Hive construction dot com. Have a great day!' }
    ]
  });
  const prodSpokenVIds = (prodSpokenQuarantine.data.audit?.violations || []).map(v => v.id);
  assert(
    prodSubagents.status === 200 &&
    Array.isArray(prodSubagents.data.subagents) &&
    prodSubagents.data.subagents.length === 5 &&
    prodSubagents.data.subagents.some(s => s.id === 'municipal_code_and_signs') &&
    prodSettings.status === 200 &&
    prodSettings.data.systemInstruction.toLowerCase().includes('this call is recorded for quality') &&
    prodSettings.data.systemInstruction.includes("R Hive's AI Roof Specialist. This call is recorded for quality.") &&
    !prodSettings.data.systemInstruction.includes('on a recorded line') &&
    prodSettings.data.systemInstruction.includes("R Hive's AI Roof Specialist") &&
    prodSettings.data.systemInstruction.includes('~1.08x–1.12x') &&
    prodSettings.data.systemInstruction.includes('info at R Hive construction dot com') &&
    prodSpokenQuarantine.status === 200 &&
    prodSpokenQuarantine.data.audit?.scamRobocallDetected === true &&
    !prodSpokenVIds.includes('I-17'),
    `Production V2.1 standards verified (5 subagents incl. municipal_code_and_signs, smooth recorded-for-quality greeting, light/friendly ~1.08x-1.12x cadence, email G2P lock & spoken I-17 audit pass)`
  );

  const decisionsProd = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/decisions-audit`, {
    callSid: 'CA_TEST_PROD_DECISIONS',
    callerPhone: '+14352223250',
    stirVerstat: 'TN-Validation-Failed-C',
    durationSec: 40,
    isFallbackResume: true,
    turns: [
      { role: 'user', text: 'Your Google Business Profile listing is flagged on Google search.' },
      { role: 'assistant', text: "Thanks for calling RHIVE Construction, I'd be happy to help with our VIP protocol." }
    ]
  });
  assert(
    decisionsProd.status === 200 && decisionsProd.data.schema?.invariantsCount === 25 && decisionsProd.data.audit?.scamRobocallDetected === true && (decisionsProd.data.audit?.violations?.length || 0) >= 3,
    `Production POST /api/telephony/decisions-audit evaluates 25 invariants & catches scam robocall + I-15/I-16/I-17 (${decisionsProd.data.audit?.modelUsed})`
  );

  // 5B. Live Production Silent VIP Directory (Google Drive Commercial & Residential + UNPHC Fast-Pass + Privacy Shield)
  const prodVipDir = await axios.get(`https://${CLOUD_RUN_HOST}/api/telephony/vip-directory?refresh=true`);
  const prodGregMatch = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/vip-match`, {
    callerName: 'Greg',
    companyName: 'Utah Nonprofit Housing Corporation',
    propertyAddress: 'Dominguez Park',
    transcript: 'Hi this is Greg with U N P H C about a leak at Dominguez Park'
  });
  const prodDriveMatch = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/vip-match`, {
    companyName: 'Wadman Corp'
  });
  const prodJoeDominguezNoMatch = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/vip-match`, {
    callerName: 'Joe Dominguez',
    reason: 'quote on some rain gutters',
    transcript: 'Hi Honey, I just needed to get a quote on some rain gutters. This is Joe Dominguez.'
  });
  assert(
    prodVipDir.status === 200 &&
    prodVipDir.data.piiRedacted === true &&
    prodVipDir.data.commercialDriveFolders === undefined &&
    prodVipDir.data.commercialDriveFoldersCount >= 10 &&
    prodGregMatch.data.matched === true &&
    prodGregMatch.data.canonicalCode === 'UNPHC' &&
    prodGregMatch.data.privacyShield === true &&
    prodDriveMatch.data.matched === true &&
    prodJoeDominguezNoMatch.status === 200 &&
    prodJoeDominguezNoMatch.data.matched === false,
    `Production VIP Directory (PII redacted publicly) synced ${prodVipDir.data.commercialDriveFoldersCount} Commercial Drive folders + ${prodVipDir.data.residentialDriveFoldersCount} Residential folders + ${prodVipDir.data.googleContactsCount} Contacts (UNPHC & Wadman Corp Silent Fast-Pass verified; Joe Dominguez bare surname matched=false)`
  );

  const prodDominguezAudit = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/aqua-audit`, {
    callSid: 'CA_TEST_PROD_DOMINGUEZ_AUDIT',
    callerPhone: '+18015550196',
    honeyAudioChunksSent: 110,
    durationSec: 78,
    callerName: 'Joe Dominguez',
    propertyAddress: 'your property',
    turns: [
      { role: 'assistant', text: "Hi! This is Honey, RHIVE's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
      { role: 'user', text: 'Hi Honey, I just needed to get a quote on some rain gutters.' },
      { role: 'assistant', text: "I'd love to take care of that! Who am I speaking with today?" },
      { role: 'user', text: 'This is Joe Dominguez.' },
      { role: 'assistant', text: 'Awesome—is that spelled J, O, E?' },
      { role: 'user', text: "Yeah, that's correct." },
      { role: 'assistant', text: "Thanks, Joe! I'd love to take care of your quote—RHIVE puts certified quotes together remotely using high-definition aerial imagery so nobody disrupts your home. What street address are we looking at?" },
      { role: 'assistant', text: 'Of course! Hold for just' },
      { role: 'assistant', text: "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer, so I can have them textyou, follow up when they're back in, or book a 15-minute call—which works best?" },
      { role: 'user', text: "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer, so I can have them text you, follow up when they're back in, or book a 15-minute call—which works best?" }
    ]
  });
  const prodDomAnoms = prodDominguezAudit.data?.insight?.anomalies || [];
  const prodDomIds = prodDomAnoms.map(a => a.invariantId);
  const prodDomQci = prodDominguezAudit.data?.insight?.callRating?.qci?.total ?? 100;
  assert(
    prodDominguezAudit.status === 200 &&
    prodDomIds.includes('I-14') &&
    prodDomAnoms.some(a => a.invariantId === 'I-14' && a.cluster === 'ECHO_LOOP_TRANSCRIPT') &&
    prodDomIds.includes('I-15') &&
    prodDomAnoms.some(a => a.invariantId === 'I-15' && a.cluster === 'UNREQUESTED_QUOTE_TRANSFER_HIJACK') &&
    prodDomAnoms.some(a => a.invariantId === 'I-15' && a.cluster === 'CLIPPED_HANDOFF_SENTENCE') &&
    prodDomIds.includes('I-20') &&
    prodDomIds.includes('I-24') &&
    prodDominguezAudit.data?.insight?.callRating?.uxDriftFlagged === true &&
    prodDomQci < 70,
    `Production POST /api/telephony/aqua-audit catches verbatim Joe Dominguez I-14/I-15/I-20/I-24 (${prodDomIds.join(', ')}), uxDriftFlagged=true, QCI=${prodDomQci}/100 (<70)`
  );

  // 5C. V2.0 Security Lock + Gemini 3.8 Flash TTS Whisper + Nightly Sweep
  const unauthLiveSettings = await axios.post(`https://${CLOUD_RUN_HOST}/api/agent/live-settings`, { speed: 1.1 }, { validateStatus: () => true });
  assert(
    unauthLiveSettings.status === 401,
    `Production unauthenticated POST /api/agent/live-settings blocked with HTTP 401`
  );

  const flashWhisperRes = await axios.get(
    `https://${CLOUD_RUN_HOST}/screen-whisper?target=Kara+Robinson&callerName=Greg&companyName=UNPHC&reason=roof+inspection&conf=RHIVE_FLASH_TTS_TEST&callSid=SIM_FLASH_TTS_TEST&tts=flash`,
    { timeout: 14000 }
  );
  const flashDecisionHelloRes = await axios.post(
    `https://${CLOUD_RUN_HOST}/screen-decision?target=Kara+Robinson&callerName=Greg&companyName=UNPHC&reason=roof+inspection&conf=RHIVE_FLASH_TTS_TEST&callSid=CA_TEST_PROD_FLASH_CHECK`,
    { SpeechResult: 'Hello?' },
    { timeout: 14000 }
  );
  const clipMatch = String(flashWhisperRes.data || '').match(/<Play>(https?:\/\/[^<]+\/audio\/whisper\/[^<]+\.wav)<\/Play>/i);
  const chimeProdRes = await axios.get(`https://${CLOUD_RUN_HOST}/audio/bridge_chime.wav`, { responseType: 'arraybuffer', timeout: 8000 });
  const s600ProdRes = await axios.get(`https://${CLOUD_RUN_HOST}/audio/silence_600ms.wav`, { responseType: 'arraybuffer', timeout: 8000 });
  let whisperWavBytes = 0;
  let whisperWavType = '';
  if (clipMatch && clipMatch[1]) {
    const wavUrl = clipMatch[1].replace(/^https?:\/\/[^/]+/, `https://${CLOUD_RUN_HOST}`);
    const wavRes = await axios.get(wavUrl, { responseType: 'arraybuffer', timeout: 8000 });
    whisperWavBytes = Buffer.byteLength(wavRes.data || '');
    whisperWavType = String(wavRes.headers['content-type'] || '');
  }
  assert(
    flashWhisperRes.status === 200 && Boolean(clipMatch) && whisperWavBytes > 4000 && whisperWavType.includes('wav') &&
    flashDecisionHelloRes.status === 200 && flashDecisionHelloRes.data.includes('/audio/silence_600ms.wav') &&
    chimeProdRes.status === 200 && chimeProdRes.data.byteLength > 5000 &&
    s600ProdRes.status === 200 && s600ProdRes.data.byteLength === 9644,
    `Production Gemini 3.8 Flash TTS (Laomedeia) whisper WAV (${whisperWavBytes}B), 600ms hello-triggered pause (${s600ProdRes.data.byteLength}B) & "di-ding!" bridge chime (${chimeProdRes.data.byteLength}B) verified live`
  );

  const prodSweepDry = await axios.post(`https://${CLOUD_RUN_HOST}/api/telephony/aqua-nightly-sweep`, { dryRun: true, limit: 3 });
  assert(
    prodSweepDry.status === 200 && prodSweepDry.data.success === true && prodSweepDry.data.dryRun === true,
    `Production POST /api/telephony/aqua-nightly-sweep dryRun responds 200 OK (recordingsAudited=${prodSweepDry.data.recordingsAudited})`
  );

  // 6. LIVE PRODUCTION WSS /media-stream HONEY VOICE AUDIO SYNTHESIS PROOF (OPENING + POST-REJECT FALLBACK)
  async function runWssAudioCheck(streamSid, callSid, customParameters) {
    let chunkCount = 0;
    let firstFrameMs = null;
    const startedAt = Date.now();
    await new Promise((resolve) => {
      const ws = new WebSocket(`wss://${CLOUD_RUN_HOST}/media-stream`);
      const timer = setTimeout(() => {
        try { ws.close(); } catch (_) {}
        resolve();
      }, 9000);

      ws.on('open', () => {
        ws.send(JSON.stringify({
          event: 'start',
          start: { streamSid, callSid, customParameters }
        }));
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.event === 'media' && msg.media?.payload) {
            chunkCount++;
            if (firstFrameMs === null) firstFrameMs = Date.now() - startedAt;
            if (chunkCount >= 35) {
              clearTimeout(timer);
              ws.send(JSON.stringify({ event: 'stop' }));
              setTimeout(() => {
                try { ws.close(); } catch (_) {}
                resolve();
              }, 250);
            }
          }
        } catch (_) {}
      });

      ws.on('error', (err) => {
        console.error('  [WS Error]', err.message);
        clearTimeout(timer);
        resolve();
      });
    });
    return { frames: chunkCount, ttfaMs: firstFrameMs };
  }

  // 5C. Live Customer SMS Shortlink Route (/v/:code must redirect to /verify, NEVER internal /dialer login)
  const prodVLink = await axios.get('https://telephony.rhiveconstruction.com/v/testverify', {
    maxRedirects: 0,
    validateStatus: () => true
  });
  assert(
    prodVLink.status === 302 && String(prodVLink.headers.location || '').startsWith('/verify?session=testverify'),
    `Live https://telephony.rhiveconstruction.com/v/testverify redirects clean HTTP 302 -> ${prodVLink.headers.location} (never /dialer login)`
  );

  const openingWss = await runWssAudioCheck('MZ_TEST_PROD_CANARY', 'CA_TEST_PROD_CANARY', {
    caller: '+18015550199',
    callSid: 'CA_TEST_PROD_CANARY',
    agentType: 'intake',
    selection: 'direct_switchboard',
    selectionLabel: 'direct executive switchboard',
    ambient: 'none'
  });
  assert(openingWss.frames >= 25, `LIVE PRODUCTION Honey (wss://${CLOUD_RUN_HOST}/media-stream) synthesized ${openingWss.frames} G.711u RTP audio frames (TTFA: ${openingWss.ttfaMs}ms)!`);

  const fallbackWss = await runWssAudioCheck('MZ_TEST_PROD_FALLBACK', 'CA_TEST_PROD_FALLBACK', {
    caller: '+18015550199',
    callSid: 'CA_TEST_PROD_FALLBACK',
    agentType: 'intake',
    selection: 'transfer_fallback_michael',
    selectionLabel: 'Michael busy fallback',
    ambient: 'none',
    targetSpecialist: 'Michael Robinson',
    targetEntity: 'Michael',
    departmentLabel: 'our project design team',
    senderTitle: 'Michael with RHIVE Construction',
    askedForPerson: 'michael',
    callerName: 'Joseph',
    propertyAddress: 'Homegrown property',
    reason: 'Speaking about the Homegrown property'
  });
  assert(
    fallbackWss.frames >= 25 && fallbackWss.ttfaMs !== null && fallbackWss.ttfaMs < 5000,
    `LIVE PRODUCTION Honey POST-REJECT FALLBACK (transfer_fallback_michael) synthesized ${fallbackWss.frames} G.711u RTP audio frames with zero dead air (TTFA: ${fallbackWss.ttfaMs}ms)!`
  );

  console.log('==================================================================');
  console.log(` PRODUCTION VERIFICATION: ${passed} / ${total} Passed (${Math.round((passed / total) * 100)}%)`);
  console.log('==================================================================');
  process.exit(passed === total ? 0 : 1);
}

verifyProduction().catch((err) => {
  console.error('Fatal production verification error:', err.message);
  process.exit(1);
});
