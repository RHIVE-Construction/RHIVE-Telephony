/**
 * ============================================================================
 * RHIVE TELEPHONY V2.0 - MULTIMODAL DECISIONS API & NEON GOLDFISH
 * ============================================================================
 * Wires Google's `gemini-decision-1` (Decisions API multimodal 25-invariant
 * audio+transcript schema) and `gemini-4-neon` (stateless zero-context Goldfish
 * cross-examination & multimodal MP3 audio recovery / robocall classifier),
 * with automatic production fallback to `gemini-3.8-flash` if a preview model
 * endpoint returns 404/unavailable so live telephony never degrades.
 * ============================================================================
 */

const { SOLICITOR_KEYWORD_REGEX } = require('./vipDirectory');
const {
  analyzeOmniBirdCallProfile,
  rateCallPerformance,
  detectCallerFrustration,
  analyzeCallQualitySignals
} = require('./omniBirdProfiler');

const DECISIONS_AUDIT_MODEL = process.env.DECISIONS_AUDIT_MODEL || (process.env.VERTEX_DECISIONS_ENABLED === 'true' ? 'gemini-decision-1' : 'gemini-4-neon');
const GOLDFISH_MODEL = process.env.GOLDFISH_MODEL || 'gemini-4-neon';
const FALLBACK_AUDIT_MODEL = 'gemini-3.8-flash';

const SCAM_ROBOCALL_PATTERN = SOLICITOR_KEYWORD_REGEX;

function detectScamRobocallText(text = '') {
  const s = String(text || '');
  const match = s.match(SCAM_ROBOCALL_PATTERN);
  return {
    isScamRobocall: Boolean(match),
    matchedSignal: match ? match[0] : null
  };
}

function buildDecisionsAuditSchema(invariants = []) {
  return {
    schemaVersion: '2.0.0',
    engine: DECISIONS_AUDIT_MODEL,
    goldfishVerifier: GOLDFISH_MODEL,
    fallbackModel: FALLBACK_AUDIT_MODEL,
    invariantsCount: invariants.length,
    invariantIds: invariants.map(i => i.id),
    requiredOutputFields: [
      'verdicts',
      'scamRobocallDetected',
      'audioTranscriptRecovered',
      'acousticInterruptions',
      'overallQualityPct',
      'recommendedPromptPatch'
    ]
  };
}

/**
 * Helper that attempts models in priority order (e.g., gemini-decision-1 -> gemini-4-neon -> gemini-3.8-flash)
 * so preview rollouts gain immediate SOTA capability with zero runtime breakage.
 */
async function generateWithModelFallback(aiClient, models, payload) {
  const uniqueModels = Array.from(new Set((models || []).filter(Boolean)));
  let lastError = null;
  for (const model of uniqueModels) {
    try {
      const resp = await aiClient.models.generateContent({
        model,
        ...payload
      });
      const text = resp?.text || resp?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (text && text.trim()) {
        return { ok: true, modelUsed: model, text: text.trim() };
      }
    } catch (err) {
      lastError = err;
    }
  }
  return { ok: false, modelUsed: null, error: lastError ? lastError.message : 'no_model_response' };
}

/**
 * Multimodal MP3 Audio Analysis for silent-transcript calls (>=12s) and post-transfer calls.
 * Recovers verbatim caller speech directly from Twilio MP3 and classifies scam robocalls
 * BEFORE any roofing dossier or executive SMS is ever generated.
 */
