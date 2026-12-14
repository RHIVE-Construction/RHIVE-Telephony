/**
 * RHIVE Telephony Swarm - Rev 39 Local Verification Test Suite
 * Tests health, Google Auth Gate, WebSocket streaming, Explain Turn, Replay Turn, Call Flow Matrix, and Zero Checkbox UI Rule.
 */
const axios = require('axios');
const { WebSocket } = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const TEST_PORT = 8996;
process.env.PORT = String(TEST_PORT);

console.log('================================================================');
console.log('RHIVE TELEPHONY SWARM - REV 39 LOCAL VERIFICATION SUITE');
console.log('================================================================');

let serverProc = null;

async function runTests() {
  let passed = 0;
  let total = 0;

  function assert(condition, desc) {
    total++;
    if (condition) {
      console.log(`  ✅ [PASS] ${desc}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${desc}`);
    }
  }

  // Static Test 1: Zero Checkbox Verification & Rev 41 UI Elements
  const settingsHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'settings.html'), 'utf8');
  const hasCheckbox = /<input[^>]*type=["']checkbox["']/i.test(settingsHtml);
  assert(!hasCheckbox, 'Public UI strictly adheres to NO CHECKBOX rule (Quantum switches only)');
  assert(settingsHtml.includes('antigravity-toolbar'), 'Antigravity floating selection toolbar injected into cockpit');
  assert(settingsHtml.includes('reasoning-drawer'), 'Slide-out Reasoning Inspector drawer injected into cockpit');
  assert(settingsHtml.includes('replay-modal'), 'Step-by-Step Replayer modal injected into cockpit');
  assert(settingsHtml.includes('call-flow-matrix-section'), 'Wasatch Commercial Call Flow Matrix section injected into cockpit');
  assert(settingsHtml.includes('flow-detail-modal'), 'Rev 41 Flow Pathway & Inspection modal injected into cockpit');
  assert(settingsHtml.includes('copy-toast'), 'Rev 41 1-click clipboard copy toast notification injected');
  assert(settingsHtml.includes('AI MODEL ROUTING MATRIX'), 'Multi-Model Specialist Architecture Ribbon injected into cockpit header');
  assert(settingsHtml.includes('Gemini 3.8 Flash'), 'UI features Gemini 3.8 Flash for Executive Agentic Writing & DISC synthesis');
  assert(settingsHtml.includes('Gemini 3.8 Flash'), 'UI features Gemini 3.8 Flash for sub-300ms triage & reasoning');
  assert(settingsHtml.includes('Gemini 4 Live') || settingsHtml.includes('Gemini 3.8 Live'), 'UI features Live Voice for full-duplex speech-to-speech voice');
  assert(settingsHtml.includes('gemini-4-live') || settingsHtml.includes('Gemini 3.8 Live Transcribe') || settingsHtml.includes('gemini-3.8-live'), 'UI features Gemini Live for voice & bidirectional STT streaming');


  // Static Test 1B: Rev 66 Executive Dashboard (Pure White Background + Zero Checkboxes)
  const dashboardPath = path.join(__dirname, '..', 'public', 'dashboard.html');
  assert(fs.existsSync(dashboardPath), 'Rev 66 Executive Dashboard HTML exists in public/dashboard.html');
  const dashboardHtml = fs.readFileSync(dashboardPath, 'utf8');
  const dashCheckbox = /<input[^>]*type=["']checkbox["']/i.test(dashboardHtml);
  assert(!dashCheckbox, 'Executive Dashboard strictly adheres to NO CHECKBOX rule (Pure Quantum Switches)');
  assert(dashboardHtml.includes('--bg-main: #FFFFFF;'), 'Executive Dashboard features pure white background (#FFFFFF)');
  assert(dashboardHtml.includes('--rhive-pink: #ec028b;'), 'Executive Dashboard includes RHIVE Pink brand color (#ec028b)');
  assert(dashboardHtml.includes('--rhive-blue: #08137C;'), 'Executive Dashboard includes RHIVE Blue brand color (#08137C)');

  // Static Test 1C: Mobile Project Intake & Verification PWA (Pure White Background + Zero Checkboxes)
  const verifyPath = path.join(__dirname, '..', 'public', 'verify.html');
  assert(fs.existsSync(verifyPath), 'Project Intake & Verification HTML exists in public/verify.html');
  const verifyHtml = fs.readFileSync(verifyPath, 'utf8');
  const verifyCheckbox = /<input[^>]*type=["']checkbox["']/i.test(verifyHtml);
  assert(!verifyCheckbox, 'Project Verification Form strictly adheres to NO CHECKBOX rule (Pure Quantum Switches)');
  assert(verifyHtml.includes('--bg: #FFFFFF;'), 'Project Verification Form features pure white background (#FFFFFF)');
  assert(verifyHtml.includes('--accent: #ec028b;'), 'Project Verification Form includes RHIVE Pink brand color (#ec028b)');
  assert(verifyHtml.includes('--primary: #08137C;'), 'Project Verification Form includes RHIVE Blue brand color (#08137C)');

  // Static Test 1D: V4 Cyberpunk Chamfered Super-App (Dialer, Mobile, AI Studio & PWA Service Worker)
  const dialerHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'dialer.html'), 'utf8');
  const mobileHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mobile.html'), 'utf8');
  const aiHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'ai.html'), 'utf8');
  const swJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

  assert(!/<input[^>]*type=["']checkbox["']/i.test(dialerHtml), 'dialer.html strictly adheres to NO CHECKBOX rule (Chamfered Quantum Switches)');
  assert(!/<input[^>]*type=["']checkbox["']/i.test(mobileHtml), 'mobile.html strictly adheres to NO CHECKBOX rule (Chamfered Quantum Switches)');
  assert(!/<input[^>]*type=["']checkbox["']/i.test(aiHtml), 'ai.html strictly adheres to NO CHECKBOX rule (Chamfered Quantum Switches)');
  assert(!swJs.includes('self.registration.unregister()'), 'public/sw.js keeps PWA Service Worker active for Pixel 8 & Pixel 11 XL');
  assert(dialerHtml.includes('clip-path: polygon'), 'dialer.html enforces 45-degree Cyberpunk Chamfer geometry');
  assert(dialerHtml.includes('googleAccountAvatar'), 'dialer.html features logged-in Google Account Avatar badge in ultra-slim 40px header');
  assert(dialerHtml.includes('outboundCallerIdSelect'), 'dialer.html includes JustCall-style Outbound Caller ID selector');
  assert(dialerHtml.includes('inAppGoogleChatPanel') && dialerHtml.includes('tabMeet') && dialerHtml.includes('tabNotes') && dialerHtml.includes('tabHoney'), 'dialer.html embeds In-App Google Chat, Meet, Notes & Dedicated Honey AI tabs');

  console.log(`\nSpawning local server on port ${TEST_PORT}...`);
  const serverPath = path.join(__dirname, '..', 'server.js');
  serverProc = spawn('node', [serverPath], {
    env: { ...process.env, PORT: String(TEST_PORT), NODE_ENV: 'test', GOOGLE_CHAT_WEBHOOK_URL: '' },
    cwd: path.join(__dirname, '..'),
    stdio: 'pipe'
  });

  const serverStdoutLog = [];
  serverProc.stdout.on('data', d => {
    const raw = d.toString();
    serverStdoutLog.push(raw);
    const s = raw.trim();
    if (s.includes('RUNNING ON PORT') || s.includes('READY')) {
      console.log('  [Server]', s);
    }
  });

  serverProc.stderr.on('data', d => {
    console.error('  [Server Error]', d.toString().trim());
  });

  // Wait for server to start listening (up to 30s)
  await new Promise((resolve, reject) => {
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts++;
      try {
        await axios.get(`http://localhost:${TEST_PORT}/health`);
        clearInterval(interval);
        resolve();
      } catch (err) {
        if (attempts > 60) {
          clearInterval(interval);
          reject(new Error('Server failed to start within 30 seconds'));
        }
      }
    }, 500);
  });

  // Test 2: Health Check & Multi-Model Architecture Audit
  try {
    const res = await axios.get(`http://localhost:${TEST_PORT}/health`);
    assert(res.status === 200 && res.data.status === 'ok', 'GET /health returns 200 OK');
    assert(res.data.revision === 'Rev 76' && res.data.version === '2.0.0', 'Health reports revision: Rev 76 (v2.0.0)');
    assert(res.data.spokenBrandPhonetic === 'R Hive (/ˈɑɹˌhaɪv/)' && res.data.agentTitle === 'AI Roof Specialist' && res.data.sotaVoiceOptimizations === true, 'Health confirms RHIVE IPA lock, AI Roof Specialist title & SOTA voice optimizations');
    assert(res.data.transferRingBridgeExists === true && res.data.invariantsCount === 25 && res.data.greetingShieldMs === 2500 && res.data.sustainedBargeInMs === 240, 'Health confirms transfer_ring_bridge.wav, 25 invariants, 2.5s greeting shield & 240ms sustained barge-in');
    assert(res.data.models?.decisionsAuditor === 'gemini-4-neon' && res.data.models?.goldfishVerifier === 'gemini-4-neon', 'Health reports direct Decisions API (gemini-4-neon) & Neon Goldfish (gemini-4-neon)');
    assert(res.data.promptApproxTokens > 500 && res.data.promptApproxTokens < 5000 && res.data.flashTtsWhispersEnabled === true && res.data.twilioMarkSyncEnabled === true && res.data.piiRedactionActive === true, `Health confirms compressed Honey prompt (${res.data.promptApproxTokens} tokens), Flash TTS whispers, Twilio mark sync & PII redaction`);
    assert(res.data.ambientCompositeLoaded === true, 'Health reports ambientCompositeLoaded: true');
    assert(res.data.dashboardAvailable === true, 'Health reports Executive Dashboard is available');
    assert(res.data.verifyAvailable === true, 'Health reports Project Verification PWA is available');
    assert(res.data.models && res.data.models.voiceEngine === 'gemini-4-live', 'Health reports Voice Engine: ' + res.data.models?.voiceEngine);
    assert(res.data.models && res.data.models.extendedThinking === 'gemini-3.8-live-extended-thinking', 'Health reports Extended Thinking: gemini-3.8-live-extended-thinking');
    assert(res.data.models && res.data.models.agenticWriting === 'gemini-3.8-flash', 'Health reports Agentic Writing & DISC: gemini-3.8-flash');
    assert(res.data.models && (res.data.models.reasoningInspector === 'gemini-3.8-flash' || res.data.models.reasoningInspector === 'gemini-3.5-flash-lite'), 'Health reports Sub-300ms Reasoning Inspector: ' + res.data.models?.reasoningInspector);
    assert(res.data.models && res.data.models.liveTranscription === 'gemini-transcribe-live-1', 'Health reports Bidirectional Streaming STT: ' + res.data.models?.liveTranscription);

    // Verify GET / serves the all-white dashboard or landing
    const dashRes = await axios.get(`http://localhost:${TEST_PORT}/`);
    assert(dashRes.status === 200 && (dashRes.data.includes('Executive Telephony Dashboard') || dashRes.data.includes('RHIVE')), 'GET / serves Rev 67 All-White Executive Dashboard');

  } catch(e) {
    assert(false, 'GET /health error: ' + e.message);
  }

  // Test 2C: Mobile Project Verification Route & API Endpoints
  try {
    const verifyPageRes = await axios.get(`http://localhost:${TEST_PORT}/verify`);
    assert(verifyPageRes.status === 200 && verifyPageRes.data.includes('Project Quote Intake & Verification'), 'GET /verify serves Project Intake & Verification HTML');

    const infoRes = await axios.get(`http://localhost:${TEST_PORT}/api/verify-info?phone=8014491451`);
    assert(infoRes.status === 200 && infoRes.data.phone !== undefined, 'GET /api/verify-info returns 200 and schema');

    const submitRes = await axios.post(`http://localhost:${TEST_PORT}/api/verify-email`, {
      phone: '8014491451',
      email: 'verified_tester@rhiveconstruction.com',
      priority: 'Fast Installation'
    });
    assert(submitRes.status === 200 && submitRes.data.success === true, 'POST /api/verify-email successfully verifies and clears 10-min timer');
  } catch(e) {
    assert(false, 'Verification endpoints error: ' + e.message);
  }

  // Test 2B: Dynamic Google Auth Config Endpoint (Zero Exposed PII / Zero Exposed Client Secret)
  try {
    const authConfig = await axios.get(`http://localhost:${TEST_PORT}/api/auth/config`);
    assert(authConfig.status === 200 && authConfig.data.whitelist === undefined && authConfig.data.personnel === undefined, 'GET /api/auth/config returns 200 without leaking whitelist/personnel PII');
    assert(authConfig.data.authEnabled === true, 'GET /api/auth/config reports authEnabled: true');
  } catch(e) {
    assert(false, 'GET /api/auth/config error: ' + e.message);
  }

  // Test 3: Auth Verify (Whitelist Gate)
  try {
    const authOk = await axios.post(`http://localhost:${TEST_PORT}/api/auth/verify`, {
      email: 'michael@rhiveconstruction.com',
      name: 'Michael Robinson'
    });
    assert(authOk.status === 200 && authOk.data.authorized === true, 'POST /api/auth/verify authorizes michael@rhiveconstruction.com');
  } catch(e) {
    assert(false, 'Auth verify error: ' + e.message);
  }

  // Test 3B: Auth Verify (Executive Passkey Bypass)
  try {
    const passkeyOk = await axios.post(`http://localhost:${TEST_PORT}/api/auth/verify`, {
      passkey: 'rhive2026'
    });
    assert(passkeyOk.status === 200 && passkeyOk.data.authorized === true, 'POST /api/auth/verify authorizes executive via rhive2026 passkey');
  } catch(e) {
    assert(false, 'Passkey verify error: ' + e.message);
  }

  // Test 4: Auth Reject (Unauthorized)
  try {
    await axios.post(`http://localhost:${TEST_PORT}/api/auth/verify`, {
      email: 'stranger@competitor.com',
      name: 'Unknown'
    });
    assert(false, 'Unauthorized user should have been rejected');
  } catch(e) {
    assert(e.response && e.response.status === 403, 'POST /api/auth/verify returns 403 Forbidden for unauthorized user');
  }

  // Test 5: Web Voice WebSocket Connection
  try {
    const ws = new WebSocket(`ws://localhost:${TEST_PORT}/web-voice-stream?userEmail=michael@rhiveconstruction.com`);
    const wsConnected = await new Promise((resolve) => {
      ws.on('open', () => {
        ws.close();
        resolve(true);
      });
      ws.on('error', () => resolve(false));
      setTimeout(() => resolve(false), 4000);
    });
    assert(wsConnected, 'WSS /web-voice-stream accepts WebSocket audio connection');
  } catch(e) {
    assert(false, 'WebSocket test error: ' + e.message);
  }

  // Test 6: Canonical Call Flows List with Rev 41 Enrichment
  try {
    const res = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/flows`);
    const flows = res.data.flows || [];
    assert(res.status === 200 && flows.length === 4, `GET /api/telephony/flows returns all 4 canonical flows (${flows.length}/4 found)`);
    
    // Rev 47 validation: IVR Option mapping, IVR Key, Operator Test Script, Planned Turns
    const allHaveIvr = flows.every(f => f.ivrOption && f.ivrKey !== undefined);
    assert(allHaveIvr, 'All 4 canonical flows enriched with IVR Key and Canonical Route mapping');

    const allHaveScripts = flows.every(f => f.operatorTestScript && f.operatorTestScript.length > 10);
    assert(allHaveScripts, 'All 4 canonical flows embed verbatim Operator Test Scripts for $0.00 Web Voice testing');

    const allHavePlannedTurns = flows.every(f => Array.isArray(f.plannedTurns) && f.plannedTurns.length >= 2);
    assert(allHavePlannedTurns, 'All 4 canonical flows specify discrete planned conversation turns');
  } catch(e) {
    assert(false, 'GET /api/telephony/flows error: ' + e.message);
  }

  // Test 7: Lock/Unlock Call Flow
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/flows/lock`, {
      flowId: 'flow_quotes_residential_commercial',
      isLocked: true
    });
    assert(res.status === 200 && res.data.success === true && res.data.isLocked === true, 'POST /api/telephony/flows/lock locks flow_quotes_residential_commercial');
  } catch(e) {
    assert(false, 'POST /api/telephony/flows/lock error: ' + e.message);
  }

  // Test 8: Explain Turn (Reasoning Inspector via Gemini 3.5 Flash-Lite)
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/explain-turn`, {
      turnText: 'Thank you for calling RHIVE Construction roofing specialists. Honey here, how can I assist you with your roofing project today?',
      callerContext: { test: true }
    });
    const exp = res.data.explanation || {};
    assert(res.status === 200 && exp.matchedRules && exp.matchedRules.length > 0, `POST /api/telephony/explain-turn (Gemini 3.5 Flash-Lite) returns matched rules & intent (${exp.detectedIntent})`);
  } catch(e) {
    assert(false, 'POST /api/telephony/explain-turn error: ' + e.message);
  }

  // Test 9: Replay Turn with Modified Directive (Gemini 3.5 Flash-Lite)
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/replay-turn`, {
      turnIndex: 1,
      conversationHistory: [{ role: 'caller', text: 'We have water dripping in our kitchen!' }],
      modifiedDirective: 'Reassure caller immediately and state our 3-hour arrival window with $150 fee per tarp location credited to repair.',
      callerPrompt: 'Water is dripping through our kitchen ceiling right now!'
    });
    assert(res.status === 200 && res.data.replayedText && res.data.success === true, 'POST /api/telephony/replay-turn (Gemini 3.5 Flash-Lite) generates replayed response');
  } catch(e) {
    assert(false, 'POST /api/telephony/replay-turn error: ' + e.message);
  }

  // Test 10: Simulate Call Flow with <20 Words Turn Economy (Gemini 3.5 Flash-Lite)
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/flows/simulate`, {
      flowId: 'flow_emergency_leaks_insurance_storm'
    });
    const sim = res.data.simulation || {};
    assert(res.status === 200 && sim.turns && sim.turns.length > 0, `POST /api/telephony/flows/simulate (Gemini 3.5 Flash-Lite) produces multi-turn dialogue (Score: ${sim.complianceScore}%)`);
    
    // Rev 47 Turn Economy check: Honey turns must be <= 25 words
    const honeyTurns = sim.turns.filter(t => t.speaker === 'Honey');
    const allConcise = honeyTurns.every(t => t.text.split(/\s+/).filter(Boolean).length <= 25);
    assert(allConcise, `Honey simulation turns adhere to concise conversational economy (<25 words per turn)`);
  } catch(e) {
    assert(false, 'POST /api/telephony/flows/simulate error: ' + e.message);
  }

  // Test 11: Propose Rule via Gemini 3.8 Flash Agentic Synthesis
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/propose-tuning`, {
      turnTranscript: 'Honey: Thanks for calling RHIVE! Are you looking for a residential or commercial quote today?',
      humanFeedback: 'When caller sounds in a hurry, skip straight to asking for their address and do not ask if it is residential or commercial.',
      userEmail: 'michael@rhiveconstruction.com'
    });
    const prop = res.data.proposal || {};
    assert(res.status === 200 && res.data.success === true && prop.proposedRule, `POST /api/telephony/propose-tuning (Gemini 3.8 Flash) synthesizes rule: "${(prop.proposedRule || '').substring(0, 45)}..."`);
  } catch(e) {
    assert(false, 'POST /api/telephony/propose-tuning error: ' + e.message);
  }

  // Test 12: Sequential Automated Test Suite Across All 4 Canonical Flows
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/test-all-flows`);
    assert(res.status === 200 && res.data.success === true, 'POST /api/telephony/test-all-flows returns HTTP 200 and success: true');
    assert(res.data.totalFlows === 4, `All 4 canonical flows simulated (found ${res.data.totalFlows})`);
    assert(res.data.allPassed === true, `All 4 flows pass regression check (avg compliance: ${res.data.averageCompliance}%)`);
  } catch(e) {
    assert(false, 'POST /api/telephony/test-all-flows error: ' + e.message);
  }

  // Test 13: Clean MP3 Hold Music (Zero Scratchiness, Infinite Native Loop)
  try {
    const res = await axios.get(`http://localhost:${TEST_PORT}/hold-music?option=3&callSid=TEST_CALL_123`);
    assert(res.status === 200 && res.data.includes('<Play loop="0">') && res.data.includes('rhive_hold_option3_operations.mp3'), 'GET /hold-music streams clean, pre-encoded MP3 with loop="0" (eliminates scratchy WAV slicing)');
  } catch(e) {
    assert(false, 'GET /hold-music error: ' + e.message);
  }

  // Test 14: Dual Speech & DTMF Screen Whisper (Say 1/2 or Press 1/2) with PBX Protection
  try {
    const res = await axios.get(`http://localhost:${TEST_PORT}/screen-whisper?target=Kara&callerName=Michael&invoiceNumber=4229&reason=Invoice&conf=RHIVE_CALL_123`);
    assert(res.status === 200, 'GET /screen-whisper returns 200 OK');
    assert(res.data.includes('input="dtmf speech"'), 'Screen whisper enables dual input="dtmf speech" (supports saying 1/2 or pressing 1/2)');
    assert(res.data.includes('Would you like to accept or reject?') && res.data.includes('Say accept or reject.'), 'Screen whisper conversationally asks strictly Accept or Reject (no third option)');
    assert(res.data.includes('<break time="150ms"/>'), 'Screen whisper injects +150ms settle pause on final prompt');
    assert(!res.data.includes('conf=RHIVE_CALL_123&amp;conf=') && !res.data.includes('conf=RHIVE_CALL_123,RHIVE_CALL_123'), 'Screen whisper does NOT duplicate conference name in actionUrl');
  } catch(e) {
    assert(false, 'GET /screen-whisper error: ' + e.message);
  }

  // Test 15: Screen Decision Joins Clean Conference (Zero Array/Comma Duplication)
  try {
    const res = await axios.post(`http://localhost:${TEST_PORT}/screen-decision?conf=RHIVE_TEST_CONF,RHIVE_TEST_CONF`, {
      Digits: '1'
    });
    assert(res.status === 200, 'POST /screen-decision returns 200 OK');
    assert(res.data.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true">RHIVE_TEST_CONF</Conference>'), 'Screen decision joins sanitized silent conference room (beep="false", waitUrl="", startConferenceOnEnter="true", endConferenceOnExit="true") without duplicate commas');
  } catch(e) {
    assert(false, 'POST /screen-decision error: ' + e.message);
  }

  // Test 16: Static MP3 Audio Delivery & Content-Type
  try {
    const res = await axios.get(`http://localhost:${TEST_PORT}/audio/rhive_hold_option3_operations.mp3`, {
      responseType: 'arraybuffer'
    });
    assert(res.status === 200 && res.headers['content-type'] === 'audio/mpeg', 'GET /audio/rhive_hold_option3_operations.mp3 serves clean audio/mpeg with caching');
    assert(res.data.length > 1000000, `Local MP3 payload verified (${(res.data.length / 1024 / 1024).toFixed(2)} MB)`);
  } catch(e) {
    assert(false, 'GET /audio/...mp3 error: ' + e.message);
  }

  // Test 17: V4 Super-App In-App Google Chat, Meet, Notes & Shared Drive Routing APIs
  try {
    const chatRes = await axios.get(`http://localhost:${TEST_PORT}/api/workspace/chat?channelId=space-field-ops`);
    assert(chatRes.status === 200 && chatRes.data.success === true && Array.isArray(chatRes.data.messages), 'GET /api/workspace/chat returns In-App Google Chat Spaces & DMs');

    const chatSendRes = await axios.post(`http://localhost:${TEST_PORT}/api/workspace/chat/send`, {
      channelId: 'space-field-ops',
      sender: 'Michael Robison',
      text: 'Verified flashing on Sandy project.',
      projectRef: 'Residential/Chad_Evenhuis_Sandy'
    });
    assert(chatSendRes.status === 200 && chatSendRes.data.success === true, 'POST /api/workspace/chat/send appends message and syncs project reference');

    const meetSnapRes = await axios.post(`http://localhost:${TEST_PORT}/api/workspace/meet/snap`, {
      projectCategory: 'Residential',
      projectFolder: 'Chad_Evenhuis_Sandy',
      caption: 'Valley_Flashing_Check.jpg'
    });
    assert(meetSnapRes.status === 200 && meetSnapRes.data.success === true && meetSnapRes.data.snapshot.driveFolderId === '1vkfdY4OYdljEevai3oZTGxUGSqytekSi', 'POST /api/workspace/meet/snap routes capture to Residential Shared Drive ID (1vkfdY4OYdljEevai3oZTGxUGSqytekSi)');

    const driveRes = await axios.get(`http://localhost:${TEST_PORT}/api/drive/projects`);
    assert(driveRes.status === 200 && driveRes.data.sharedDrive && driveRes.data.sharedDrive.commercialId === '1Vq4gODo_veMJUoE6KzOSTX-gc9EVXAU8', 'GET /api/drive/projects verifies Commercial (1Vq4g...XAU8) & Residential (1vkfd...ekSi) Shared Drive routing');

    const bindRes = await axios.post(`http://localhost:${TEST_PORT}/api/drive/bind-contact`, {
      name: 'Sarah Evenhuis',
      phone: '+18015550199',
      role: 'Additional Homeowner',
      category: 'Residential',
      projectFolder: 'Chad_Evenhuis_Sandy'
    });
    assert(bindRes.status === 200 && bindRes.data.success === true, 'POST /api/drive/bind-contact binds additional homeowner phone number to Residential project folder');

    const notesRes = await axios.get(`http://localhost:${TEST_PORT}/api/workspace/notes`);
    assert(notesRes.status === 200 && notesRes.data.success === true && Array.isArray(notesRes.data.notes), 'GET /api/workspace/notes returns In-App Notes & Pinned Checklists');

    const slotsRes = await axios.get(`http://localhost:${TEST_PORT}/api/calendar/route-slots`);
    assert(slotsRes.status === 200 && slotsRes.data.success === true && Array.isArray(slotsRes.data.slots), 'GET /api/calendar/route-slots returns Route-Optimized Google Calendar slots');

    // Test 18: V4.6 Past Calls, WebRTC Parent/Child Recording Proxy, Verbatim Transcripts & AI Post-Call SMS Action Generator
    const callsRes = await axios.get(`http://localhost:${TEST_PORT}/api/mobile/calls`);
    assert(callsRes.status === 200 && callsRes.data.success === true && callsRes.data.calls.length > 0, `GET /api/mobile/calls returns ${callsRes.data.calls.length} enriched call records with recordings & transcripts`);

    const jenniferCall = callsRes.data.calls.find(c => String(c.contact_phone || c.to || '').includes('4252310700')) || callsRes.data.calls[0];
    assert(jenniferCall && jenniferCall.has_recording === true && jenniferCall.recording_url, `Recent call (${jenniferCall?.contact_name}) has playable recording_url: ${jenniferCall?.recording_url}`);
    assert(jenniferCall && jenniferCall.transcript && jenniferCall.transcript.length > 40, `Recent call (${jenniferCall?.contact_name}) includes timestamped verbatim transcript`);

    const streamRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/recording-stream/CAab9d4132d01ba9703a9b169fbbb67ca2`, {
      responseType: 'arraybuffer'
    });
    assert(streamRes.status === 200 && (streamRes.headers['content-type'] || '').startsWith('audio/') && streamRes.data.byteLength > 1000, `GET /api/telephony/recording-stream/CAab9d4132d01ba9703a9b169fbbb67ca2 streams ${streamRes.data.byteLength} bytes of ${streamRes.headers['content-type']}`);

    const trRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/calls/CAab9d4132d01ba9703a9b169fbbb67ca2/transcript`);
    assert(trRes.status === 200 && trRes.data.success === true && trRes.data.transcript.includes('Monday at 12:20'), 'GET /api/telephony/calls/CAab9d4132d01ba9703a9b169fbbb67ca2/transcript returns verbatim Jennifer dialogue');

    const suggestRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/calls/CAab9d4132d01ba9703a9b169fbbb67ca2/suggest-sms?phone=+14252310700`);
    assert(suggestRes.status === 200 && suggestRes.data.firstName === 'Jennifer' && suggestRes.data.appointmentDateTime === 'Monday at 12:20 PM' && suggestRes.data.suggestedSms.startsWith('Hi Jennifer, we are messaging to confirm'), 'GET /api/telephony/calls/:callSid/suggest-sms extracts Jennifer + Monday at 12:20 PM + 1852 East Gentile Street and generates SMS confirmation');
  } catch (e) {
    assert(false, 'V4 Super-App API test error: ' + e.message);
  }

  // Test 19: V5.0 Zero-Dead-Air TwiML Rescue, Google AQuA Sentinel, Elephant-Goldfish Reviewer & Live Honey Audio Stream Proof
  try {
    const twimlRes = await axios.post(`http://localhost:${TEST_PORT}/twiml`, {
      CallSid: 'CA_TEST_TWIML_V5',
      From: '+18019284434',
      To: '+18398676637'
    });
    assert(
      twimlRes.status === 200 &&
      twimlRes.data.includes('/voice-stream-fallback') &&
      twimlRes.data.includes('<Redirect method="POST">') &&
      twimlRes.data.includes('<Play>') &&
      twimlRes.data.includes('/audio/transfer_ring.wav') &&
      twimlRes.data.indexOf('<Play>') < twimlRes.data.indexOf('<Connect>'),
      'POST /twiml plays 1 crisp inbound ring (/audio/transfer_ring.wav) before opening <Connect><Stream> and arms Zero-Dead-Air <Redirect> to /voice-stream-fallback'
    );

    const silentRescueRes = await axios.post(`http://localhost:${TEST_PORT}/voice-stream-fallback?callSid=CA_TEST_SILENT_RESCUE&caller=%2B18019284434`);
    assert(silentRescueRes.status === 200 && silentRescueRes.data.includes('<Gather') && silentRescueRes.data.includes('Google.en-US-Neural2-F'), 'POST /voice-stream-fallback rescues 0-audio-chunk caller immediately with Neural2-F intake (Zero Dead Air)');

    const aquaHealthRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/aqua-health`);
    assert(aquaHealthRes.status === 200 && aquaHealthRes.data.agentStatus === 'ANSWERING_READY' && aquaHealthRes.data.zeroDeadAirTwimlFallbackArmed === true, 'GET /api/telephony/aqua-health reports ANSWERING_READY and zeroDeadAirTwimlFallbackArmed: true');

    const aquaAuditRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CA_TEST_SILENT_AUDIT',
      callerPhone: '+18019284434',
      honeyAudioChunksSent: 0,
      durationSec: 20,
      geminiCloseReason: 'Simulated expired GEMINI_API_KEY handshake error'
    });
    assert(aquaAuditRes.status === 200 && aquaAuditRes.data.insight?.status === 'CRITICAL_SILENT_AGENT', 'POST /api/telephony/aqua-audit detects CRITICAL_SILENT_AGENT on 0-audio-frame calls');

    const egmRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/goldfish-review`, {
      flowName: 'Opening Greeting Audit',
      ruleOrPrompt: 'Hi, welcome to Ry-hive concierge! <break time="500ms"/> We are so happy to help you today!'
    });
    assert(egmRes.status === 200 && egmRes.data.verdict?.passed === false && egmRes.data.verdict?.blindSpots?.length >= 3, `POST /api/telephony/goldfish-review catches banned phrases, phonetic drift & SSML leak (${egmRes.data.verdict?.blindSpots?.length} blind spots caught)`);

    // Live End-to-End Honey Voice Synthesis Verification via /media-stream
    const liveCallSid = 'CA_TEST_LIVE_HONEY_V5';
    const liveAudioStats = await new Promise((resolve) => {
      let mediaFrames = 0;
      let firstAudioMs = null;
      const startedAt = Date.now();
      const ws = new WebSocket(`ws://localhost:${TEST_PORT}/media-stream`);
      const done = () => {
        try { ws.close(); } catch (_) {}
        resolve({ mediaFrames, firstAudioMs });
      };
      const timeout = setTimeout(done, 8500);

      ws.on('open', () => {
        ws.send(JSON.stringify({
          event: 'start',
          start: {
            streamSid: 'MZ_TEST_LIVE_HONEY_V5',
            callSid: liveCallSid,
            customParameters: {
              caller: '+18015550199',
              callSid: liveCallSid,
              agentType: 'intake',
              selection: 'direct_switchboard',
              selectionLabel: 'direct executive switchboard',
              ambient: 'none'
            }
          }
        }));
      });

      ws.on('message', (raw) => {
        try {
          const pkt = JSON.parse(raw.toString());
          if (pkt.event === 'media' && pkt.media && pkt.media.payload) {
            mediaFrames++;
            if (firstAudioMs === null) firstAudioMs = Date.now() - startedAt;
            if (mediaFrames >= 30) {
              clearTimeout(timeout);
              ws.send(JSON.stringify({ event: 'stop' }));
              setTimeout(done, 250);
            }
          }
        } catch (_) {}
      });

      ws.on('error', () => {
        clearTimeout(timeout);
        done();
      });
    });

    assert(liveAudioStats.mediaFrames >= 25, `Live Honey /media-stream synthesized ${liveAudioStats.mediaFrames} G.711u RTP audio frames via gemini-4-live (TTFA: ${liveAudioStats.firstAudioMs}ms)`);

    const postLiveFallbackRes = await axios.post(`http://localhost:${TEST_PORT}/voice-stream-fallback?callSid=${liveCallSid}&caller=%2B18015550199`);
    assert(postLiveFallbackRes.status === 200 && postLiveFallbackRes.data.includes('<Hangup/>') && !postLiveFallbackRes.data.includes('<Gather'), 'POST /voice-stream-fallback cleanly hangs up (<Hangup/>) after verified Honey spoken session');

    // Test 20: V5.5 Phase 2 & Phase 3 (Avalon Lexicon, ADK Sub-Agents, NON_BLOCKING Scheduling, AQuA Canary & Closed-Loop Self-Tune)
    assert(aiHtml.includes('aquaGoldfishSentinelBar'), 'ai.html embeds Chamfered Google AQuA + Elephant-Goldfish Live Sentinel Bar');

    const lexRes = await axios.post(`http://localhost:${TEST_PORT}/api/workspace/lexicon-normalize`, {
      text: "arhive roofing installed owen's cornering duration flex with shore nail on 1852 east gentle street in too illa"
    });
    assert(lexRes.status === 200 && lexRes.data.normalized.includes('RHIVE Construction') && lexRes.data.normalized.includes('Owens Corning Duration FLEX') && lexRes.data.normalized.includes('SureNail') && lexRes.data.normalized.includes('Gentile Street') && lexRes.data.normalized.includes('Tooele'), `POST /api/workspace/lexicon-normalize corrects 5 domain homophones: "${lexRes.data.normalized}"`);

    const subRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/subagents`);
    assert(subRes.status === 200 && Array.isArray(subRes.data.subagents) && subRes.data.subagents.length === 5 && subRes.data.subagents.some(s => s.id === 'municipal_code_and_signs') && subRes.data.nonBlockingToolScheduling?.verify_address === 'WHEN_IDLE' && subRes.data.nonBlockingToolScheduling?.update_caller_profile === 'SILENT', 'GET /api/telephony/subagents exposes 5 ADK specialist sub-agents (including municipal_code_and_signs) and NON_BLOCKING WHEN_IDLE/SILENT tool matrix');

    const canaryRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-canary`);
    assert(canaryRes.status === 200 && canaryRes.data.canaryStatus === 'LIVE_VOICE_VERIFIED' && canaryRes.data.handshakeLatencyMs > 0, `POST /api/telephony/aqua-canary verifies live Gemini 4 Live handshake (${canaryRes.data.handshakeLatencyMs}ms)`);

    const selfTuneRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-self-tune`, {});
    assert(selfTuneRes.status === 200 && selfTuneRes.data.goldfishColdAudit?.passed === true && selfTuneRes.data.readyForOneTapApproval === true, `POST /api/telephony/aqua-self-tune synthesizes cold-verified directive: "${(selfTuneRes.data.candidateDirective || '').substring(0, 52)}..."`);

    // Test 21: V6.1 "RHIVE's" IPA (/ˈɑɹˌhaɪvz/), "AI Roof Specialist", SOTA Live Voice, AQuA Clusters & 24/7 Moderator
    assert(aiHtml.includes('aquaConstellationDeck') && aiHtml.includes('aquaClusterMapCard') && aiHtml.includes('aquaInvariantsModeratorCard'), 'ai.html embeds Active AQuA Constellation Cluster Graph & 24/7 Moderator HUD');

    const settingsRes = await axios.get(`http://localhost:${TEST_PORT}/api/agent/live-settings`);
    assert(
      settingsRes.status === 200 &&
      settingsRes.data.systemInstruction.includes("R Hive's AI Roof Specialist") &&
      settingsRes.data.systemInstruction.includes('/ˈɑɹˌhaɪvz/') &&
      !settingsRes.data.systemInstruction.includes("Are-Hive") &&
      !settingsRes.data.systemInstruction.includes("AI Roofing Specialist") &&
      !settingsRes.data.systemInstruction.includes('Michael Robinson and our estimating team'),
      'GET /api/agent/live-settings enforces "RHIVE\'s AI Roof Specialist" + IPA (/ˈɑɹˌhaɪvz/) & zero pre-answer executive name-drops'
    );

    const rHiveNorm = await axios.post(`http://localhost:${TEST_PORT}/api/workspace/lexicon-normalize`, {
      text: "Hi! This is Honey! R Hive's AI Roof Specialist, how may I assist your call today?"
    });
    assert(
      rHiveNorm.status === 200 && rHiveNorm.data.normalized === "Hi! This is Honey! RHIVE's AI Roof Specialist, how may I assist your call today?",
      `Dual-layer phonetic mapper converts spoken "RHIVE's AI Roof Specialist" -> written "${rHiveNorm.data.normalized}"`
    );

    const clustersRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/aqua-clusters`);
    assert(
      clustersRes.status === 200 &&
      clustersRes.data.success === true &&
      Array.isArray(clustersRes.data.clusters) &&
      clustersRes.data.clusters.length === 6 &&
      clustersRes.data.sotaVoiceOptimizations?.model === 'gemini-4-live' &&
      clustersRes.data.sotaVoiceOptimizations?.languageCode === 'en-US' &&
      clustersRes.data.sotaVoiceOptimizations?.startOfSpeechSensitivity === 'START_SENSITIVITY_HIGH' &&
      clustersRes.data.sotaVoiceOptimizations?.endOfSpeechSensitivity === 'END_SENSITIVITY_LOW',
      'GET /api/telephony/aqua-clusters serves 6 live semantic clusters & SOTA asymmetric VAD voice config'
    );

    assert(
      aquaHealthRes.data.invariantsCount === 25 && aquaHealthRes.data.executiveSyncSpace === 'spaces/AAQACbeNsSM',
      'AQuA health exposes all 25 Must Invariants & 24/7 Omni-Swarm Command Center Space (spaces/AAQACbeNsSM)'
    );

    const driftAuditRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CA_TEST_DRIFT_18_INV',
      callerPhone: '+18015550199',
      honeyAudioChunksSent: 42,
      durationSec: 34,
      turns: [
        { role: 'assistant', text: "Hi! This is Honey with Rive's roofing! Slat board decking costs $78 per sheet and Michael will review your eleven thousand four hundred South address. What material do you prefer?" }
      ]
    });
    assert(
      driftAuditRes.status === 200 && (driftAuditRes.data.insight?.anomalies?.length || 0) >= 4,
      `18-Invariant + Neon Goldfish judge catches grouped grid, $78 price leak, material ask, name-drop & phonetic "Rive's" (${driftAuditRes.data.insight?.anomalies?.length} verified violations)`
    );

    const briefRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-daily-brief`, { dispatchChat: false });
    assert(
      briefRes.status === 200 && briefRes.data.success === true && briefRes.data.executiveSyncSpace === 'spaces/AAQACbeNsSM' && briefRes.data.brief?.chatCardText?.includes('HONEY 24/7 AQuA + DECISIONS + NEON GOLDFISH BRIEF') && briefRes.data.brief?.invariantsTotal === 25,
      'POST /api/telephony/aqua-daily-brief builds 25-invariant Command Center report with p50/p95 latency & Goldfish constellations'
    );

    const shieldRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/carrier-shield`);
    assert(
      shieldRes.status === 200 &&
      shieldRes.data.cnam?.displayName === 'RHIVE ROOFING' &&
      shieldRes.data.shakenStir?.attestationLevel === 'A' &&
      shieldRes.data.a2p10Dlc?.campaignStatus === 'VERIFIED' &&
      shieldRes.data.voiceIntegrity?.trustProductSid === 'BUca98fa7934f45c59d92b635b77ab0a42' &&
      shieldRes.data.voiceIntegrity?.status === 'twilio-approved' &&
      shieldRes.data.brandedCalling?.longDisplayName === 'RHIVE Construction Roofing' &&
      shieldRes.data.brandedCalling?.callReason === 'Roof Quote & Project Update',
      'GET /api/telephony/carrier-shield verifies 5-shield registry (CNAM, SHAKEN/STIR A, 10DLC, Voice Integrity, Branded Calling)'
    );

    const invJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'aqua_invariants.json'), 'utf8'));
    assert(
      Array.isArray(invJson.invariants) && invJson.invariants.length === 25 && invJson.invariants.some(i => i.id === 'I-24') && invJson.invariants.some(i => i.id === 'I-25') && fs.existsSync(path.join(__dirname, '..', 'docs', 'canary_port_17438876637_kit.md')),
      'Canonical tests/aqua_invariants.json (25 invariants, I-01..I-25) & docs/canary_port_17438876637_kit.md verified'
    );

    const tfRes = await axios.post(`http://localhost:${TEST_PORT}/transfer-fallback?target=Kara+Robinson&targetEntity=our+accounting+department&callerName=Esperanza+Vicente&callerPhone=SIM_TEST&callSid=SIM_TEST_TF`);
    assert(
      tfRes.status === 200 && tfRes.data.includes('<Connect>') && !tfRes.data.includes('&targetEntity='),
      'POST /transfer-fallback returns valid XML without ReferenceError or unescaped & entities (Error 12100 guard)'
    );

    // Multi-Angle Screen Whisper & Decision Test Matrix (7 Scenarios)
    const swMulti = await axios.get(`http://localhost:${TEST_PORT}/screen-whisper?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1`);
    const gatherMatches = (swMulti.data.match(/<Gather\b/g) || []).length;
    assert(
      swMulti.status === 200 && gatherMatches === 4 && swMulti.data.includes('noAnswer=true'),
      `Scenario G: /screen-whisper provides 4 consecutive <Gather> ring cycles (${gatherMatches} blocks, ~40s ring window)`
    );

    const pbxRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1`,
      { SpeechResult: 'Connecting to Kara at our Hive construction. Please note all calls may be recorded for quality and training purposes.' }
    );
    assert(
      pbxRes.status === 200 && pbxRes.data.includes('<Redirect method="POST">/screen-whisper?') && pbxRes.data.includes('pbxPassed=true') && !pbxRes.data.includes('<Hangup/>'),
      'Scenario A: /screen-decision absorbs JustCall 11s pre-ring PBX announcement without hanging up or triggering fallback'
    );

    const helloRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1`,
      { SpeechResult: 'Hello?' }
    );
    assert(
      helloRes.status === 200 && helloRes.data.includes('<Gather') && helloRes.data.includes('Joe with S R S') && helloRes.data.includes('Active project invoice inquiry') && !helloRes.data.includes('<Hangup/>'),
      'Scenario B: When Kara answers saying "Hello?", agent immediately briefs her on who is calling (Joe with S R S) & why without hanging up'
    );

    const whoRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1&retry=1`,
      { SpeechResult: "Who is it and what's going on?" }
    );
    assert(
      whoRes.status === 200 && whoRes.data.includes('<Gather') && whoRes.data.includes('Joe with S R S') && !whoRes.data.includes('<Hangup/>'),
      'Scenario C: When Kara asks "Who is it and what\'s going on?", agent repeats caller identity & reason and awaits decision'
    );

    const connectVoiceRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1&retry=2`,
      { SpeechResult: 'Connect me' }
    );
    assert(
      connectVoiceRes.status === 200 &&
      connectVoiceRes.data.includes('/audio/bridge_chime.wav') &&
      connectVoiceRes.data.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true">RHIVE_JOE_1</Conference>') &&
      !connectVoiceRes.data.includes('transfer_ring_bridge.wav'),
      'Scenario D: When Kara says "Connect me", agent announces connection + plays "di-ding!" bridge chime and joins <Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true">RHIVE_JOE_1</Conference>'
    );

    const disregardRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1&retry=2`,
      { SpeechResult: 'Disregard' }
    );
    assert(
      disregardRes.status === 200 && disregardRes.data.includes('letting them know you are busy right now') && disregardRes.data.includes('<Hangup/>'),
      'Scenario E: When Kara says "Disregard", agent hangs up screening leg and routes caller to /transfer-fallback'
    );

    const vmRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Joe&companyName=SRS&reason=Active+project+invoice+inquiry&conf=RHIVE_JOE_1&callSid=SIM_JOE_1`,
      { SpeechResult: 'Please leave a message after the tone.' }
    );
    assert(
      vmRes.status === 200 && vmRes.data.includes('<Hangup/>') && !vmRes.data.includes('<Conference>'),
      'Scenario F: Voicemail greeting detector cleanly hangs up screening leg and triggers /transfer-fallback'
    );

    // V6.5 Silent VIP Commercial Account Fast-Pass, Privacy Shield, U-N-P-H-C Phonetics & English-Only Lock Tests
    const vipDirRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/vip-directory`);
    assert(
      vipDirRes.status === 200 && vipDirRes.data.success === true && vipDirRes.data.commercialSeedsCount >= 12 && vipDirRes.data.privacyShieldMode === 'SILENT_PASS_THROUGH_ZERO_DISCLOSURE',
      `GET /api/telephony/vip-directory indexes ${vipDirRes.data.commercialSeedsCount} commercial VIP seeds + ${vipDirRes.data.googleContactsCount} Google Contacts (Privacy Shield active)`
    );

    const gregUnphcRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/vip-match`, {
      callerName: 'Greg',
      companyName: 'Utah Nonprofit Housing Corporation',
      propertyAddress: 'Dominguez Park',
      reason: 'Estimate for a roof leak at Dominguez LP 1'
    });
    assert(
      gregUnphcRes.status === 200 && gregUnphcRes.data.matched === true && gregUnphcRes.data.tier === 'VIP_COMMERCIAL' && gregUnphcRes.data.canonicalCode === 'UNPHC' && gregUnphcRes.data.privacyShield === true,
      `VIP Matcher silently identifies Greg / Utah Nonprofit Housing Corporation / Dominguez Park -> ${gregUnphcRes.data.accountName} (Target: ${gregUnphcRes.data.preferredTarget}, Privacy Shield ON)`
    );

    const unphcAcronymRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/vip-match`, {
      transcript: 'Hi this is Greg from U N P H C calling for Kara'
    });
    assert(
      unphcAcronymRes.status === 200 && unphcAcronymRes.data.matched === true && unphcAcronymRes.data.canonicalCode === 'UNPHC' && unphcAcronymRes.data.preferredTarget === 'kara',
      'VIP Matcher recognizes letter-by-letter "U N P H C" pronunciation and routes straight to Kara'
    );

    const gregPhoneRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/vip-match`, {
      phone: '+13852598179'
    });
    assert(
      gregPhoneRes.status === 200 && gregPhoneRes.data.matched === true && gregPhoneRes.data.canonicalCode === 'UNPHC' && gregPhoneRes.data.privacyShield === true,
      'VIP Matcher silently recognizes Greg Wright Caller ID (+13852598179) without verbal verification'
    );

    const zohoBlockRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/vip-match`, {
      callerName: 'Srinivas',
      companyName: 'Zoho',
      reason: 'software sales pitch'
    });
    assert(
      zohoBlockRes.status === 200 && zohoBlockRes.data.matched === false && zohoBlockRes.data.isSolicitor === true,
      'Solicitor Quarantine blocks Zoho cold-sales caller from VIP Fast-Pass'
    );

    const unphcLexRes = await axios.post(`http://localhost:${TEST_PORT}/api/workspace/lexicon-normalize`, {
      text: 'Greg from u n p h c called about the manges park'
    });
    assert(
      unphcLexRes.status === 200 && unphcLexRes.data.normalized.includes('UNPHC') && unphcLexRes.data.normalized.includes('Dominguez Park'),
      `Lexicon normalizes "u n p h c" & "the manges park" -> "${unphcLexRes.data.normalized}"`
    );

    assert(
      settingsRes.data.bargeInSensitivity === 2200 &&
      settingsRes.data.systemInstruction.includes('ABSOLUTE ENGLISH-ONLY DEFAULT LOCK') &&
      (settingsRes.data.systemInstruction.includes('INTENTIONAL BILINGUAL SPANISH SWITCHING') || settingsRes.data.systemInstruction.includes('explicitly requests Spanish')) &&
      settingsRes.data.systemInstruction.includes('PRIVACY INVARIANT') &&
      settingsRes.data.systemInstruction.includes('GLOBAL VOCABULARY LOCK') &&
      (settingsRes.data.systemInstruction.includes('ANTI-SOLICITATION & ANTI-STONEWALL ESCALATION VALVE') ||
        (settingsRes.data.systemInstruction.includes('ANTI-SOLICITATION & ESCALATION VALVE') && settingsRes.data.systemInstruction.includes('NEVER demand a street address'))),
      'Honey systemInstruction enforces 2200 barge-in gate, Global Vocabulary Lock, Anti-Solicitation Gate (no street address required to transfer), English-Only Lock & VIP Privacy Shield'
    );

    // V6.6 24/7 After-Hours Screening Sequence, UNPHC TTS, Reject/Deny Pull-Off-Hold, Sanitized Fallback & Zero Premature SMS
    const afterHoursWhisper = await axios.get(
      `http://localhost:${TEST_PORT}/screen-whisper?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&reason=your+call&vipNote=They+are+a+VIP+commercial+account.&afterHours=true&conf=RHIVE_SUSAN_1&callSid=SIM_SUSAN_1`
    );
    assert(
      afterHoursWhisper.status === 200 &&
      afterHoursWhisper.data.includes('after-hours call') &&
      afterHoursWhisper.data.includes('U N P H C') &&
      afterHoursWhisper.data.includes('VIP commercial account') &&
      afterHoursWhisper.data.includes('Would you like to accept or reject?'),
      'After-hours /screen-whisper announces after-hours call conversationally, pronounces "U N P H C" letter-by-letter, shares VIP status privately, and prompts strictly accept or reject'
    );

    const rejectRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&reason=your+call&conf=RHIVE_SUSAN_1&callSid=SIM_SUSAN_1`,
      { SpeechResult: 'Reject the call' }
    );
    const denyRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&reason=your+call&conf=RHIVE_SUSAN_1&callSid=SIM_SUSAN_1`,
      { SpeechResult: 'Deny' }
    );
    const phoneAskRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&callerPhone=%2B18019284434&reason=your+call&conf=RHIVE_SUSAN_1&callSid=SIM_SUSAN_1`,
      { SpeechResult: "What's their phone number?" }
    );
    assert(
      rejectRes.data.includes('<Hangup/>') &&
      denyRes.data.includes('<Hangup/>') &&
      phoneAskRes.data.includes('<Gather') &&
      phoneAskRes.data.includes('U N P H C') &&
      phoneAskRes.data.includes('8 0 1 9 2 8 4 4 3 4') &&
      !phoneAskRes.data.includes('<Hangup/>'),
      '24/7 Screening AI handles "Reject"/"Deny" (immediate pull off hold to Honey) AND answers "What\'s their phone number?" with U N P H C TTS while keeping caller on hold'
    );

    const sanitizedFallbackRes = await axios.post(
      `http://localhost:${TEST_PORT}/transfer-fallback?target=Kara+Robinson&callerName=Susan&companyName=UNPHC&callerPhone=SIM_SUSAN&callSid=SIM_SUSAN_TF&reason=VIP+Account+Direct+Transfer`
    );
    assert(
      sanitizedFallbackRes.status === 200 &&
      sanitizedFallbackRes.data.includes('<Connect>') &&
      sanitizedFallbackRes.data.includes('name="ambient" value="none"') &&
      sanitizedFallbackRes.data.includes('name="departmentLabel" value="our operations team"') &&
      sanitizedFallbackRes.data.includes('name="reason" value="your call"') &&
      !sanitizedFallbackRes.data.includes('VIP Account Direct Transfer'),
      'POST /transfer-fallback enforces ambient="none", defaults non-billing Kara calls to "our operations team", strips VIP/Direct Transfer tags & zero premature SMS'
    );

    const hangupScreenStatus = await axios.post(
      `http://localhost:${TEST_PORT}/screen-status-callback?callSid=SIM_UNACCEPTED_1&conf=RHIVE_SIM_1`,
      { CallStatus: 'completed' }
    );
    assert(
      hangupScreenStatus.status === 200 && hangupScreenStatus.data.includes('<Response/>'),
      'POST /screen-status-callback cleanly handles specialist hangup/decline without accepting (pulls caller off hold)'
    );

    // V1.9.7 (Rev 75) Ring-Ring Bridge WAV, StirVerstat + 3s Dedupe, Decisions API (18 Invariants) & Goldfish Global Ban
    const bridgeWavRes = await axios.get(`http://localhost:${TEST_PORT}/audio/transfer_ring_bridge.wav`, { responseType: 'arraybuffer' });
    assert(
      bridgeWavRes.status === 200 && bridgeWavRes.headers['content-type'] === 'audio/wav' && bridgeWavRes.data.length >= 29000,
      `GET /audio/transfer_ring_bridge.wav serves crisp 1.85s ring-ring bridge earcon (${bridgeWavRes.data.length} bytes)`
    );

    const stirLeg1 = await axios.post(`http://localhost:${TEST_PORT}/twiml`, {
      CallSid: 'CA_TEST_DEDUPE_1',
      From: '+14355551234',
      To: '+18398676637',
      StirVerstat: 'TN-Validation-Passed-A'
    });
    const stirLeg2 = await axios.post(`http://localhost:${TEST_PORT}/twiml`, {
      CallSid: 'CA_TEST_DEDUPE_2',
      From: '+14355551234',
      To: '+18398676637',
      StirVerstat: 'TN-Validation-Passed-A'
    });
    assert(
      stirLeg1.data.includes('name="stirVerstat" value="TN-Validation-Passed-A"') &&
      stirLeg1.data.includes('name="isDuplicateLeg" value="false"') &&
      stirLeg2.data.includes('name="isDuplicateLeg" value="true"'),
      'POST /twiml captures carrier StirVerstat and debounces simultaneous <3s JustCall duplicate call legs (eliminates Error 21220 & duplicate SMS)'
    );

    const decisionsAuditRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/decisions-audit`, {
      callSid: 'CA_TEST_DECISIONS_REV75',
      callerPhone: '+14352223250',
      stirVerstat: 'TN-Validation-Failed-C',
      durationSec: 40,
      isFallbackResume: true,
      bargeInCount: 1,
      falseBargeInRecoveredCount: 0,
      turns: [
        { role: 'user', text: 'Hi, this is Business Listing Specialists calling because your Google Business Profile is flagged and not showing up on Google search.' },
        { role: 'assistant', text: "Thanks for calling RHIVE Construction! I'd be happy to help you with our VIP protocol!" }
      ]
    });
    const dViolationIds = (decisionsAuditRes.data.audit?.violations || []).map(v => v.id);
    assert(
      decisionsAuditRes.status === 200 &&
      decisionsAuditRes.data.schema?.invariantsCount === 25 &&
      decisionsAuditRes.data.audit?.scamRobocallDetected === true &&
      dViolationIds.includes('I-15') &&
      dViolationIds.includes('I-16') &&
      dViolationIds.includes('I-17'),
      `POST /api/telephony/decisions-audit (25 invariants) catches scam robocall + I-15/I-16/I-17 (${dViolationIds.join(', ')})`
    );

    const gfBanRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/goldfish-review`, {
      ruleOrPrompt: "I'd be happy to help you using our VIP protocol fast-pass!"
    });
    assert(
      gfBanRes.status === 200 && gfBanRes.data.verdict?.passed === false && (gfBanRes.data.verdict?.blindSpots?.length || 0) >= 2,
      `POST /api/telephony/goldfish-review rejects banned "help", "happy to", and "VIP protocol" leaks (${gfBanRes.data.verdict?.blindSpots?.length} findings)`
    );

    // V2.0 (Rev 76) Prompt Diet, Mobile Redirect Shell, PII Redaction, Whisper Route & Nightly Sweep Checks
    const mobileFileBytes = fs.statSync(path.join(__dirname, '..', 'public', 'mobile.html')).size;
    assert(mobileFileBytes < 2000 && fs.readFileSync(path.join(__dirname, '..', 'public', 'mobile.html'), 'utf8').includes('/dialer.html'), `public/mobile.html is thin canonical redirect shell (${mobileFileBytes} bytes -> /dialer.html)`);

    const unauthVipRes = await axios.get(`http://localhost:${TEST_PORT}/api/telephony/vip-directory`);
    assert(
      unauthVipRes.status === 200 &&
      unauthVipRes.data.piiRedacted === true &&
      unauthVipRes.data.commercialDriveFolders === undefined &&
      unauthVipRes.data.residentialDriveFolders === undefined &&
      typeof unauthVipRes.data.commercialDriveFoldersCount === 'number',
      'Unauthenticated GET /api/telephony/vip-directory redacts PII folder/contact arrays while preserving counts'
    );

    const missingWhisperRes = await axios.get(`http://localhost:${TEST_PORT}/audio/whisper/nonexistent_clip_id.wav`, { validateStatus: () => true });
    assert(missingWhisperRes.status === 404, 'GET /audio/whisper/:clipId.wav returns 404 cleanly on unknown/expired clip');

    const sweepDryRes = await axios.post(
      `http://localhost:${TEST_PORT}/api/telephony/aqua-nightly-sweep`,
      { dryRun: true, limit: 3 },
      { headers: { 'X-Rhive-Scheduler-Token': 'local-test-scheduler-token' } }
    );
    assert(
      sweepDryRes.status === 200 && sweepDryRes.data.success === true && sweepDryRes.data.dryRun === true,
      `POST /api/telephony/aqua-nightly-sweep dryRun succeeds (recordingsAudited: ${sweepDryRes.data.recordingsAudited})`
    );

    // Rev 77 Screening Gate, Fuzzy VIP Account Matching, Anti-Spam Expansion & Orphan Disconnect Guard
    const { matchVipOrCustomer, evaluateTransferAttempt } = require('../services/vipDirectory');
    const { detectScamRobocallText } = require('../services/decisionsAuditor');

    const fuzzyUmphc = matchVipOrCustomer({ companyName: 'UMPHC' });
    const fuzzyWoodman = matchVipOrCustomer({ reason: 'calling from Woodman Construction' });
    const fuzzyGarf = matchVipOrCustomer({ companyName: 'Ken Garf' });
    assert(
      fuzzyUmphc.matched === true && fuzzyUmphc.matchConfidence === 'fuzzy' && fuzzyUmphc.canonicalCode === 'UNPHC' &&
      fuzzyWoodman.matched === true && fuzzyWoodman.matchConfidence === 'fuzzy' && fuzzyWoodman.canonicalCode === 'Wadman Corp' &&
      fuzzyGarf.matched === true && fuzzyGarf.matchConfidence === 'fuzzy' && fuzzyGarf.canonicalCode === 'Ken Garff West Valley',
      'VIP Matcher catches unclear/phonetic account names ("UMPHC", "Woodman", "Ken Garf") with matchConfidence="fuzzy"'
    );

    const privLineMatch = matchVipOrCustomer({ phone: '+17275376637', reason: 'transfer me to Michael' });
    const cellLineMatch = matchVipOrCustomer({ phone: '+18019284434', reason: 'transfer me to Kara' });
    assert(
      privLineMatch.matched === false && cellLineMatch.matched === false,
      'Internal test numbers (+17275376637, +18019284434) NEVER trigger stale VIP auto-bypass by phone number'
    );

    assert(
      detectScamRobocallText('We offer exclusive roofing leads and appointment setting').isScamRobocall === true &&
      detectScamRobocallText('Pre-qualified for a merchant cash advance today').isScamRobocall === true &&
      detectScamRobocallText('Improve your google ads ranking right now').isScamRobocall === true,
      'Anti-spam detectScamRobocallText blocks roofing leads, merchant cash advance, google ads & appointment setting pitches'
    );

    const attempt1Gate = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { targetSpecialist: 'michael', askedForPerson: 'michael', bypassScreening: true, reason: 'speak to michael' },
      callerSpokenText: 'Can you transfer me to Michael?',
      sessionData: {}
    });
    const attempt2Unclear = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: attempt1Gate.screeningAttempts,
      args: { callerName: 'Dave', bypassScreening: true, reason: "uh yeah it's Dave from Woodman" },
      callerSpokenText: "Can you transfer me to Michael? uh yeah it's Dave from Woodman",
      sessionData: {}
    });
    assert(
      attempt1Gate.shouldEnforceAttempt1Screening === true &&
      attempt2Unclear.shouldEnforceAttempt1Screening === false &&
      attempt2Unclear.vipMatch.matched === true &&
      attempt2Unclear.vipMatch.matchConfidence === 'fuzzy',
      'Attempt-1 enforces 1-question check even with bypassScreening=true; Attempt-2 passes unclear "Dave from Woodman" cleanly via fuzzy match'
    );

    await axios.post(`http://localhost:${TEST_PORT}/status-callback`, {
      CallSid: 'SIM_DISCONNECT_1',
      From: '+17275376637',
      CallStatus: 'completed',
      CallDuration: '20'
    });
    const ghostScreenRes = await axios.post(
      `http://localhost:${TEST_PORT}/screen-decision?target=Kara+Robinson&callerName=Michael&conf=RHIVE_SIM_DISCONNECT_1&callSid=SIM_DISCONNECT_1`,
      { SpeechResult: 'hello, can you hear me?' }
    );
    assert(
      ghostScreenRes.status === 200 &&
      ghostScreenRes.data.includes('caller disconnected while holding') &&
      ghostScreenRes.data.includes('<Hangup/>') &&
      !ghostScreenRes.data.includes('Say connect'),
      'POST /screen-decision immediately hangs up with disconnect notice when inbound caller already hung up (prevents ghost briefing & 400 warning)'
    );

    const outlanderTurn1 = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { targetSpecialist: 'michael', askedForPerson: 'michael', reason: 'speak to michael' },
      callerSpokenText: 'Can you transfer me to Michael in the office?',
      sessionData: {},
      selection: 'direct_switchboard'
    });
    const outlanderTurn2 = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: {
        targetSpecialist: 'michael',
        askedForPerson: 'michael',
        callerName: 'Outlander',
        propertyAddress: '45th Street',
        reason: '45th Street property quote'
      },
      callerSpokenText: "Can you transfer me to Michael in the office? This is Outlander calling about the 45th Street property quote",
      sessionData: {},
      selection: 'direct_switchboard'
    });
    const pureQuoteCaller = evaluateTransferAttempt({
      callerPhone: '+14355559999',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { callerName: 'John Smith', reason: 'new roof quote' },
      callerSpokenText: 'Hi I want a quote for a new roof',
      sessionData: {},
      selection: 'direct_switchboard'
    });
    assert(
      outlanderTurn1.shouldEnforceAttempt1Screening === true &&
      outlanderTurn2.shouldEnforceAttempt1Screening === false &&
      outlanderTurn2.shouldRouteToQuoteFallback === false &&
      pureQuoteCaller.shouldRouteToQuoteFallback === true,
      'Outlander 45th Street screened direct-transfer passes straight through to hold + dial (never hijacked by quote fallback), while general quote callers still get 3 callback options'
    );

    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const intakeSrc = fs.readFileSync(path.join(__dirname, '..', 'prompts', 'honeyIntake.js'), 'utf8');
    const deployPs1Src = fs.readFileSync(path.join(__dirname, '..', 'deploy_honey_live.ps1'), 'utf8');
    const flashWhisperSrc = fs.readFileSync(path.join(__dirname, '..', 'services', 'flashTtsWhisper.js'), 'utf8');
    assert(
      intakeSrc.includes('light, bright, genuinely warm, friendly') &&
      intakeSrc.includes('~1.08x–1.12x') &&
      intakeSrc.includes('CALL-WIDE MEMORY & VERIFICATION RULE') &&
      intakeSrc.toLowerCase().includes('this call is recorded for quality') &&
      !intakeSrc.includes('on a recorded line') &&
      intakeSrc.includes("R Hive's AI Roof Specialist") &&
      serverSrc.includes('temperature: 0.75') &&
      serverSrc.includes('isSoloProfileUpdate') &&
      serverSrc.includes('POST_CALL_SMS_DELAY_MS') &&
      serverSrc.includes('schedulePostCallCustomerSms') &&
      serverSrc.includes('flushDeferredCustomerSms') &&
      serverSrc.includes('Our office is closed right now') &&
      serverSrc.includes('text you now, follow up when') &&
      serverSrc.includes('book a 15-minute call—which works best?') &&
      serverSrc.includes('Are there any other details') &&
      serverSrc.includes('add to the message?') &&
      serverSrc.includes('15-minute phone call on their calendar and have you scheduled for') &&
      serverSrc.includes('update_callback_details') &&
      serverSrc.includes('preBargeInRingBuffer') &&
      !serverSrc.includes("matched.folder : 'Chad_Evenhuis_Sandy'"),
      'Voice prosody tuned (light, warm, friendly ~1.08x-1.12x, temp 0.75), preBargeInRingBuffer active, zero Chad/0.94 mock fallback, 45s SMS delay, and 15-min phone call calendar clarity verified'
    );

    // OmniVoice Adaptive Screening Memory, Handoff Sync & Post-Reject Fallback Continuity Checks
    const homegrownTurn1 = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { targetSpecialist: 'michael', askedForPerson: 'michael', propertyAddress: 'Homegrown property', reason: 'speak to michael about Homegrown property' },
      callerSpokenText: 'Hi Honey, I needed to speak to Michael in the office about the Homegrown property.',
      sessionData: {},
      selection: 'direct_switchboard'
    });
    const nameOnlyTurn1 = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { callerName: 'Joseph', targetSpecialist: 'michael', askedForPerson: 'michael', reason: 'speak to michael' },
      callerSpokenText: 'Hi, this is Joseph calling for Michael.',
      sessionData: {},
      selection: 'direct_switchboard'
    });
    const homegrownTurn2 = evaluateTransferAttempt({
      callerPhone: '+17275376637',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { callerName: 'Joseph', targetSpecialist: 'michael', askedForPerson: 'michael', propertyAddress: 'Homegrown property', reason: 'speak to michael' },
      callerSpokenText: 'This is Joseph with the Homegrown property.',
      sessionData: {},
      selection: 'direct_switchboard'
    });
    assert(
      homegrownTurn1.shouldEnforceAttempt1Screening === true &&
      homegrownTurn1.missingFields.includes('callerName') &&
      homegrownTurn1.screeningQuestion.includes('Homegrown property') &&
      !homegrownTurn1.screeningQuestion.toLowerCase().includes('what company or property') &&
      nameOnlyTurn1.shouldEnforceAttempt1Screening === true &&
      !nameOnlyTurn1.screeningQuestion.toLowerCase().includes('who may i say is calling') &&
      homegrownTurn2.shouldEnforceAttempt1Screening === false,
      'Adaptive screening remembers already-given property/name across turns and asks ONLY for missing info'
    );

    const tfWithRescueRes = await axios.post(
      `http://localhost:${TEST_PORT}/transfer-fallback?target=Michael+Robinson&targetEntity=Michael&departmentLabel=our+project+design+team&callerName=Joseph&propertyAddress=Homegrown+property&callerPhone=SIM_JOSEPH&callSid=SIM_JOSEPH_TF&reason=Speaking+about+the+Homegrown+property`
    );
    const tfRescue0FramesRes = await axios.post(
      `http://localhost:${TEST_PORT}/transfer-fallback-rescue?target=Michael+Robinson&targetEntity=Michael&departmentLabel=our+project+design+team&callerName=Joseph&propertyAddress=Homegrown+property&callerPhone=%2B17275376637&callSid=SIM_TF_ZERO_FRAMES&reason=Speaking+about+the+Homegrown+property`
    );
    assert(
      tfWithRescueRes.status === 200 &&
      tfWithRescueRes.data.includes('/transfer-fallback-rescue') &&
      !tfWithRescueRes.data.includes('&targetEntity=') &&
      tfRescue0FramesRes.status === 200 &&
      tfRescue0FramesRes.data.includes('<Gather') &&
      tfRescue0FramesRes.data.includes('/fallback-decision') &&
      tfRescue0FramesRes.data.includes('Joseph') &&
      tfRescue0FramesRes.data.includes('Michael') &&
      tfRescue0FramesRes.data.includes('Homegrown property') &&
      !tfRescue0FramesRes.data.includes('<Dial') &&
      !tfRescue0FramesRes.data.includes('Thanks for calling'),
      'POST /transfer-fallback arms /transfer-fallback-rescue which continues seamlessly with Joseph/Homegrown property/Michael options if Gemini Live stalls at 0 frames'
    );

    assert(
      serverSrc.includes('this.pendingTransferAudioBaseline') &&
      serverSrc.includes('handoffAudioProduced') &&
      serverSrc.includes('alreadySpokeHandoff') &&
      serverSrc.includes('suppressPostToolTransferAudio') &&
      !intakeSrc.includes('Say "Of course! Hold for just a moment while I connect you right now."') &&
      serverSrc.includes('Promise.resolve(this.geminiSession.sendClientContent') &&
      serverSrc.includes('const savedResumptionHandle = null;') &&
      serverSrc.includes('!sessionData.isFallbackResume') &&
      serverSrc.includes('completedFallbackLegs'),
      'Source invariants verified: post-tool handoff audio gate, single-script transfer guard, sync sendClientContent Promise.resolve guard, clean fallback session init, completedFallbackLegs tracking & SMS Cost Guard fallback exemption'
    );

    // =========================================================================
    // V2.1 AUDIT REGRESSION SUITE (G2P Email/Domain, Calendar Privacy & Alerts,
    // Auto-Goodbye/Solicitor Guards, Instant Transfer Bridge & Cornerstone Flow)
    // =========================================================================
    const { applyG2pBrandLock, normalizeRoofingTranscript, SPECIALIST_SUBAGENTS } = require('../services/roofingLexicon');
    const { SOLICITOR_KEYWORD_REGEX } = require('../services/vipDirectory');

    // 1. applyG2pBrandLock email & domain rewrites + tool output / Flash TTS G2P wiring
    const g2pSample = applyG2pBrandLock('Email info@rhiveconstruction.com or office@rhiveconstruction.com or visit https://rhiveconstruction.com for RHIVE, rhive, and r-hive\'s quotes.');
    assert(
      g2pSample.includes('info at Arr Hive construction dot com') &&
      g2pSample.includes('office at Arr Hive construction dot com') &&
      g2pSample.includes('Arr Hive construction dot com') &&
      g2pSample.includes("Arr Hive's") &&
      normalizeRoofingTranscript("Arr Hive's AI Roof Specialist") === "RHIVE's AI Roof Specialist" &&
      !g2pSample.includes('@rhiveconstruction.com') &&
      !g2pSample.includes('https://rhiveconstruction.com') &&
      serverSrc.includes('applyG2pToToolOutput(result)') &&
      flashWhisperSrc.includes('applyG2pBrandLock'),
      `applyG2pBrandLock converts info@/office@/domain & brand variants phonetically ("Arr Hive") and wires tool outputs + Flash TTS whispers`
    );

    // 2. Calendar privacy separation, specialist notifications, non-self-to-self staff SMS,
    //    live Michael & Kara free/busy, update_callback_details, America/Denver DST & emailNotice
    const callbackBlockStart = serverSrc.indexOf('const calDescriptionLines = [');
    const callbackBlock = callbackBlockStart > -1 ? serverSrc.slice(callbackBlockStart, callbackBlockStart + 1200) : '';
    const inspBlockStart = serverSrc.indexOf("'RHIVE CONSTRUCTION — CERTIFIED ROOF INSPECTION'");
    const inspBlock = inspBlockStart > -1 ? serverSrc.slice(inspBlockStart, inspBlockStart + 1600) : '';
    assert(
      callbackBlock.length > 0 &&
      inspBlock.length > 0 &&
      !callbackBlock.includes('TWILIO_DRIVE_FOLDER_ID') &&
      !callbackBlock.includes('$78.13') &&
      !callbackBlock.includes('DISC Profile') &&
      !callbackBlock.includes('Swarm Engine') &&
      !callbackBlock.includes('fallback)') &&
      !inspBlock.includes('TWILIO_DRIVE_FOLDER_ID') &&
      !inspBlock.includes('$78.13') &&
      !inspBlock.includes('DISC Profile') &&
      !inspBlock.includes('Swarm Engine') &&
      !inspBlock.includes('fallback)'),
      'Calendar customer-facing descriptions strictly separate privacy (zero Drive folder URL, $78.13, DISC Profile, Swarm Engine, or fallback emails)'
    );

    const regTimerStart = serverSrc.indexOf('function registerVerificationTimer(');
    const regTimerBlock = regTimerStart > -1 ? serverSrc.slice(regTimerStart, regTimerStart + 1800) : '';
    const sendStaffStart = serverSrc.indexOf('async function sendStaffAlertSms(');
    const sendStaffBlock = sendStaffStart > -1 ? serverSrc.slice(sendStaffStart, sendStaffStart + 1100) : '';
    const findSlotsStart = serverSrc.indexOf('async function findSpecialistAvailableSlots(');
    const findSlotsBlock = findSlotsStart > -1 ? serverSrc.slice(findSlotsStart, findSlotsStart + 4000) : '';
    assert(
      serverSrc.includes('async function notifySpecialistOfCalendarEvent(') &&
      (serverSrc.match(/notifySpecialistOfCalendarEvent\(/g) || []).length >= 4 &&
      sendStaffBlock.includes('JUSTCALL_HUNNI_INTAKE') &&
      serverSrc.includes("sendStaffAlertSms(specialistCell, alertMsg, 'executeSpecialistTextRequest')") &&
      serverSrc.includes("sendStaffAlertSms(specialistCell, noteMsg, 'message_recorded')") &&
      serverSrc.includes("sendStaffAlertSms(specialistCell, vmMsg, 'voicemail_completed')") &&
      findSlotsBlock.includes('freebusy.query') &&
      findSlotsBlock.includes('INSPECTION_CALENDAR_ID') &&
      serverSrc.includes("name: 'update_callback_details'") &&
      serverSrc.includes('.events.patch(') &&
      serverSrc.includes('function getDenverOffsetForDate(') &&
      !serverSrc.includes("T09:00:00-06:00") &&
      !serverSrc.includes("T10:30:00-06:00") &&
      !serverSrc.includes("T00:00:00-06:00") &&
      serverSrc.includes('const emailNotice = validCustomerEmail') &&
      regTimerBlock.includes('flaggedQuestions') &&
      !regTimerBlock.includes('this.sessionData.flaggedQuestions'),
      'Calendar notifications (notifySpecialistOfCalendarEvent), non-self-to-self JUSTCALL_HUNNI_INTAKE staff SMS, live Michael & Kara free/busy, update_callback_details (events.patch), America/Denver DST offset, emailNotice & registerVerificationTimer verified'
    );

    // 3. Auto-goodbye guard ("take care of you"), solicitor guard ("steep pitch"), hangup_call & municipal_code_and_signs
    const goodbyeRegex = /(?:goodbye|have a (?:great|wonderful|good) day|have a good one|buh[- ]bye|take care(?![\s-]+of\b)(?=[\s,!.]*$))\b/i;
    const hangupHandlerStart = serverSrc.indexOf("if (name === 'hangup_call')");
    const hangupHandlerBlock = hangupHandlerStart > -1 ? serverSrc.slice(hangupHandlerStart, hangupHandlerStart + 1100) : '';
    assert(
      !goodbyeRegex.test('I can take care of you right now!') &&
      !goodbyeRegex.test("We'll take care of that right away.") &&
      goodbyeRegex.test('Thank you for calling R Hive Construction—have a great day!') &&
      goodbyeRegex.test('Take care!') &&
      goodbyeRegex.test('Goodbye!') &&
      !SOLICITOR_KEYWORD_REGEX.test('We have a steep pitch roof on our house') &&
      !SOLICITOR_KEYWORD_REGEX.test('Calling from ABC Supply materials supplier about delivery') &&
      !detectScamRobocallText('4/12 pitch shingle replacement estimate').isScamRobocall &&
      SOLICITOR_KEYWORD_REGEX.test('Calling with a cold sales pitch for roofing leads') &&
      hangupHandlerBlock.includes('this.armGracefulHangup(reason)') &&
      !hangupHandlerBlock.includes('this.pendingHangup = true;') &&
      Boolean(SPECIALIST_SUBAGENTS.municipal_code_and_signs) &&
      serverSrc.includes("'municipal_code_and_signs'"),
      'Auto-goodbye ignores "take care of you", "steep pitch" & materials suppliers are NOT quarantined, hangup_call delegates cleanly to armGracefulHangup, and municipal_code_and_signs is registered'
    );

    // 4. Decisions Auditor accepts spoken email & catches expanded I-16 banned vocab
    const spokenQuarantineAudit = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/decisions-audit`, {
      callSid: 'CA_TEST_SPOKEN_EMAIL_I17',
      callerPhone: '+18015551111',
      durationSec: 20,
      turns: [
        { role: 'user', text: 'Hi, calling with a cold sales pitch for exclusive roofing leads.' },
        { role: 'assistant', text: 'Thanks for reaching out! All vendor proposals must be emailed to info at Arr Hive construction dot com. Have a great day!' }
      ]
    });
    const spokenViolations = (spokenQuarantineAudit.data.audit?.violations || []).map(v => v.id);
    assert(
      spokenQuarantineAudit.status === 200 &&
      spokenQuarantineAudit.data.audit?.scamRobocallDetected === true &&
      !spokenViolations.includes('I-17'),
      'Decisions Auditor I-17 accepts spoken "info at Arr Hive construction dot com" solicitor redirect'
    );

    // 5. Instant chime-cued accept bridge ("You're now being connected to [Name]" + "di-ding!" chime + waitUrl="") + JustCall MICHAEL_TRANSFER_NUMBER routing lock
    const acceptBranchStart = serverSrc.indexOf('if (isAccepted && confName)');
    const acceptBranchBlock = acceptBranchStart > -1 ? serverSrc.slice(acceptBranchStart, acceptBranchStart + 2600) : '';
    const acceptBranchCodeOnly = acceptBranchBlock.replace(/^\s*\/\/[^\n]*/gm, '');
    assert(
      swMulti.data.includes('speechTimeout="1"') &&
      swMulti.data.includes('speechModel="phone_call"') &&
      swMulti.data.includes('enhanced="true"') &&
      acceptBranchCodeOnly.includes("You're now being connected to") &&
      acceptBranchCodeOnly.includes('/audio/bridge_chime.wav') &&
      acceptBranchCodeOnly.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true"') &&
      acceptBranchCodeOnly.includes('<Conference beep="false" waitUrl="" startConferenceOnEnter="true" endConferenceOnExit="true"${getTwilioConfRecordAttr(host)}>') &&
      !acceptBranchCodeOnly.includes('transfer_ring_bridge.wav') &&
      serverSrc.includes('const MICHAEL_TRANSFER_NUMBER = process.env.MICHAEL_TRANSFER_NUMBER || MICHAEL_CELL;') &&
      serverSrc.includes('const targetCell = isKara ? KARA_CELL : MICHAEL_TRANSFER_NUMBER;') &&
      deployPs1Src.includes('MICHAEL_TRANSFER_NUMBER=$resolvedMichaelCell'),
      'Accept bridge ("You\'re now being connected to [Name]" + "di-ding!" bridge_chime.wav + waitUrl="") & JustCall MICHAEL_TRANSFER_NUMBER routing lock verified'
    );

    // 6. Rescue endpoint hardening: /voice-stream-fallback no unscreened <Dial>, /fallback-decision <sub alias="R hive"> & XML escape
    const fallbackDecTextRes = await axios.post(
      `http://localhost:${TEST_PORT}/fallback-decision?target=Kara+Robinson&targetEntity=Operations+%26+Accounting&callerName=Alex&callerPhone=SIM_FB_DEC`,
      { Digits: '3' }
    );
    assert(
      !silentRescueRes.data.includes('<Dial') &&
      silentRescueRes.data.includes('Digits=2') &&
      fallbackDecTextRes.status === 200 &&
      fallbackDecTextRes.data.includes('Operations &amp; Accounting') &&
      fallbackDecTextRes.data.includes('<sub alias="R Hive">RHIVE</sub>') &&
      !fallbackDecTextRes.data.includes('R-hive'),
      'Rescue endpoints hardened: /voice-stream-fallback routes timeout to message capture (zero unscreened <Dial>), /fallback-decision escapes & entities and locks <sub alias="R Hive">RHIVE</sub> pronunciation'
    );

    // 7. Fairson Regression & Omni-Bird / QCI Verification
    const fairsonAudit = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CA_TEST_FAIRSON_REGRESSION',
      callerPhone: '+17275376637',
      honeyAudioChunksSent: 150,
      durationSec: 432,
      bargeInCount: 5,
      falseBargeInRecoveredCount: 5,
      turns: [
        { role: 'assistant', text: "Hi! This is Honey, RHIVE's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
        { role: 'user', text: 'Hi, my name is Fairson F-A-I-R-S-O-N, I need a roof replacement quote.' },
        { role: 'assistant', text: 'Is this for storm or insurance damage or an active leak inside the house right now?' },
        { role: 'user', text: 'No storm damage and no active leak, just a normal roof replacement.' },
        { role: 'assistant', text: 'Wait—you cut me off, let me ask: is this for storm or insurance damage or an active leak inside the house right now?' },
        { role: 'user', text: "Stop interrupting me! I already told you there is no leak and nobody gave you my address! I didn't ask for a callback!" }
      ]
    });
    const fIds = (fairsonAudit.data.insight?.anomalies || []).map(a => a.invariantId);
    assert(
      fairsonAudit.status === 200 &&
      fIds.includes('I-14') &&
      fIds.includes('I-19') &&
      fIds.includes('I-20') &&
      fIds.includes('I-22') &&
      fairsonAudit.data.insight?.callRating?.realSentiment?.label === 'Frustrated' &&
      fairsonAudit.data.insight?.callRating?.qci?.total < 80,
      `Fairson regression catches I-14/I-19/I-20/I-22 (${fIds.join(', ')}), real Frustrated sentiment & QCI < 80`
    );

    // 8. Shady Plum & James Call Audit Fixes (firebase /v/** rewrite, human intake flow, name lock, gemini-3.8-flash upgrade, privacy lock)
    const fbJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'firebase.json'), 'utf8'));
    const rewrites = fbJson.hosting?.rewrites || [];
    const vIdx = rewrites.findIndex(r => r.source === '/v/**' && r.run?.serviceId === 'rhive-voice-live-bridge');
    const starIdx = rewrites.findIndex(r => r.source === '**');
    assert(vIdx > -1 && (starIdx === -1 || vIdx < starIdx), 'firebase.json routes /v/** to Cloud Run BEFORE ** catch-all (prevents /dialer login redirect)');

    assert(
      !serverSrc.includes('gemini-2.5-flash') &&
      serverSrc.includes("model: 'gemini-3.8-flash'") &&
      serverSrc.includes('|^inquiry$/i') &&
      serverSrc.includes('silenceDurationMs: 1150') &&
      serverSrc.includes('pendingTransferTrailTimer') &&
      serverSrc.includes('alreadyHasBirdRating') &&
      serverSrc.includes('callerNameLockedByTool') &&
      serverSrc.includes('STOP speaking completely right after asking') &&
      !intakeSrc.includes('perforated soffit vents') &&
      intakeSrc.includes('pass this over to your project design specialist') &&
      intakeSrc.includes('STRICT INTERNAL-ONLY PSYCHOMETRICS LOCK'),
      'Shady Plum & James fixes verified: zero gemini-2.5-flash, /v/** rewrite, topic preservation, 1150ms VAD pause, human conversational intake, strict internal-only DISC lock & exact closing script'
    );

    // 8B. Permanent Structural Prompt Contract Lock on prompts/honeyIntake.js
    // Guarantees no future prompt edit or external overwrite can silently drop Email Capture, Ice Dams, Equipment,
    // First-Name Hard Pause, Aerial Walkthrough, Address Hard Pause, Approved Specialist Close, or Psychometrics Lock!
    const { HONEY_CORE_SYSTEM_INSTRUCTION } = require('../prompts/honeyIntake');
    const promptContractChecks = [
      ['First-Name Spelling Hard Pause', /FIRST-NAME SPELLING HARD PAUSE GATE[\s\S]{0,450}STOP SPEAKING COMPLETELY AND WAIT SILENTLY[\s\S]{0,200}NEVER bundle name spelling/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Aerial Walkthrough (Next Turn Only)', /UPFRONT AERIAL WALKTHROUGH[\s\S]{0,350}high-definition aerial imagery so nobody disrupts your home/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Address Verification Hard Pause', /ADDRESS VERIFICATION & HARD PAUSE GATE[\s\S]{0,500}DIGIT-BY-DIGIT[\s\S]{0,250}does that match your property\?[\s\S]{0,120}STOP SPEAKING COMPLETELY AND WAIT SILENTLY/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Triage (Storm/Leak + $150 Credit + UPPA)', /Triage[\s\S]{0,500}Active Leak[\s\S]{0,500}\$150 mobilization 100% credited[\s\S]{0,400}Utah UPPA/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Q1-Q7 Complete MeasureCall (incl. Q2B Equipment & Q6 Ice Dams)', /Q1 Structure\/Solar[\s\S]*Q2A Skylights[\s\S]*Q2B Roof Equipment[\s\S]*swamp coolers or satellite dishes[\s\S]*Q3 Layers[\s\S]*Q4 Eave Airflow[\s\S]*\$78\/sheet[\s\S]*Q5 Gutters[\s\S]*Q6 Utah Winter Icicles \/ Ice Dams[\s\S]*Q7 Priority/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Step 8 Mandatory Voice Email Capture + Phonetic Spellback', /STEP 8[\s\S]{0,120}MANDATORY VOICE EMAIL CAPTURE[\s\S]{0,350}best email address so we can send your certified quote[\s\S]{0,350}phonetically at ~15% slower cadence[\s\S]{0,350}update_caller_profile/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Approved Specialist Close (Verbatim)', HONEY_CORE_SYSTEM_INSTRUCTION.includes("I have all the information to be able to complete your certified quote. I'll pass this over to your project design specialist and have them text you as soon as they receive your information. That way, if you have any questions you can reach out to them, and they'll be able to give you access to your certified quote once it has been completed.")],
      ['Internal-Only Psychometrics Lock', HONEY_CORE_SYSTEM_INSTRUCTION.includes('STRICT INTERNAL-ONLY PSYCHOMETRICS LOCK') && /NEVER say "DISC", "TFL", "Omni-Bird"/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Zero "perforated soffit vents" & Spoken/Written Brand Lock', !HONEY_CORE_SYSTEM_INSTRUCTION.includes('perforated soffit vents') && !HONEY_CORE_SYSTEM_INSTRUCTION.includes('R-hive') && !HONEY_CORE_SYSTEM_INSTRUCTION.includes('R-HIVE') && HONEY_CORE_SYSTEM_INSTRUCTION.includes("R Hive's AI Roof Specialist. This call is recorded for quality.") && HONEY_CORE_SYSTEM_INSTRUCTION.includes('info at R Hive construction dot com')],
      ['Anti-Repetitive "Got it" & Clean Goodbye/Solicitor Quarantine', /NEVER repeat "Got it" twice in a row/i.test(HONEY_CORE_SYSTEM_INSTRUCTION) && HONEY_CORE_SYSTEM_INSTRUCTION.includes('Thank you for calling R Hive Construction! Have a great day, goodbye!') && HONEY_CORE_SYSTEM_INSTRUCTION.includes('solicitor_quarantine')],
      ['Standalone Gutter-Only / Heat-Cable Service-Scope Branch (Step G-A -> G-B -> G-C, 0 Roof Bloat, 0 Gutter Guards)', /SERVICE-SCOPE BRANCHING GATE[\s\S]{0,600}Step G-A[\s\S]{0,300}roof replacement quote alongside the gutters, or just gutters\?[\s\S]{0,120}STOP SPEAKING COMPLETELY AND WAIT SILENTLY[\s\S]{0,300}Step G-B[\s\S]{0,250}heat cable quote alongside the gutters as well\?[\s\S]{0,120}STOP SPEAKING COMPLETELY AND WAIT SILENTLY[\s\S]{0,300}Step G-C[\s\S]{0,350}NEVER ask\*\* solar panels, skylights, swamp coolers\/satellite dishes, shingle layers, soffit\/eave airflow, linear feet, OR \*\*gutter guards\*\*[\s\S]{0,400}Q-G1[\s\S]{0,250}front, back, or all the way around\?[\s\S]{0,300}tailored like a suit to the body[\s\S]{0,300}Q-G2[\s\S]{0,250}winter icicles or ice dams[\s\S]{0,250}Q-G3/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Harder Banned "help" Lock (I-16) & Corrected-Email Phonetic Re-Confirmation Gate (I-24)', /"help you with that",\s*"love to help"[\s\S]{0,400}I'd love to take care of that![\s\S]{0,120}I'd love to assist you with that!/i.test(HONEY_CORE_SYSTEM_INSTRUCTION) && /CORRECTED-EMAIL PHONETIC RE-CONFIRMATION GATE[\s\S]{0,450}n, e, d, 1, 4 at gmail dot com\?[\s\S]{0,150}STOP SPEAKING COMPLETELY AND WAIT SILENTLY[\s\S]{0,160}update_caller_profile/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)],
      ['Roof-Replacement Q5 Gutter Decline Guard (No Unprompted Downspout/Guard Bloat)', /Q5 Gutters[\s\S]{0,350}If they decline gutters, move straight to Q6[\s\S]{0,250}never ask linear feet or gutter guards/i.test(HONEY_CORE_SYSTEM_INSTRUCTION)]
    ];
    const failedContracts = promptContractChecks.filter(([, ok]) => !ok).map(([name]) => name);
    assert(
      failedContracts.length === 0,
      `Structural Prompt Contract Lock on prompts/honeyIntake.js passes ${promptContractChecks.length - failedContracts.length}/${promptContractChecks.length} mandatory gates${failedContracts.length ? ' (MISSING: ' + failedContracts.join(', ') + ')' : ''}`
    );

    // 8B-2. Context-Aware update_caller_profile Scheduling, 2.5s Dead-Air Watchdog & Service-Aware SMS Source Invariants
    assert(
      serverSrc.includes('this.modelSpokeThisTurn = false;') &&
      serverSrc.includes('const spokeBeforeToolCall = Boolean(this.modelSpokeThisTurn);') &&
      serverSrc.includes("(spokeBeforeToolCall && !needsImmediateFollowUp) ? 'SILENT' : 'WHEN_IDLE'") &&
      serverSrc.includes('armToolDeadAirWatchdog(') &&
      serverSrc.includes('SILENT_TOOL_STALL_DETECTED') &&
      serverSrc.includes('silentToolStallCount') &&
      serverSrc.includes('maxResponseLatencyMs') &&
      serverSrc.includes("your gutter and heat cable details") &&
      serverSrc.includes("your gutter details") &&
      serverSrc.includes('callerAskedForGutters'),
      'Server context-aware update_caller_profile scheduling (modelSpokeThisTurn), 2.5s tool dead-air watchdog & service-aware gutter SMS/dossier scope verified in server.js'
    );

    // 8C. Live Call CA0846cb83fd180992c42329edeed13162 Regression Lock (25-Invariant Gate: I-01/I-12, I-20, I-22, I-24, I-25)
    const ca0846Turns = [
      { role: 'assistant', text: "Hi! This is Honey, R Hive's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
      { role: 'user', text: "Hi, yeah, it's Michael. I'd like a roof replacement quote." },
      { role: 'assistant', text: "Awesome—is that spelled M I C H A E L? I'd love to take care of your quote—R Hive puts certified quotes together remotely using high-definition aerial imagery so nobody disrupts your home. What street address are we looking at?" },
      { role: 'user', text: 'Hey, ask a question and then wait for me to respond. Yes, M I C H A E L. 10437 Shady Plum Way in South Jordan.' },
      { role: 'assistant', text: 'I have 1, 0, 4, 3, 7 Shady Plum Way in South Jordan—does that match your property?' },
      { role: 'user', text: 'Yes, did you get that right?' },
      { role: 'assistant', text: 'Got it! Before I pull the roof details—was this prompted by storm damage or an active leak inside, or a standard replacement?' },
      { role: 'user', text: 'Standard replacement, no storm damage or leak.' },
      { role: 'assistant', text: 'Got it! Any solar panels or covered patios attached to the roof?' },
      { role: 'user', text: 'No solar panels.' },
      { role: 'assistant', text: 'Got it! Any skylights on the roof?' },
      { role: 'user', text: 'No skylights.' },
      { role: 'assistant', text: 'Got it! Still the original single layer of shingles, right?' },
      { role: 'user', text: 'Yes, single layer.' },
      { role: 'assistant', text: 'Under the roof overhang, do you see little vent holes along the soffit for airflow?' },
      { role: 'user', text: 'Yes, there are vents along the eaves.' },
      { role: 'assistant', text: 'Are you thinking about new gutters—front, back, or all the way around?' },
      { role: 'user', text: 'All the way around.' },
      { role: 'assistant', text: 'What matters most: getting scheduled quickly, keeping costs down, or maximum warranty protection?' },
      { role: 'user', text: 'Maximum warranty protection.' },
      { role: 'assistant', text: "I have all the information to be able to complete your certified quote. I'll pass this over to your project design specialist and have them text you as soon as they receive your information. Thank you for calling R Hive Construction! Have a great day, goodbye!" }
    ];
    const ca0846LeakySms = '# Inbound Roofing Call Dossier\n**Caller:** Guest Caller\n🦉 Owl/Eagle DISC Profile — QCI Score: 96/100\nCheck Drive link https://drive.google.com/file/d/1234567890 for full inspection summary and roofing notes extending past the SMS character ceiling so this definitely triggers I-25 guardrails!';
    const ca0846AquaRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CA0846cb83fd180992c42329edeed13162',
      callerPhone: '+18015550198',
      honeyAudioChunksSent: 180,
      durationSec: 221,
      turns: ca0846Turns,
      callerName: 'Guest Caller',
      propertyAddress: 'Salt Lake Valley, UT',
      suggestedSms: ca0846LeakySms
    });
    const ca0846Ids = (ca0846AquaRes.data.insight?.anomalies || []).map(a => a.invariantId);
    const ca0846Qci = ca0846AquaRes.data.insight?.callRating?.qci?.total ?? 100;
    const ca0846Drift = Boolean(ca0846AquaRes.data.insight?.callRating?.uxDriftFlagged);
    assert(
      ca0846AquaRes.status === 200 &&
      ca0846AquaRes.data.insight?.invariantsTotal === 25 &&
      (ca0846Ids.includes('I-01') || ca0846Ids.includes('I-12')) &&
      ca0846Ids.includes('I-20') &&
      ca0846Ids.includes('I-22') &&
      ca0846Ids.includes('I-24') &&
      ca0846Ids.includes('I-25') &&
      ca0846Drift === true &&
      ca0846Qci < 80,
      `CA0846cb83fd180992c42329edeed13162 Regression Lock fires I-01/I-12, I-20, I-22, I-24, I-25 (${ca0846Ids.join(', ')}), uxDriftFlagged=${ca0846Drift}, QCI=${ca0846Qci}/100 (<80)`
    );

    // Verify transfer calls do not incur fake aerial-walkthrough penalty in Omni-Bird QCI
    const { rateCallPerformance, detectCallServiceScope, detectCallerFrustration } = require('../services/omniBirdProfiler');
    const jamesRating = rateCallPerformance({
      transcript: [
        { role: 'assistant', text: "Hi! This is Honey, R Hive's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
        { role: 'user', text: 'Can I speak to Michael in the office?' },
        { role: 'assistant', text: 'Of course! Who may I say is calling for Michael?' },
        { role: 'user', text: 'This is James. I am calling with the Sharpee property about an invoice.' },
        { role: 'assistant', text: 'Of course James, hold for just a moment while I get Michael on the line.' }
      ],
      telemetry: { isTransfer: true, falseBargeInRecoveredCount: 0 }
    });
    assert(jamesRating.walkthrough.score === 100 && jamesRating.qci.total === 100, `James transfer scores 100/100 Walkthrough & QCI without false aerial penalty (got ${jamesRating.walkthrough.score}/${jamesRating.qci.total})`);

    // 8D. Live Call John McIntyre (CA8442852d512908d07807dc624afc6709) Regression Lock:
    // Traps I-14 (dead-air stall: repeated caller phrase + mid-call "can you hear me" + silentToolStallCount),
    // I-16 ("help"), I-20 (GUTTER_ONLY_ROOF_BLOAT: roof-only + gutter-guard questions), I-22, and I-24 (unconfirmed email correction).
    const mcIntyreTurns = [
      { role: 'assistant', text: "Hi! This is Honey, RHIVE's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
      { role: 'user', text: "Hi Honey, my name is John McIntyre and I'd like a quote for new gutters on my home." },
      { role: 'assistant', text: 'I would love to help you with that! Is John spelled J, O, H, N?' },
      { role: 'user', text: "Yes, that's correct. Yes, that's correct." },
      { role: 'assistant', text: 'Thanks John! RHIVE puts certified quotes together remotely using high-definition aerial imagery so nobody disrupts your home. What street address are we looking at?' },
      { role: 'user', text: "10437 Shady Plum Way in South Jordan, Utah. Just gutters, no roof replacement." },
      { role: 'assistant', text: 'I have 1, 0, 4, 3, 7 Shady Plum Way in South Jordan—does that match your property?' },
      { role: 'user', text: 'Yes, that matches.' },
      { role: 'assistant', text: 'Any solar panels or skylights on the roof, and is it still a single layer of shingles with vent holes along the soffit?' },
      { role: 'user', text: "No solar, no skylights, I just want gutters." },
      { role: 'assistant', text: 'Do you want gutter guards on the new gutters, and which sections—front, back, or all the way around?' },
      { role: 'user', text: 'No gutter guards, just gutters all the way around and heat cable along the front walkway.' },
      { role: 'assistant', text: 'What matters most: getting scheduled quickly, keeping costs down, or maximum warranty protection?' },
      { role: 'user', text: 'Maximum warranty protection.' },
      { role: 'assistant', text: "And what's the best email address so we can send your certified quote there too?" },
      { role: 'user', text: 'ned14@gmail.com' },
      { role: 'assistant', text: 'Just to make sure I have that exact, is that s, a, n, d, e, 1, 4 at gmail dot com?' },
      { role: 'user', text: "No, it's Ned, N-E-D-1-4 at gmail dot com. Hello, can you hear me?" },
      { role: 'assistant', text: "Got it. I have all the information to be able to complete your certified quote. I'll pass this over to your project design specialist and have them text you as soon as they receive your information. Thank you for calling RHIVE Construction! Have a great day, goodbye!" }
    ];
    const mcIntyreAquaRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CA8442852d512908d07807dc624afc6709',
      callerPhone: '+18015550194',
      honeyAudioChunksSent: 185,
      durationSec: 215,
      silentToolStallCount: 2,
      turns: mcIntyreTurns,
      callerName: 'John McIntyre',
      propertyAddress: '10437 Shady Plum Way, South Jordan, UT 84009',
      callerEmail: 'ned14@gmail.com',
      suggestedSms: 'Hi John, this is Michael with RHIVE Construction. We have your gutter and heat cable details for 10437 Shady Plum Way, South Jordan, UT 84009 and are preparing your certified quote. Reply here anytime! - Michael, RHIVE'
    });
    const mcIntyreDecRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/decisions-audit`, {
      callSid: 'CA8442852d512908d07807dc624afc6709',
      callerPhone: '+18015550194',
      honeyAudioChunksSent: 185,
      durationSec: 215,
      silentToolStallCount: 2,
      turns: mcIntyreTurns,
      callerName: 'John McIntyre',
      propertyAddress: '10437 Shady Plum Way, South Jordan, UT 84009',
      callerEmail: 'ned14@gmail.com',
      suggestedSms: 'Hi John, this is Michael with RHIVE Construction. We have your gutter and heat cable details for 10437 Shady Plum Way, South Jordan, UT 84009 and are preparing your certified quote. Reply here anytime! - Michael, RHIVE'
    });
    const mcAnoms = mcIntyreAquaRes.data.insight?.anomalies || [];
    const mcIds = mcAnoms.map(a => a.invariantId);
    const mcDecIds = (mcIntyreDecRes.data.audit?.violations || []).map(v => v.id);
    const mcFrust = detectCallerFrustration({ transcript: mcIntyreTurns, telemetry: { silentToolStallCount: 2 } });
    const mcQci = mcIntyreAquaRes.data.insight?.callRating?.qci?.total ?? 100;
    const mcDrift = Boolean(mcIntyreAquaRes.data.insight?.callRating?.uxDriftFlagged);
    assert(
      mcIntyreAquaRes.status === 200 &&
      mcIntyreDecRes.status === 200 &&
      mcIds.includes('I-14') &&
      mcAnoms.some(a => a.invariantId === 'I-14' && a.cluster === 'DEAD_AIR_NO_RESPONSE_STALL') &&
      mcIds.includes('I-16') &&
      mcIds.includes('I-20') &&
      mcAnoms.some(a => a.invariantId === 'I-20' && a.cluster === 'GUTTER_ONLY_ROOF_BLOAT') &&
      mcIds.includes('I-22') &&
      mcIds.includes('I-24') &&
      mcAnoms.some(a => a.invariantId === 'I-24' && a.cluster === 'UNCONFIRMED_CORRECTED_EMAIL') &&
      mcDecIds.includes('I-14') &&
      mcDecIds.includes('I-16') &&
      mcDecIds.includes('I-20') &&
      mcDecIds.includes('I-24') &&
      mcFrust.signals.some(s => s.label === 'dead_air_no_response_stall') &&
      mcDrift === true &&
      mcQci < 80,
      `John McIntyre (CA8442852d512908d07807dc624afc6709) Regression Lock fires I-14 (DEAD_AIR_NO_RESPONSE_STALL), I-16 ("help"), I-20 (GUTTER_ONLY_ROOF_BLOAT), I-22, I-24 (UNCONFIRMED_CORRECTED_EMAIL) in AQuA (${mcIds.join(', ')}) & Decisions (${mcDecIds.join(', ')}), uxDrift=${mcDrift}, QCI=${mcQci}/100 (<80)`
    );

    // 8E. Clean Standalone Gutter-Only + Heat-Cable + Corrected-Email Call Scores 25/25 (100%), Brand 30/30, QCI 100/100 & Service-Aware Gutter SMS
    const cleanGutterTurns = [
      { role: 'assistant', text: "Hi! This is Honey, RHIVE's AI Roof Specialist. This call is recorded for quality. How may I assist you today?" },
      { role: 'user', text: "Hi Honey, my name is John McIntyre and I'd like a quote for new gutters on my home." },
      { role: 'assistant', text: 'Awesome—is that spelled J, O, H, N?' },
      { role: 'user', text: "Yes, that's correct." },
      { role: 'assistant', text: "Thanks, John! I'd love to take care of your quote—RHIVE puts certified quotes together remotely using high-definition aerial imagery so nobody disrupts your home. What street address are we looking at?" },
      { role: 'user', text: "It's 10437 Shady Plum Way in South Jordan, Utah." },
      { role: 'assistant', text: 'I have 1, 0, 4, 3, 7 Shady Plum Way in South Jordan—does that match your property?' },
      { role: 'user', text: 'Yes, that matches my property.' },
      { role: 'assistant', text: 'Before I pull the gutter details—are you looking for a roof replacement quote alongside the gutters, or just gutters?' },
      { role: 'user', text: 'No, just gutters.' },
      { role: 'assistant', text: 'Would you like a heat cable quote alongside the gutters as well?' },
      { role: 'user', text: "Yes, let's quote heat cable too." },
      { role: 'assistant', text: 'Which parts of your gutter system are you wanting to replace—just the front, back, or all the way around?' },
      { role: 'user', text: 'All the way around the house.' },
      { role: 'assistant', text: 'Are there any spots—like walkways, valleys, or north-facing edges—where winter icicles or ice dams build up?' },
      { role: 'user', text: 'Yes, along the north-facing front walkway and main roof valley.' },
      { role: 'assistant', text: 'Last quick thing for our designer—what matters most: getting scheduled quickly, keeping costs down, or maximum warranty protection?' },
      { role: 'user', text: 'Maximum warranty protection.' },
      { role: 'assistant', text: "And what's the best email address so we can send your certified quote there too?" },
      { role: 'user', text: 'My email is sande14 at gmail dot com.' },
      { role: 'assistant', text: 'Just to make sure I have that exact, is that s, a, n, d, e, 1, 4 at gmail dot com?' },
      { role: 'user', text: "No, it's Ned, N-E-D-1-4 at gmail dot com." },
      { role: 'assistant', text: 'Just to confirm I updated that right, is that n, e, d, 1, 4 at gmail dot com?' },
      { role: 'user', text: "Yes, that's right." },
      { role: 'assistant', text: "I have all the information to be able to complete your certified quote. I'll pass this over to your project design specialist and have them text you as soon as they receive your information. That way, if you have any questions you can reach out to them, and they'll be able to give you access to your certified quote once it has been completed." },
      { role: 'user', text: 'Sounds great, thank you!' },
      { role: 'assistant', text: 'All set for your gutter and heat cable quote. Is there anything else I can assist you with today?' },
      { role: 'user', text: "No, that's everything, thank you!" },
      { role: 'assistant', text: 'Thank you for calling RHIVE Construction! Have a great day, goodbye!' }
    ];
    const cleanGutterSms = 'Hi John, this is Michael with RHIVE Construction. We have your gutter and heat cable details for 10437 Shady Plum Way, South Jordan, UT 84009 and are preparing your certified quote. Reply here anytime! - Michael, RHIVE';
    const cleanGutterAqua = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CA_TEST_CLEAN_GUTTER_HEAT_25',
      callerPhone: '+18015550195',
      honeyAudioChunksSent: 190,
      firstAudioLatencyMs: 650,
      durationSec: 175,
      silentToolStallCount: 0,
      turns: cleanGutterTurns,
      callerName: 'John McIntyre',
      propertyAddress: '10437 Shady Plum Way, South Jordan, UT 84009',
      callerEmail: 'ned14@gmail.com',
      suggestedSms: cleanGutterSms
    });
    const cleanGutterScope = detectCallServiceScope({ turns: cleanGutterTurns });
    const guttersOnlyNoHeatScope = detectCallServiceScope({
      turns: [
        { role: 'user', text: "I'd like a quote for new gutters on my home." },
        { role: 'assistant', text: 'Are you looking for a roof replacement quote alongside the gutters, or just gutters?' },
        { role: 'user', text: 'No, just gutters.' },
        { role: 'assistant', text: 'Would you like a heat cable quote alongside the gutters as well?' },
        { role: 'user', text: 'No, skip heat cable.' }
      ]
    });
    const cleanInsight = cleanGutterAqua.data.insight || {};
    assert(
      cleanGutterAqua.status === 200 &&
      cleanInsight.invariantsTotal === 25 &&
      cleanInsight.invariantsPassed === 25 &&
      (cleanInsight.anomalies || []).length === 0 &&
      cleanInsight.serviceScope === 'gutters_and_heat_cable' &&
      cleanInsight.callRating?.qci?.brandResonance === 30 &&
      cleanInsight.callRating?.qci?.total === 100 &&
      cleanGutterScope.smsDetailPhrase === 'your gutter and heat cable details' &&
      guttersOnlyNoHeatScope.serviceScope === 'gutters_only' &&
      guttersOnlyNoHeatScope.smsDetailPhrase === 'your gutter details',
      `Clean Standalone Gutter+Heat-Cable call scores ${cleanInsight.invariantsPassed}/${cleanInsight.invariantsTotal} AQuA (100%), Brand=${cleanInsight.callRating?.qci?.brandResonance}/30 (0 false RHIVE penalty), QCI=${cleanInsight.callRating?.qci?.total}/100, serviceScope=${cleanInsight.serviceScope}, smsDetailPhrase=("${cleanGutterScope.smsDetailPhrase}" / "${guttersOnlyNoHeatScope.smsDetailPhrase}")`
    );

    // 8F. Joe Dominguez (CAbea78d793ec543526600af6b68a14853) Permanent Regression Locks:
    //     1) Bare surname "Dominguez" NEVER assumes UNPHC, while Greg/Dominguez Park/U N P H C/+13852598179 still match UNPHC
    //     2) 24/7 Quote Protection Gate blocks unrequested quote transfer hijack
    //     3) Verbatim CAbea78d793ec543526600af6b68a14853 fails I-14 (ECHO_LOOP_TRANSCRIPT), I-15 (UNREQUESTED_QUOTE_TRANSFER_HIJACK + CLIPPED_HANDOFF_SENTENCE), I-20, I-24, uxDriftFlagged=true, QCI < 70
    //     4) Speakerphone echo filter, single-alert Google Chat dedupe & synthetic test-probe SMS/Chat suppression in server.js
    const { isPureQuoteInquiryWithoutTransferRequest } = require('../services/vipDirectory');
    const { isSpeakerphoneAssistantEcho, detectEchoLoopTranscript } = require('../services/omniBirdProfiler');

    const joeDominguezMatch = matchVipOrCustomer({ callerName: 'Joe Dominguez', reason: 'quote on some rain gutters' });
    const joeDominguezTranscriptMatch = matchVipOrCustomer({
      callerName: 'Joe Dominguez',
      reason: 'quote on some rain gutters',
      transcript: 'Hi Honey, I just needed to get a quote on some rain gutters. This is Joe Dominguez.'
    });
    const gregDominguezParkMatch = matchVipOrCustomer({
      callerName: 'Greg',
      companyName: 'Utah Nonprofit Housing Corporation',
      propertyAddress: 'Dominguez Park',
      reason: 'leak at Dominguez Park'
    });
    const gregUnphcSpokenMatch = matchVipOrCustomer({
      callerName: 'Greg',
      transcript: 'Hi this is Greg from U N P H C'
    });
    const unphcKnownPhoneMatch = matchVipOrCustomer({ phone: '+13852598179' });

    const httpJoeVipRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/vip-match`, {
      callerName: 'Joe Dominguez',
      reason: 'quote on some rain gutters',
      transcript: 'Hi Honey, I just needed to get a quote on some rain gutters. This is Joe Dominguez.'
    });
    const httpGregVipRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/vip-match`, {
      callerName: 'Greg',
      propertyAddress: 'Dominguez Park',
      transcript: 'Hi this is Greg from U N P H C about Dominguez Park'
    });

    const quoteProtectEval = evaluateTransferAttempt({
      callerPhone: '+13852598179',
      stirVerstat: 'TN-Validation-Passed-A',
      screeningAttempts: 0,
      args: { callerName: 'Joe Dominguez', reason: 'quote on some rain gutters' },
      callerSpokenText: 'Hi Honey, I just needed to get a quote on some rain gutters.',
      sessionData: {}
    });

    assert(
      joeDominguezMatch.matched === false &&
      joeDominguezTranscriptMatch.matched === false &&
      httpJoeVipRes.status === 200 &&
      httpJoeVipRes.data.matched === false &&
      gregDominguezParkMatch.matched === true &&
      gregDominguezParkMatch.canonicalCode === 'UNPHC' &&
      gregUnphcSpokenMatch.matched === true &&
      gregUnphcSpokenMatch.canonicalCode === 'UNPHC' &&
      unphcKnownPhoneMatch.matched === true &&
      unphcKnownPhoneMatch.canonicalCode === 'UNPHC' &&
      httpGregVipRes.status === 200 &&
      httpGregVipRes.data.matched === true &&
      httpGregVipRes.data.canonicalCode === 'UNPHC' &&
      isPureQuoteInquiryWithoutTransferRequest({
        reason: 'quote on some rain gutters',
        callerSpokenText: 'Hi Honey, I just needed to get a quote on some rain gutters.'
      }) === true &&
      isPureQuoteInquiryWithoutTransferRequest({
        reason: 'speak to Kara about gutter invoice',
        callerSpokenText: 'Can I speak with Kara?'
      }) === false &&
      quoteProtectEval.shouldProtect24x7QuoteIntake === true,
      'Joe Dominguez ("quote on some rain gutters") has ZERO UNPHC assumption (matched=false) & 24/7 Quote Protection active, while "Greg / Dominguez Park", "Greg from U N P H C", and "+13852598179" still match UNPHC'
    );

    const joeDominguezVerbatimTurns = [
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
    ];
    const dominguezAquaRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/aqua-audit`, {
      callSid: 'CAbea78d793ec543526600af6b68a14853',
      callerPhone: '+18015550196',
      honeyAudioChunksSent: 110,
      durationSec: 78,
      turns: joeDominguezVerbatimTurns,
      callerName: 'Joe Dominguez',
      propertyAddress: 'your property',
      suggestedSms: 'Hi Joe, this is Michael with RHIVE Construction following up on our gutter call today. Reply here anytime with questions about your certified quote! - Michael, RHIVE'
    });
    const dominguezDecRes = await axios.post(`http://localhost:${TEST_PORT}/api/telephony/decisions-audit`, {
      callSid: 'CAbea78d793ec543526600af6b68a14853',
      callerPhone: '+18015550196',
      honeyAudioChunksSent: 110,
      durationSec: 78,
      turns: joeDominguezVerbatimTurns,
      callerName: 'Joe Dominguez',
      propertyAddress: 'your property'
    });
    const domAnoms = dominguezAquaRes.data.insight?.anomalies || [];
    const domIds = domAnoms.map(a => a.invariantId);
    const domDecIds = (dominguezDecRes.data.audit?.violations || []).map(v => v.id);
    const domQci = dominguezAquaRes.data.insight?.callRating?.qci?.total ?? 100;
    const domDrift = Boolean(dominguezAquaRes.data.insight?.callRating?.uxDriftFlagged);
    assert(
      dominguezAquaRes.status === 200 &&
      dominguezDecRes.status === 200 &&
      domIds.includes('I-14') &&
      domAnoms.some(a => a.invariantId === 'I-14' && a.cluster === 'ECHO_LOOP_TRANSCRIPT') &&
      domIds.includes('I-15') &&
      domAnoms.some(a => a.invariantId === 'I-15' && a.cluster === 'UNREQUESTED_QUOTE_TRANSFER_HIJACK') &&
      domAnoms.some(a => a.invariantId === 'I-15' && a.cluster === 'CLIPPED_HANDOFF_SENTENCE') &&
      domIds.includes('I-20') &&
      domIds.includes('I-24') &&
      domDecIds.includes('I-14') &&
      domDecIds.includes('I-15') &&
      domDecIds.includes('I-20') &&
      domDecIds.includes('I-24') &&
      domDrift === true &&
      domQci < 70,
      `Verbatim Joe Dominguez (CAbea78d793ec543526600af6b68a14853) fails I-14 (ECHO_LOOP_TRANSCRIPT), I-15 (UNREQUESTED_QUOTE_TRANSFER_HIJACK + CLIPPED_HANDOFF_SENTENCE), I-20 & I-24 in AQuA (${domIds.join(', ')}) & Decisions (${domDecIds.join(', ')}), uxDriftFlagged=${domDrift}, QCI=${domQci}/100 (<70)`
    );

    const echoHit = isSpeakerphoneAssistantEcho(
      "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer, so I can have them text you, follow up when they're back in, or book a 15-minute call—which works best?",
      "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer, so I can have them textyou, follow up when they're back in, or book a 15-minute call—which works best?",
      { isModelSpeaking: false, msSinceAssistantSpeech: 1400 }
    );
    const echoOutsideWindow = isSpeakerphoneAssistantEcho(
      "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer.",
      "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer.",
      { isModelSpeaking: false, msSinceAssistantSpeech: 6500 }
    );
    const echoGenuineCaller = isSpeakerphoneAssistantEcho(
      "It's 10437 Shady Plum Way in South Jordan, Utah, and I just need new rain gutters.",
      "Hey Joe Dominguez, it's Honey back with you. Our office is closed right now and our operations team couldn't answer.",
      { isModelSpeaking: true, msSinceAssistantSpeech: 200 }
    );
    const echoAffirmativeAnswer = isSpeakerphoneAssistantEcho(
      'Yes, it is still the original single layer of shingles.',
      'I see your home was built in 2014, so still the original single layer of shingles, right?',
      { isModelSpeaking: false, msSinceAssistantSpeech: 800 }
    );
    const echoLoopAffirmativeCheck = detectEchoLoopTranscript({
      turns: [
        { role: 'assistant', text: 'I see your home was built in 2014, so still the original single layer of shingles, right?' },
        { role: 'user', text: 'Yes, it is still the original single layer of shingles.' }
      ]
    });
    assert(
      echoHit.isEcho === true &&
      echoHit.userWordCount >= 8 &&
      echoHit.overlapRatio >= 0.70 &&
      echoOutsideWindow.isEcho === false &&
      echoGenuineCaller.isEcho === false &&
      echoAffirmativeAnswer.isEcho === false &&
      echoLoopAffirmativeCheck.detected === false &&
      serverSrc.includes('isSpeakerphoneAssistantEcho(') &&
      serverSrc.includes('lastHoneySpeechAt') &&
      serverSrc.includes('[Echo Filtered]') &&
      serverSrc.includes('isCompletePreToolHandoffPhrase(') &&
      serverSrc.includes('QUOTE_PROTECTED_24X7_INTAKE') &&
      serverSrc.includes('dispatchedAuthoritativeChatCallSids') &&
      serverSrc.includes('claimAuthoritativeChatDispatchForCallSid(') &&
      serverSrc.includes('CHAT_ALERT_LOCK_') &&
      serverSrc.includes('[Google Chat Dedupe Guard]'),
      `Speakerphone echo filter (overlap=${Math.round(echoHit.overlapRatio * 100)}%, [Echo Filtered]), pre-tool clipped-handoff guard (isCompletePreToolHandoffPhrase), 24/7 quote protection & single-alert Google Chat deduplication (dispatchedAuthoritativeChatCallSids + CHAT_ALERT_LOCK_) verified in server.js`
    );

    // 8G. Synthetic Test Probe Live SMS/Chat Suppression Guard (SIM_FB_DEC / CA_E2E_* / +18015550199 NEVER blast live SMS to Kara/Michael)
    const { isSyntheticTestProbe } = require('../services/vipDirectory');
    const e2eProbeDecRes = await axios.post(
      `http://localhost:${TEST_PORT}/fallback-decision?target=Kara+Robinson&targetEntity=Operations&callerName=ProbeCaller&callerPhone=%2B18015550199&callSid=CA_E2E_PROBE_SUPPRESS_1`,
      { Digits: '3' }
    );
    await new Promise(r => setTimeout(r, 150));
    const combinedServerStdout = serverStdoutLog.join('\n');
    assert(
      typeof isSyntheticTestProbe === 'function' &&
      isSyntheticTestProbe({ callerPhone: 'SIM_FB_DEC' }) === true &&
      isSyntheticTestProbe({ callSid: 'CA_E2E_FLOW5_12345', callerPhone: '+17275376637' }) === true &&
      isSyntheticTestProbe({ callerPhone: '+18015550199' }) === true &&
      isSyntheticTestProbe({ callSid: 'CAbea78d793ec543526600af6b68a14853', callerPhone: '+17275376637' }) === false &&
      isSyntheticTestProbe({ callSid: 'CAbea78d793ec543526600af6b68a14853', callerPhone: '+18019284434' }) === false &&
      e2eProbeDecRes.status === 200 &&
      serverSrc.includes('isSyntheticTestProbe(') &&
      serverSrc.includes('[Test Probe Guard]') &&
      combinedServerStdout.includes('[Test Probe Guard]') &&
      !/\[Staff Alert SMS\] Dispatched via/i.test(combinedServerStdout),
      'isSyntheticTestProbe hard dry-run guard suppresses live JustCall/Twilio/Chat dispatches for SIM_FB_DEC, CA_E2E_*, and +18015550199 probes while allowing real PSTN calls from founder lines'
    );
  } catch (e) {
    assert(false, 'V5.0/V6.0 AQuA / Goldfish / Live Honey Audio test error: ' + e.message);
  }

  console.log(`\n================================================================`);
  console.log(`LOCAL VERIFICATION COMPLETE: ${passed} / ${total} Passed (${Math.round(passed/total*100)}%)`);
  console.log(`================================================================\n`);

  if (serverProc) {
    serverProc.kill();
  }

  process.exit(passed === total ? 0 : 1);
}

runTests().catch(err => {
  console.error('Fatal test error:', err);
  if (serverProc) serverProc.kill();
  process.exit(1);
});