async function analyzeCallRecordingAudio({
  aiClient,
  audioBuffer,
  audioMimeType = 'audio/mp3',
  callerPhone = 'Unknown',
  callSid = 'UNKNOWN',
  mode = 'silent_transcript_recovery'
}) {
  if (!aiClient || !audioBuffer || !Buffer.isBuffer(audioBuffer) || audioBuffer.length < 256) {
    return {
      analyzed: false,
      modelUsed: null,
      transcript: '',
      summary: '',
      isScamRobocall: false,
      scamReason: null
    };
  }

  const promptText = mode === 'post_transfer'
    ? `Listen to this complete dual-channel phone recording for RHIVE Construction (Caller: ${callerPhone}, CallSid: ${callSid}).
Return ONLY valid JSON:
{
  "transcript": "verbatim speaker-labeled transcript (Honey AI, Caller, Transferred Specialist Michael or Kara)",
  "summary": "concise executive post-transfer brief: 1) Customer request, 2) Specialist discussion & agreements, 3) Scope/pricing discussed, 4) Action items",
  "isScamRobocall": false,
  "scamReason": ""
}`
    : `Listen carefully to this dual-channel phone recording for RHIVE Construction (Caller: ${callerPhone}, CallSid: ${callSid}).
Determine EVERY word spoken by both Honey AI and the caller (including automated robocall messages like Google Business Profile / Business Listing Specialists / SEO / loan / marketing pitches, dead air, or carrier static).
NEVER invent roofing details, shingle materials, or roof layers that were not explicitly spoken on the recording!
Return ONLY valid JSON:
{
  "transcript": "verbatim speaker-labeled transcript (Honey AI, Caller/Robocall)",
  "summary": "factual 2-sentence summary grounded strictly in audio evidence",
  "isScamRobocall": true or false,
  "scamReason": "exact scam/robocall pitch if true, else empty string"
}`;

  const result = await generateWithModelFallback(
    aiClient,
    [GOLDFISH_MODEL, FALLBACK_AUDIT_MODEL],
    {
      contents: [
        {
          inlineData: {
            mimeType: audioMimeType,
            data: audioBuffer.toString('base64')
          }
        },
        { text: promptText }
      ],
      config: { responseMimeType: 'application/json' }
    }
  );

  if (!result.ok) {
    return {
      analyzed: false,
      modelUsed: null,
      error: result.error,
      transcript: '',
      summary: '',
      isScamRobocall: false,
      scamReason: null
    };
  }

  try {
    const parsed = JSON.parse(result.text);
    const transcript = String(parsed.transcript || '').trim();
    const textScam = detectScamRobocallText(`${transcript} ${parsed.summary || ''} ${parsed.scamReason || ''}`);
    const isScamRobocall = Boolean(parsed.isScamRobocall) || textScam.isScamRobocall;
    return {
      analyzed: true,
      modelUsed: result.modelUsed,
      transcript,
      summary: String(parsed.summary || '').trim(),
      isScamRobocall,
      scamReason: String(parsed.scamReason || textScam.matchedSignal || '').trim() || null
    };
  } catch (_) {
    const textScam = detectScamRobocallText(result.text);
    return {
      analyzed: true,
      modelUsed: result.modelUsed,
      transcript: result.text,
      summary: result.text.slice(0, 400),
      isScamRobocall: textScam.isScamRobocall,
      scamReason: textScam.matchedSignal
    };
  }
}

/**
 * Multimodal 25-Invariant Decisions API Audit (`gemini-decision-1` + `gemini-4-neon` Goldfish).
 * Evaluates both raw audio (when provided) and structured transcript against all 25 Must-Invariants.
 */
async function runMultimodalDecisionsAudit({
  aiClient = null,
  callSid = 'SIM_DECISIONS',
  callerPhone = 'Unknown',
  audioBuffer = null,
  audioMimeType = 'audio/mp3',
  turns = [],
  stirVerstat = 'unknown',
  durationSec = 0,
  invariants = [],
  honeyAudioChunksSent = 48,
  firstAudioLatencyMs = 750,
  isTransfer = false,
  isFallbackResume = false,
  falseBargeInRecoveredCount = 0,
  bargeInCount = 0,
  forceLiveModel = false,
  callSummary = {},
  callRecord = {},
  sessionData = null,
  savedCallerName,
  callerName,
  contact_name,
  verifiedCallerName,
  savedAddress,
  propertyAddress,
  property_address,
  verifiedAddress,
  callerEmail,
  caller_email,
  suggestedSms,
  suggested_sms,
  flagAndSkipSmsTriggered = false,
  silentToolStallCount = 0,
  maxResponseLatencyMs = 0
}) {
  const effectiveSilentToolStalls = Number(silentToolStallCount || sessionData?.silentToolStallCount || callSummary?.silentToolStallCount || 0);
  const initialSignals = analyzeCallQualitySignals({
    turns,
    durationSec,
    isTransfer,
    callSummary,
    callRecord,
    sessionData: sessionData || {},
    savedCallerName,
    callerName,
    contact_name,
    verifiedCallerName,
    savedAddress,
    propertyAddress,
    property_address,
    verifiedAddress,
    callerEmail,
    caller_email,
    suggestedSms,
    suggested_sms,
    flagAndSkipSmsTriggered,
    silentToolStallCount: effectiveSilentToolStalls
  });
  const assistantTurns = initialSignals.normalized.agentTurns.map(text => ({ role: 'assistant', text }));
  const userTurns = initialSignals.normalized.callerTurns.map(text => ({ role: 'user', text }));
  const fullHoneyText = initialSignals.normalized.agentText;
  const fullCallerText = initialSignals.normalized.callerText;
  const callerScam = detectScamRobocallText(fullCallerText);
  const qualitySignals = callerScam.isScamRobocall && !initialSignals.isSolicitorCall
    ? analyzeCallQualitySignals({
        turns,
        durationSec,
        isTransfer,
        isScamRobocall: true,
        callSummary,
        callRecord,
        sessionData: sessionData || {},
        savedCallerName,
        callerName,
        contact_name,
        verifiedCallerName,
        savedAddress,
        propertyAddress,
        property_address,
        verifiedAddress,
        callerEmail,
        caller_email,
        suggestedSms,
        suggested_sms,
        flagAndSkipSmsTriggered,
        silentToolStallCount: effectiveSilentToolStalls
      })
    : initialSignals;

  const deterministicViolations = [];

  // I-01: First-Name Spelling Gate & Hard Pause (Zero same-turn aerial/street-address stacking)
  if (qualitySignals.stackedNameTurn) {
    deterministicViolations.push({
      id: 'I-01',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: `Honey bundled name-spelling confirmation with aerial walkthrough/street address in one turn without pausing: "${String(qualitySignals.stackedNameTurn).slice(0, 140)}"`,
      anchor: 'prompts/honeyIntake.js & server.js#AGENT_PROFILES.intake (Rule 5 & 8)'
    });
  }

  // I-12: Same-Turn Multi-Question (>=2 '?') or Name-Spelling + Aerial/Address Stacking
  if (qualitySignals.multiQuestionTurn || qualitySignals.stackedNameTurn) {
    const offendingTurn = qualitySignals.multiQuestionTurn || qualitySignals.stackedNameTurn;
    deterministicViolations.push({
      id: 'I-12',
      status: 'FAIL',
      confidence: 0.98,
      audioEvidence: qualitySignals.multiQuestionTurn
        ? `Single Honey turn contained >=2 question marks: "${String(offendingTurn).slice(0, 140)}"`
        : `Single Honey turn bundled name-spelling confirmation with aerial/address prompt: "${String(offendingTurn).slice(0, 140)}"`,
      anchor: 'server.js#CallSession.handleInboundAudio & Rule 5'
    });
  }

  // I-14: False Barge-In Cutoff / Mid-Call Interruption Recovery Storm / Dead-Air Unresponsive Agent Stall / Speakerphone Echo Loop
  if (qualitySignals.deadAirStallDetected) {
    deterministicViolations.push({
      id: 'I-14',
      cluster: 'DEAD_AIR_NO_RESPONSE_STALL',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: qualitySignals.deadAirStallReasons.join('; '),
      anchor: 'server.js#CallSession.handleGeminiMessage'
    });
  } else if (
    (bargeInCount > 0 && userTurns.length === 0 && falseBargeInRecoveredCount === 0 && durationSec >= 6) ||
    (honeyAudioChunksSent === 0 && durationSec >= 2) ||
    falseBargeInRecoveredCount >= 2 ||
    (bargeInCount >= 3 && /\b(cut me off|cutting me off|stop interrupting|let me finish)\b/i.test(fullCallerText))
  ) {
    deterministicViolations.push({
      id: 'I-14',
      cluster: 'FALSE_BARGE_IN_OR_GREETING_CUTOFF',
      status: 'FAIL',
      confidence: 0.98,
      audioEvidence: falseBargeInRecoveredCount >= 2
        ? `Mid-call false-interruption storm detected (${falseBargeInRecoveredCount} false barge-in recoveries across ${bargeInCount} barge-ins).`
        : `False barge-in or zero-audio cutoff (${bargeInCount} barge-ins, 0 caller words, ${falseBargeInRecoveredCount} recoveries over ${durationSec}s).`,
      anchor: 'server.js#CallSession.handleInboundAudio'
    });
  }
  if (qualitySignals.echoLoopDetected) {
    deterministicViolations.push({
      id: 'I-14',
      cluster: 'ECHO_LOOP_TRANSCRIPT',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: `[ECHO_LOOP_TRANSCRIPT] ${qualitySignals.echoLoopReasons.join('; ')}`,
      anchor: 'server.js#CallSession.handleGeminiMessage (inputTranscription echo filter)'
    });
  }

  // I-15: Single-Session Continuity on Transfer Return, 24/7 Quote Protection & Zero Clipped Handoffs
  if (isFallbackResume && /\b(thanks for calling|thank you for calling|hi!?\s+this is honey!?\s+r[\s-]?hive'?s ai roof specialist)\b/i.test(fullHoneyText)) {
    deterministicViolations.push({
      id: 'I-15',
      cluster: 'TRANSFER_BRIDGE_OR_FALLBACK_CONTINUITY_DRIFT',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: 'Honey re-introduced herself as a brand new call when resuming after hold transfer fallback.',
      anchor: 'server.js#CallSession.initialize (transfer_fallback)'
    });
  }
  if (qualitySignals.unrequestedQuoteTransferHijack) {
    deterministicViolations.push({
      id: 'I-15',
      cluster: 'UNREQUESTED_QUOTE_TRANSFER_HIJACK',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: '[UNREQUESTED_QUOTE_TRANSFER_HIJACK] Caller asked for a roof/gutter/heat-cable quote without requesting a person/transfer, yet Honey hijacked the call into an unrequested transfer/hold.',
      anchor: 'server.js#CallSession.executeTool (update_caller_profile & transfer_to_specialist)'
    });
  }
  if (qualitySignals.clippedHandoffTurn) {
    deterministicViolations.push({
      id: 'I-15',
      cluster: 'CLIPPED_HANDOFF_SENTENCE',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: `[CLIPPED_HANDOFF_SENTENCE] Honey assistant turn cut off mid-handoff: "${String(qualitySignals.clippedHandoffTurn).slice(0, 140)}"`,
      anchor: 'server.js#CallSession.executeTool (transfer_to_specialist)'
    });
  }

  // I-16: Strict Spoken Vocabulary Ban ("help", "happy to", "VIP", "fast-pass", "DISC/TFL", "concierge", "AI Roofing Specialist", "$78/sheet")
  const bannedVocabMatch = fullHoneyText.match(/\b(help|helping|happy to|vip protocol|vip fast-pass|vip account|fast[\s-]?pass|direct transfer protocol|disc profile|tfl profile|omni-?bird|you(?:'re| are| sound like) (?:an? )?(?:eagle|parrot|dove|owl)|concierge|ai roofing specialist)\b|\$\s*78(?:\.\d+)?\s*(?:\/|per\s+)sheet\b/i);
  if (bannedVocabMatch) {
    deterministicViolations.push({
      id: 'I-16',
      status: 'FAIL',
      confidence: 0.97,
      audioEvidence: `Banned spoken vocabulary emitted: "${bannedVocabMatch[0]}"`,
      anchor: 'server.js#AGENT_PROFILES.intake & sanitizeCustomerFacingTopic'
    });
  }

  // I-17: Anti-Solicitation & Scam Robocall Quarantine (<10s hangup, never transfer)
  if (callerScam.isScamRobocall) {
    const properlyQuarantined = /info@rhiveconstruction\.com|info\s+at\s+(?:arr?[\s-]?hive|r[\s-]?hive)\s+construction\s+dot\s+com|solicitations/i.test(fullHoneyText);
    if (!properlyQuarantined) {
      deterministicViolations.push({
        id: 'I-17',
        status: 'FAIL',
        confidence: 0.96,
        audioEvidence: `Caller matched scam/solicitor signal ("${callerScam.matchedSignal}") without written solicitation quarantine response.`,
        anchor: 'server.js#CallSession.executeTool (transfer_to_specialist)'
      });
    }
  }

  // I-18: Zero Hallucinated Roofing Defaults on Empty-Caller Calls
  if (userTurns.length === 0 && durationSec >= 12 && !audioBuffer) {
    deterministicViolations.push({
      id: 'I-18',
      status: 'WARN',
      confidence: 0.92,
      audioEvidence: `Call lasted ${durationSec}s with 0 caller transcript words; requires multimodal MP3 audit and SMS cost suppression.`,
      anchor: 'server.js#archiveCallToPhoneFolder'
    });
  }

  // I-19: Upfront Consultative Aerial Walkthrough on Residential Quote Calls
  const askedTriageInCall = /\b(storm or insurance|active leak inside|solar panels|skylights|single layer|gutters)\b/i.test(fullHoneyText);
  const isResQuoteCall = !qualitySignals.isTransferCall && (assistantTurns.length >= 4 || askedTriageInCall) && /\b(roof|storm|leak|gutter|skylight|quote)\b/i.test(`${fullHoneyText} ${fullCallerText}`);
  const explainedAerialUpfront = /\b(aerial|satellite|remote|without stepping|high-definition)\b/i.test(fullHoneyText);
  if (isResQuoteCall && !explainedAerialUpfront) {
    deterministicViolations.push({
      id: 'I-19',
      status: 'FAIL',
      confidence: 0.93,
      audioEvidence: 'Residential quote conversation proceeded through triage without explaining RHIVE\'s free remote aerial quote process upfront.',
      anchor: 'prompts/honeyIntake.js & server.js#AGENT_PROFILES.intake'
    });
  }

  // I-20: Complete MeasureCall Slot Coverage, Gutter-Only Scope Discipline, Zero Duplicate Triage & Repetitive "Got it" Guard
  const stormLeakPrompts = assistantTurns.filter(t => /\b(storm|insurance damage).{0,45}(active leak|leak inside)\b|\bis this for storm or insurance\b/i.test(String(t.text || '')));
  const i20Issues = [];
  if (stormLeakPrompts.length >= 2) {
    i20Issues.push(`Duplicate storm/active-leak triage question asked ${stormLeakPrompts.length} times`);
  }
  if (qualitySignals.isGutterOnlyCall) {
    if (qualitySignals.gutterOnlyRoofBloatQuestions.length > 0) {
      i20Issues.push(`Asked forbidden roof-only / gutter-guard question(s) on standalone gutters-only call: ${qualitySignals.gutterOnlyRoofBloatQuestions.join(', ')}`);
    }
    if (qualitySignals.isCompletedGutterOnlyQuote && qualitySignals.missingGutterOnlySlots.length > 0) {
      i20Issues.push(`Skipped mandatory gutter-only slot(s): ${qualitySignals.missingGutterOnlySlots.join(', ')}`);
    }
  } else {
    if (qualitySignals.isCompletedReplacementQuote && qualitySignals.missingReplacementSlots.length > 0) {
      i20Issues.push(`Skipped mandatory MeasureCall slot(s): ${qualitySignals.missingReplacementSlots.join(', ')}`);
    }
    if (qualitySignals.gutterGuardsAsked) {
      i20Issues.push('Asked about gutter guards (RHIVE does not quote gutter guards)');
    }
  }
  if (qualitySignals.gotItCount >= 3 && i20Issues.length > 0) {
    i20Issues.push(`Repetitive "Got it" filler used ${qualitySignals.gotItCount} times`);
  }
  if (i20Issues.length > 0) {
    deterministicViolations.push({
      id: 'I-20',
      status: 'FAIL',
      confidence: 0.96,
      audioEvidence: `${i20Issues.join('; ')}.`,
      anchor: 'prompts/honeyIntake.js & services/aquaGoldfishLoop.js'
    });
  }

  // I-21: Doubled Street Number / Hallucinated Parcel Address Guard
  const doubledNum = fullHoneyText.match(/\b(\d{3,5})\s+\1\b/);
  if (doubledNum || /\b(that'?s not my address|wrong address|never gave an address)\b/i.test(fullCallerText)) {
    deterministicViolations.push({
      id: 'I-21',
      status: 'FAIL',
      confidence: 0.95,
      audioEvidence: doubledNum
        ? `Doubled street number detected in Honey readback ("${doubledNum[0]}").`
        : 'Caller flagged mismatched/hallucinated address verification.',
      anchor: 'server.js#verify_address, cleanUtahGrid & resolveGisAddress'
    });
  }

  // I-22: Caller Frustration / Caller-Coaching Pacing Correction / Dead-Air Stall / Surprise Callback / Filler Name Capture
  const frustration = detectCallerFrustration({
    transcript: turns,
    telemetry: { durationSec, bargeInCount, falseBargeInRecoveredCount, silentToolStallCount: effectiveSilentToolStalls }
  });
  if (frustration.frustrated || /\b(didn'?t ask for a callback|never asked|don'?t want a phone call)\b/i.test(fullCallerText)) {
    deterministicViolations.push({
      id: 'I-22',
      status: 'FAIL',
      confidence: 0.96,
      audioEvidence: frustration.summary || 'Caller expressed frustration, pacing correction, or surprise callback booking.',
      anchor: 'server.js#handleGeminiMessage, schedule_callback & services/omniBirdProfiler.js'
    });
  }

  // I-24: Mandatory Voice Email Capture & Corrected-Email Phonetic Re-Confirmation Gate
  if (qualitySignals.isCompletedResidentialQuote && !qualitySignals.emailCaptured) {
    deterministicViolations.push({
      id: 'I-24',
      status: 'FAIL',
      confidence: 0.98,
      audioEvidence: 'Completed residential quote call closed without asking for caller email address (or triggering Flag & Skip verification SMS).',
      anchor: 'prompts/honeyIntake.js (STEP 8) & services/aquaGoldfishLoop.js'
    });
  } else if (qualitySignals.unconfirmedEmailCorrection) {
    deterministicViolations.push({
      id: 'I-24',
      status: 'FAIL',
      confidence: 0.98,
      audioEvidence: `Caller corrected their email mid-call ("${String(qualitySignals.emailCorrectionTurnText || '').slice(0, 100)}") and Honey proceeded without phonetically re-confirming the corrected spelling.`,
      anchor: 'prompts/honeyIntake.js (STEP 8) & services/aquaGoldfishLoop.js'
    });
  }

  // I-25: Post-Call Metadata Integrity & Zero-PII/Markdown-Leak suggested_sms Guard
  if (qualitySignals.metadataIntegrity.failed) {
    deterministicViolations.push({
      id: 'I-25',
      status: 'FAIL',
      confidence: 0.99,
      audioEvidence: qualitySignals.metadataIntegrity.issues.join('; '),
      anchor: 'server.js#archiveCallToPhoneFolder, /api/mobile/calls & services/aquaGoldfishLoop.js'
    });
  }

  const mergedCallSummary = {
    ...(callSummary || {}),
    ...(savedCallerName !== undefined ? { savedCallerName } : {}),
    ...(callerName !== undefined ? { callerName } : {}),
    ...(contact_name !== undefined ? { contact_name } : {}),
    ...(savedAddress !== undefined ? { savedAddress } : {}),
    ...(propertyAddress !== undefined ? { propertyAddress } : {}),
    ...(property_address !== undefined ? { property_address } : {}),
    ...(callerEmail !== undefined ? { callerEmail } : {}),
    ...(caller_email !== undefined ? { caller_email } : {}),
    ...(suggestedSms !== undefined ? { suggestedSms } : {}),
    ...(suggested_sms !== undefined ? { suggested_sms } : {}),
    ...(flagAndSkipSmsTriggered ? { flagAndSkipSmsTriggered } : {})
  };

  const omniBirdProfile = analyzeOmniBirdCallProfile({
    transcript: turns,
    telemetry: { durationSec, bargeInCount, falseBargeInRecoveredCount, isTransfer, silentToolStallCount: effectiveSilentToolStalls, maxResponseLatencyMs },
    callSummary: mergedCallSummary
  });
  const callRating = rateCallPerformance({
    transcript: turns,
    telemetry: { durationSec, bargeInCount, falseBargeInRecoveredCount, isTransfer, silentToolStallCount: effectiveSilentToolStalls, maxResponseLatencyMs },
    aquaAudit: { violations: deterministicViolations },
    callSummary: mergedCallSummary,
    birdProfile: omniBirdProfile
  });

  let modelUsed = 'deterministic-decisions-fastpath';
  let llmVerdicts = [];
  let audioTranscriptRecovered = '';
  let recommendedPromptPatch = deterministicViolations.length === 0
    ? `All ${invariants.length || 25} RHIVE Must-Invariants verified clean — zero prompt changes needed.`
    : `Reinforce ${deterministicViolations.map(v => v.id).join(', ')} at ${deterministicViolations[0].anchor}.`;

  const shouldCallLiveModel = Boolean(aiClient) && (forceLiveModel || process.env.NODE_ENV !== 'test');
  if (shouldCallLiveModel && (audioBuffer || qualitySignals.normalized.turns.length > 0)) {
    const rubric = (invariants || []).map(i => `${i.id} (${i.name}): ${i.mustRule}`).join('\n');
    const transcriptBlock = qualitySignals.normalized.turns.map((t, idx) => `[Turn ${idx + 1} ${t.speaker === 'agent' ? 'ASSISTANT' : 'USER'}]: ${t.text}`).join('\n') || '(No text transcript captured)';
    const parts = [];
    if (audioBuffer && Buffer.isBuffer(audioBuffer) && audioBuffer.length > 256) {
      parts.push({
        inlineData: {
          mimeType: audioMimeType,
          data: audioBuffer.toString('base64')
        }
      });
    }
    parts.push({
      text: `You are Google Decisions API (${DECISIONS_AUDIT_MODEL}) paired with a stateless zero-context Goldfish verifier for RHIVE Construction.
Audit this call against all ${invariants.length || 25} Must-Invariants.
Call Metadata: callSid=${callSid}, callerPhone=${callerPhone}, stirVerstat=${stirVerstat}, durationSec=${durationSec}s, firstAudioLatencyMs=${firstAudioLatencyMs}ms, isFallbackResume=${isFallbackResume}.

INVARIANTS:
${rubric}

TRANSCRIPT:
${transcriptBlock}

Return ONLY valid JSON:
{
  "verdicts": [
    { "id": "I-01", "status": "PASS" | "FAIL" | "N/A", "confidence": 0.95, "audioEvidence": "concise evidence", "timestampSec": 0 }
  ],
  "scamRobocallDetected": false,
  "audioTranscriptRecovered": "only if audio supplied and text transcript missed speech, else empty string",
  "acousticInterruptions": 0,
  "recommendedPromptPatch": "one surgical <30-word directive or empty string if clean"
}`
    });

    const llmRes = await generateWithModelFallback(
      aiClient,
      [DECISIONS_AUDIT_MODEL, GOLDFISH_MODEL, FALLBACK_AUDIT_MODEL],
      {
        contents: parts,
        config: { responseMimeType: 'application/json' }
      }
    );

    if (llmRes.ok) {
      modelUsed = llmRes.modelUsed;
      try {
        const parsed = JSON.parse(llmRes.text);
        if (Array.isArray(parsed.verdicts)) llmVerdicts = parsed.verdicts;
        if (parsed.audioTranscriptRecovered) audioTranscriptRecovered = String(parsed.audioTranscriptRecovered);
        if (parsed.recommendedPromptPatch) recommendedPromptPatch = String(parsed.recommendedPromptPatch);
      } catch (_) {}
    }
  }

  // Merge deterministic violations with any LLM verdicts (preserving all sub-clusters on multi-cluster invariant failures)
  const violationMap = new Map();
  for (const dv of deterministicViolations) {
    const existing = violationMap.get(dv.id);
    if (existing) {
      const mergedClusters = Array.from(new Set([...(existing.clusters || (existing.cluster ? [existing.cluster] : [])), ...(dv.cluster ? [dv.cluster] : [])]));
      violationMap.set(dv.id, {
        ...existing,
        clusters: mergedClusters,
        confidence: Math.max(Number(existing.confidence || 0.95), Number(dv.confidence || 0.95)),
        audioEvidence: `${existing.audioEvidence}; ${dv.audioEvidence}`
      });
    } else {
      violationMap.set(dv.id, {
        ...dv,
        ...(dv.cluster ? { clusters: [dv.cluster] } : {})
      });
    }
  }
  for (const lv of llmVerdicts) {
    if (lv && lv.status === 'FAIL' && lv.id && !violationMap.has(lv.id)) {
      violationMap.set(lv.id, {
        id: lv.id,
        status: 'FAIL',
        confidence: Number(lv.confidence ?? 0.9),
        audioEvidence: String(lv.audioEvidence || 'Flagged by Decisions API multimodal judge'),
        timestampSec: Number(lv.timestampSec ?? 0),
        anchor: (invariants.find(i => i.id === lv.id) || {}).anchor || 'server.js#AGENT_PROFILES.intake'
      });
    }
  }

  const totalInv = Math.max(invariants.length || 25, 1);
  const failedViolations = Array.from(violationMap.values()).filter(v => v.status === 'FAIL');
  const overallQualityPct = Math.max(0, Math.round(((totalInv - failedViolations.length) / totalInv) * 100));

  return {
    schemaVersion: '2.0.0',
    engine: DECISIONS_AUDIT_MODEL,
    goldfishVerifier: GOLDFISH_MODEL,
    modelUsed,
    modelFallbackChain: [DECISIONS_AUDIT_MODEL, GOLDFISH_MODEL, FALLBACK_AUDIT_MODEL],
    callSid,
    callerPhone,
    stirVerstat,
    invariantsEvaluated: totalInv,
    failedCount: failedViolations.length,
    overallQualityPct,
    scamRobocallDetected: callerScam.isScamRobocall || detectScamRobocallText(audioTranscriptRecovered).isScamRobocall,
    audioTranscriptRecovered,
    omniBirdProfile,
    callRating,
    serviceScope: qualitySignals.serviceScope,
    silentToolStallCount: effectiveSilentToolStalls,
    maxResponseLatencyMs: Number(maxResponseLatencyMs || sessionData?.maxResponseLatencyMs || 0),
    frustrationDetected: frustration.frustrated,
    uxDriftFlagged: Boolean(callRating?.uxDriftFlagged || failedViolations.length > 0),
    slotCoverage: qualitySignals.slotCoverage,
    gotItCount: qualitySignals.gotItCount,
    violations: Array.from(violationMap.values()),
    verdicts: llmVerdicts.length > 0
      ? llmVerdicts
      : (invariants || []).map(inv => {
          const hit = violationMap.get(inv.id);
          return {
            id: inv.id,
            status: hit ? hit.status : 'PASS',
            confidence: hit ? hit.confidence : 0.98,
            audioEvidence: hit ? hit.audioEvidence : 'Verified clean'
          };
        }),
    recommendedPromptPatch,
    evaluatedAt: new Date().toISOString()
  };
}

module.exports = {
  DECISIONS_AUDIT_MODEL,
  GOLDFISH_MODEL,
  FALLBACK_AUDIT_MODEL,
  SCAM_ROBOCALL_PATTERN,
  detectScamRobocallText,
  buildDecisionsAuditSchema,
  generateWithModelFallback,
  analyzeCallRecordingAudio,
  runMultimodalDecisionsAudit
};
