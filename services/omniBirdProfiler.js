/**
 * ============================================================================
 * RHIVE "OMNI-BIRD" TFL/DISC PSYCHOMETRIC PROFILER & QCI CALL RATING ENGINE
 * ============================================================================
 * Implements:
 *   1. Omni-Bird Psychometric Framework (DISC + Transformational Leadership
 *      + Enneagram + MPO Hardware/Armor/Propulsion/Wings + Crisis Pivots)
 *   2. Guaranteed unique DISC percentages summing to exactly 100%
 *   3. Qubit Clarity Index (QCI 0-100 = Signal 40 + Brand 30 + Safety 30)
 *   4. Acoustic/Turn Listening & Timing Score + Real Transcript Sentiment
 *   5. Caller Frustration & UX-Drift Detector (replaces mock 0.94 defaults)
 * ============================================================================
 */

const BIRD_PROFILES = Object.freeze({
  Eagle: {
    bird: 'Eagle',
    emoji: '🦅',
    disc: 'D',
    discLabel: 'Dominant (D)',
    coreTraits: 'Direct, brief, results-oriented, assertive',
    bestFriendMove: 'Be brief. Give them control and bottom-line options.',
    buyingTrigger: 'Speed & Competence',
    salesCycle: 'Fast (< 3 Days)',
    priceMeaning: 'Asks price to negotiate and make a rapid decision',
    vibeMatch: 'Be brief, brilliant, and decisive. Put the bottom line up front.',
    winPhrase: 'I audited the aerial specs and here are your two fastest options to get this locked in this week.',
    avoidPhrase: 'We can take plenty of time later to explore how you feel about the process.',
    keywords: [
      'cost', 'price', 'how much', 'timeline', 'asap', 'now', 'today', 'fast', 'quick',
      'quickly', 'schedule', 'contract', 'bottom line', 'straight', 'cut to', 'soon',
      'how soon', 'manager', 'owner', 'michael', 'decision', 'stop interrupting', 'skip'
    ]
  },
  Parrot: {
    bird: 'Parrot',
    emoji: '🦜',
    disc: 'I',
    discLabel: 'Influential (I)',
    coreTraits: 'Enthusiastic, social, optimistic, expressive',
    bestFriendMove: 'Be warm and enthusiastic. Let them share their vision.',
    buyingTrigger: 'Connection & Visual Pride',
    salesCycle: 'Fast with Enthusiastic Momentum',
    priceMeaning: 'Checks design value and bragging rights with neighbors',
    vibeMatch: 'Match their upbeat energy, affirm their vision, and keep momentum bright.',
    winPhrase: 'We will make this roof look incredible and handle every step smoothly so you love the finished result.',
    avoidPhrase: 'Please hold while I recite section four of our standard statutory disclosure.',
    keywords: [
      'love', 'excited', 'beautiful', 'amazing', 'awesome', 'great', 'cool', 'neighbors',
      'curb appeal', 'design', 'color', 'look', 'modern', 'wonderful', 'fantastic',
      'friends', 'referral', 'happy', 'glad', 'haha', 'thank you so much'
    ]
  },
  Dove: {
    bird: 'Dove',
    emoji: '🕊️',
    disc: 'S',
    discLabel: 'Steady (S)',
    coreTraits: 'Patient, loyal, harmony-seeking, safety-focused',
    bestFriendMove: 'Be gentle, explain every step upfront, and guarantee safety.',
    buyingTrigger: 'Trust, Safety & Clear Walkthrough',
    salesCycle: 'Measured (Needs Reassurance)',
    priceMeaning: 'Asks price to ensure household safety, fairness, and long-term affordability',
    vibeMatch: 'Slow the rush, explain what happens next clearly, and provide steady reassurance.',
    winPhrase: 'You will not have to guess a thing—here is the step-by-step aerial quote process and our protection guarantee.',
    avoidPhrase: 'Sign right now before this slot disappears or the crew moves on.',
    keywords: [
      'safe', 'safety', 'warranty', 'family', 'home', 'trust', 'guarantee', 'appreciate',
      'comfortable', 'worried', 'scared', 'nervous', 'careful', 'protect', 'peace',
      'insurance', 'leak', 'damage', 'dripping', 'help', 'please', 'step by step', 'walk me through'
    ]
  },
  Owl: {
    bird: 'Owl',
    emoji: '🦉',
    disc: 'C',
    discLabel: 'Conscientious (C)',
    coreTraits: 'Analytical, precise, skeptical, detail-oriented',
    bestFriendMove: 'Be exact, cite verified facts, and never guess or hand-wave.',
    buyingTrigger: 'Accuracy, Proof & Transparency',
    salesCycle: 'Methodical (Verifies Specs First)',
    priceMeaning: 'Asks price to audit material specifications, scope, and cost breakdown',
    vibeMatch: 'Lead with verified facts, transparent scope, and zero guesswork.',
    winPhrase: 'Here is the exact verified scope, shingle rating, and transparent breakdown so nothing is assumed.',
    avoidPhrase: 'Don\'t worry about the numbers, we can figure out the rough details later.',
    keywords: [
      'specs', 'spec', 'specification', 'data', 'research', 'process', 'numbers', 'exact',
      'detail', 'details', 'verify', 'verified', 'spelled', 'F-A-I-R', 'explain', 'why',
      'how does', 'breakdown', 'layers', 'ventilation', 'slat', 'code', 'uppa', 'audit',
      'compare', 'tier', 'duration', 'surenail', 'rating', 'wind', 'class 4'
    ]
  }
});

const ARCHETYPE_NAMES = Object.freeze({
  'Eagle+Owl': 'The Strategic Commander',
  'Eagle+Parrot': 'The Visionary Driver',
  'Eagle+Dove': 'The Protective Executor',
  'Parrot+Eagle': 'The Disruptive Enthusiast',
  'Parrot+Dove': 'The Warm Ambassador',
  'Parrot+Owl': 'The Creative Strategist',
  'Dove+Eagle': 'The Quiet Pillar',
  'Dove+Parrot': 'The Heartfelt Connector',
  'Dove+Owl': 'The Careful Guardian',
  'Owl+Eagle': 'The Systems Architect',
  'Owl+Parrot': 'The Insightful Analyst',
  'Owl+Dove': 'The Precision Steward'
});

const CRISIS_PIVOTS = Object.freeze({
  Eagle: {
    bird: 'Eagle',
    stressTrigger: 'Loss of Control',
    panicBehavior: 'Becomes direct, frustrated, sharp, or demanding when interrupted or stalled.',
    pivotName: 'The "Mirror" Pivot',
    script: 'Give two clean, grounded choices immediately: "You are right to call that out. Here are our two immediate paths forward: A or B—which do you prefer?"'
  },
  Parrot: {
    bird: 'Parrot',
    stressTrigger: 'Social Friction / Feeling Ignored',
    panicBehavior: 'Talks fast or circles back repeatedly when warmth drops.',
    pivotName: 'The "Feel" Pivot',
    script: 'Validate their feeling first, then bridge to a bright win: "I hear how frustrating that sounded—let\'s clear that right up so this feels effortless."'
  },
  Dove: {
    bird: 'Dove',
    stressTrigger: 'Uncertainty / Unexplained Steps',
    panicBehavior: 'Hesitates, withdraws, or resists unexplained surprise bookings.',
    pivotName: 'The "Safe" Pivot',
    script: 'Soften pace and eliminate ambiguity: "Let me walk you through the exact free remote aerial process first—nothing is booked without your clear yes."'
  },
  Owl: {
    bird: 'Owl',
    stressTrigger: 'Inaccuracy / Hallucinated Data',
    panicBehavior: 'Corrects misspellings/bad addresses sharply and loses trust on vague answers.',
    pivotName: 'The "Audit" Pivot',
    script: 'Never bluff—state verified facts only: "Thank you for catching that. Let me verify the exact spelling and parcel address cleanly before we go one step further."'
  }
});

/**
 * Normalize transcript inputs (string, array of turns, or callerLines array)
 * into structured { callerText, agentText, turns, callerTurns, agentTurns }.
 */
function normalizeConversationInput({ callerLines = [], transcript = [], conversationTranscript = [] } = {}) {
  const rawTurns = Array.isArray(transcript) && transcript.length > 0
    ? transcript
    : (Array.isArray(conversationTranscript) ? conversationTranscript : []);

  const turns = [];
  const callerTurns = [];
  const agentTurns = [];

  for (const item of rawTurns) {
    if (!item) continue;
    if (typeof item === 'string') {
      const cleaned = item.trim();
      if (!cleaned) continue;
      const lower = cleaned.toLowerCase();
      if (lower.startsWith('caller:') || lower.startsWith('user:')) {
        const text = cleaned.replace(/^(caller|user):\s*/i, '').trim();
        turns.push({ speaker: 'caller', text });
        callerTurns.push(text);
      } else if (lower.startsWith('honey:') || lower.startsWith('agent:') || lower.startsWith('ai:')) {
        const text = cleaned.replace(/^(honey|agent|ai):\s*/i, '').trim();
        turns.push({ speaker: 'agent', text });
        agentTurns.push(text);
      } else {
        turns.push({ speaker: 'caller', text: cleaned });
        callerTurns.push(cleaned);
      }
      continue;
    }

    const speakerRaw = String(item.speaker || item.role || item.author || '').toLowerCase();
    const text = String(item.text || item.content || item.utterance || '').trim();
    if (!text) continue;
    const isCaller = speakerRaw.includes('user') || speakerRaw.includes('caller') || speakerRaw.includes('customer');
    const isAgent = speakerRaw.includes('honey') || speakerRaw.includes('model') || speakerRaw.includes('agent') || speakerRaw.includes('assistant');
    const normSpeaker = isCaller ? 'caller' : (isAgent ? 'agent' : 'caller');
    turns.push({ speaker: normSpeaker, text });
    if (normSpeaker === 'caller') callerTurns.push(text);
    else agentTurns.push(text);
  }

  if (Array.isArray(callerLines) && callerLines.length > 0 && callerTurns.length === 0) {
    for (const line of callerLines) {
      const text = String(line || '').trim();
      if (!text) continue;
      callerTurns.push(text);
      turns.push({ speaker: 'caller', text });
    }
  } else if (typeof transcript === 'string' && transcript.trim() && turns.length === 0) {
    const lines = transcript.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (lower.startsWith('honey:') || lower.startsWith('agent:') || lower.startsWith('ai:')) {
        const text = line.replace(/^(honey|agent|ai):\s*/i, '').trim();
        turns.push({ speaker: 'agent', text });
        agentTurns.push(text);
      } else {
        const text = line.replace(/^(caller|user):\s*/i, '').trim();
        turns.push({ speaker: 'caller', text });
        callerTurns.push(text);
      }
    }
  }

  return {
    turns,
    callerTurns,
    agentTurns,
    callerText: callerTurns.join(' ').trim(),
    agentText: agentTurns.join(' ').trim()
  };
}

function countKeywordHits(textLower, keywords) {
  let score = 0;
  const matched = [];
  for (const kw of keywords) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`\\b${escaped}\\b`, 'gi');
    const hits = textLower.match(rx);
    if (hits && hits.length > 0) {
      score += hits.length * (kw.includes(' ') ? 3 : 2);
      matched.push(kw);
    }
  }
  return { score, matched };
}

/**
 * Produce strictly unique integer percentages for { D, I, S, C } that sum to 100
 * while preserving the preference order.
 */
function normalizeUniqueDiscPercentages(rawScores, tieBreakerHint = 'Eagle') {
  const order = ['D', 'I', 'S', 'C'];
  const tiePriority = tieBreakerHint === 'Parrot'
    ? { I: 4, D: 3, C: 2, S: 1 }
    : { D: 4, I: 3, C: 2, S: 1 };

  const ranked = order
    .map((k) => ({ k, val: Math.max(1, Number(rawScores[k] || 1)) }))
    .sort((a, b) => (b.val - a.val) || (tiePriority[b.k] - tiePriority[a.k]));

  const sum = ranked.reduce((acc, r) => acc + r.val, 0) || 1;
  const pct = {};
  let running = 0;
  for (let i = 0; i < ranked.length; i++) {
    if (i === ranked.length - 1) {
      pct[ranked[i].k] = Math.max(5, 100 - running);
    } else {
      const share = Math.max(6, Math.round((ranked[i].val / sum) * 100));
      pct[ranked[i].k] = share;
      running += share;
    }
  }

  // Rebalance sum to exact 100
  let total = order.reduce((acc, k) => acc + pct[k], 0);
  while (total !== 100) {
    if (total > 100) {
      const target = [...ranked].reverse().find((r) => pct[r.k] > 5) || ranked[0];
      pct[target.k] -= 1;
      total -= 1;
    } else {
      pct[ranked[0].k] += 1;
      total += 1;
    }
  }

  // Guarantee strict uniqueness across all 4 traits (D, I, S, C) preserving rank order
  const rankKeys = ranked.map((r) => r.k);
  const minFloors = [26, 20, 14, 8];
  // Enforce strictly decreasing sequence with minimal deltas while preserving sum === 100
  for (let pass = 0; pass < 12; pass++) {
    const vals = rankKeys.map((k) => pct[k]);
    const uniqueCount = new Set(vals).size;
    const strictlyDescending = vals[0] > vals[1] && vals[1] > vals[2] && vals[2] > vals[3];
    if (uniqueCount === 4 && strictlyDescending && vals.every((v) => v >= 5)) {
      break;
    }
    // Step down duplicates from top to bottom
    for (let i = 0; i < 3; i++) {
      const hi = rankKeys[i];
      const lo = rankKeys[i + 1];
      if (pct[hi] <= pct[lo]) {
        const needed = pct[lo] - pct[hi] + 1;
        if (pct[lo] - needed >= 5) {
          pct[lo] -= needed;
          pct[hi] += needed;
        } else if (pct[rankKeys[3]] > 6) {
          pct[hi] += 1;
          pct[rankKeys[3]] -= 1;
        } else {
          pct[hi] += 1;
          pct[lo] = Math.max(5, pct[lo] - 1);
        }
      }
    }
    // Re-check sum after adjustments
    const diff = 100 - order.reduce((acc, k) => acc + pct[k], 0);
    if (diff !== 0) {
      pct[rankKeys[0]] += diff;
    }
  }

  // Final deterministic guard if extreme skewed distribution still collided
  if (new Set(order.map((k) => pct[k])).size !== 4) {
    const fallbackWeights = [42, 28, 19, 11];
    rankKeys.forEach((k, idx) => {
      pct[k] = fallbackWeights[idx] || minFloors[idx];
    });
  }

  return pct;
}

/**
 * Detect caller frustration, interruption complaints, repetitions, and UX breakdowns.
 */
function detectCallerFrustration({ callerLines = [], transcript = [], conversationTranscript = [], telemetry = {} } = {}) {
  const { callerText, agentTurns, callerTurns } = normalizeConversationInput({
    callerLines,
    transcript,
    conversationTranscript
  });
  const lower = callerText.toLowerCase();
  const signals = [];
  let score = 0;

  const frustrationPatterns = [
    { rx: /\b(cut me off|cutting me off|stop interrupting|let me finish|listening to me|hello\?\s*hello)\b/gi, weight: 28, label: 'caller_cut_off_or_interrupted' },
    { rx: /\b(already told you|i just said|repeat myself|how many times|stop repeating|didn'?t ask|nobody asked|what are you doing|are you kidding)\b/gi, weight: 24, label: 'repetition_or_confusion_complaint' },
    { rx: /\b(that'?s not my address|wrong address|no[, ]+i said|not fairson)\b/gi, weight: 14, label: 'capture_mismatch_correction' },
    { rx: /\b(why did you book|didn'?t ask for a callback|don'?t want a phone call|never mind|forget it|just get me a person|real person|human)\b/gi, weight: 22, label: 'unwanted_action_or_escalation' },
    { rx: /\b(frustrated|annoyed|upset|ridiculous|terrible|waste of time|hang up|hung up)\b/gi, weight: 26, label: 'explicit_frustration_language' }
  ];

  for (const pat of frustrationPatterns) {
    const hits = lower.match(pat.rx);
    if (hits && hits.length > 0) {
      score += pat.weight * Math.min(2, hits.length);
      signals.push({ label: pat.label, count: hits.length, sample: hits[0] });
    }
  }

  const falseRecoveries = Number(telemetry.falseBargeInRecoveredCount || telemetry.false_barge_in_recovered_count || 0);
  if (falseRecoveries >= 2) {
    score += falseRecoveries * 14;
    signals.push({ label: 'false_barge_in_recovery_storm', count: falseRecoveries });
  }

  // Duplicate consecutive/near-identical agent questions inflate caller friction
  const normalizedAgentQuestions = agentTurns
    .map((t) => t.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim())
    .filter((t) => t.length > 20);
  const seenQ = new Map();
  let duplicateAgentPrompts = 0;
  for (const q of normalizedAgentQuestions) {
    const stem = q.slice(0, 65);
    const prev = seenQ.get(stem) || 0;
    if (prev >= 1) duplicateAgentPrompts += 1;
    seenQ.set(stem, prev + 1);
  }
  if (duplicateAgentPrompts > 0) {
    score += duplicateAgentPrompts * 15;
    signals.push({ label: 'duplicate_agent_question_loop', count: duplicateAgentPrompts });
  }

  const boundedScore = Math.min(100, score);
  const frustrated = boundedScore >= 24 || signals.some((s) => s.label === 'false_barge_in_recovery_storm' && s.count >= 2 && callerTurns.length >= 2);
  const severity = boundedScore >= 60 ? 'high' : (boundedScore >= 24 ? 'medium' : 'low');

  return {
    frustrated,
    severity,
    score: boundedScore,
    signals,
    summary: frustrated
      ? `Caller experienced friction (${signals.map((s) => s.label).join(', ')})`
      : 'No caller frustration signals detected.'
  };
}

/**
 * Analyze a call into a complete RHIVE Omni-Bird Psychometric Profile.
 */
function analyzeOmniBirdCallProfile(input = {}) {
  const {
    callerLines = [],
    transcript = [],
    conversationTranscript = [],
    telemetry = {},
    callSummary = {},
    callerName = ''
  } = input;

  const { callerText, callerTurns, agentText } = normalizeConversationInput({
    callerLines,
    transcript,
    conversationTranscript
  });

  const combinedCallerWords = callerText ? callerText.split(/\s+/).filter(Boolean).length : 0;
  const insufficientSpeechData = combinedCallerWords < 12 || callerTurns.length < 2;

  const lower = callerText.toLowerCase();
  const fullLower = `${lower} ${String(callSummary?.summary || '').toLowerCase()}`;

  // Score base species
  const dHit = countKeywordHits(lower, BIRD_PROFILES.Eagle.keywords);
  const iHit = countKeywordHits(lower, BIRD_PROFILES.Parrot.keywords);
  const sHit = countKeywordHits(lower, BIRD_PROFILES.Dove.keywords);
  const cHit = countKeywordHits(lower, BIRD_PROFILES.Owl.keywords);

  let rawD = 12 + dHit.score;
  let rawI = 10 + iHit.score;
  let rawS = 11 + sHit.score;
  let rawC = 11 + cHit.score;

  // Pace & structural NLP adjustments
  const avgWordsPerTurn = callerTurns.length > 0 ? combinedCallerWords / callerTurns.length : 0;
  if (avgWordsPerTurn > 0 && avgWordsPerTurn <= 7) rawD += 6; // Terse / brisk
  if (avgWordsPerTurn >= 14) rawS += 4;
  if ((lower.match(/\?/g) || []).length >= 2) rawC += 5; // Investigative questions
  if ((lower.match(/!/g) || []).length >= 1) rawI += 4;

  // Roofing context variables from DISC_TFL_PROMPT_AI.txt
  const hasLeakOrDamage = /\b(leak|leaking|dripping|water|storm|damage|hail|emergency|tarp)\b/i.test(lower);
  const hasContractOrTimelineContext = /\b(contract|timeline|cost|price|quote|fast|asap|week|today|tomorrow)\b/i.test(lower);
  const hasDesignOrAestheticContext = /\b(design|color|look|neighbors|beautiful|modern|style|curb)\b/i.test(lower);
  const hasInnovationCue = /\b(modern|newest|tech|technology|solar|tesla|aerial|satellite|class 4|flex|quantum|innovative)\b/i.test(fullLower);
  const hasTraditionalCue = /\b(proven|standard|traditional|reliable|basic|normal|regular|insurance baseline)\b/i.test(fullLower);
  const hasUrgencyCue = /\b(asap|today|now|right away|urgent|immediately|this week|fast|hurry|dripping)\b/i.test(lower) || hasLeakOrDamage;
  const hasSteadyPaceCue = /\b(no rush|take our time|think about it|next month|spring|summer|eventually|comparing)\b/i.test(lower);
  const hasEmotionalCue = /\b(worried|scared|nervous|frustrated|upset|cut me off|excited|love|awesome|angry)\b/i.test(lower) || hasLeakOrDamage;
  const hasStoicCue = /\b(specs|numbers|breakdown|just want|send me|schedule|timeline|verify)\b/i.test(lower) && !/\b(worried|scared|upset|frustrated)\b/i.test(lower);

  if (hasLeakOrDamage) {
    rawD += 3;
    rawS += 3;
  }

  const tieBreakerHint = hasDesignOrAestheticContext && !hasContractOrTimelineContext ? 'Parrot' : 'Eagle';
  const discBreakdown = normalizeUniqueDiscPercentages(
    { D: rawD, I: rawI, S: rawS, C: rawC },
    tieBreakerHint
  );

  const discToBird = { D: 'Eagle', I: 'Parrot', S: 'Dove', C: 'Owl' };
  const sortedTraits = Object.entries(discBreakdown).sort((a, b) => b[1] - a[1]);
  const primaryBird = discToBird[sortedTraits[0][0]];
  const secondaryBird = discToBird[sortedTraits[1][0]];
  const archetypeName = ARCHETYPE_NAMES[`${primaryBird}+${secondaryBird}`] || 'The Balanced Decision-Maker';

  // Hardware assignments
  const headgear = hasInnovationCue && !hasTraditionalCue ? 'Circuit Crown' : 'Stone Helmet';
  const backProp = hasUrgencyCue && !hasSteadyPaceCue ? 'Jetpack' : 'Backpack/Anchor';
  const torsoArmor = hasEmotionalCue && !hasStoicCue ? 'Feathers' : 'Chrome Plate';
  const eyeWear = (primaryBird === 'Eagle' || primaryBird === 'Parrot' || avgWordsPerTurn > 10)
    ? 'Wide Lens'
    : 'Monocle';
  let wingTips = 'Green Tips';
  if (/\b(best|neighbors|impress|top|look|premium|status|fast|win)\b/i.test(lower) || primaryBird === 'Eagle' || primaryBird === 'Parrot') {
    wingTips = primaryBird === 'Dove' ? 'Green Tips' : 'Gold Tips';
  }
  if (/\b(specs|exact|proof|data|warranty|right|verify|process|audit)\b/i.test(lower) || primaryBird === 'Owl') {
    wingTips = 'Blue Tips';
  }
  if (primaryBird === 'Dove' || /\b(family|safe|comfortable|peace|everyone|trust)\b/i.test(lower)) {
    wingTips = 'Green Tips';
  }
  const perch = (primaryBird === 'Owl' || /\b(process|step|schedule|specs|plan|explain|quote)\b/i.test(lower))
    ? 'Blueprints'
    : 'Cloud/Branch';

  const baseProfile = BIRD_PROFILES[primaryBird];
  const crisisPivot = CRISIS_PIVOTS[primaryBird];

  const confidencePct = insufficientSpeechData
    ? 48
    : Math.min(96, Math.max(68, 66 + Math.min(18, callerTurns.length * 3) + Math.min(12, (sortedTraits[0][1] - sortedTraits[1][1]))));

  const painPoints = [];
  if (hasLeakOrDamage) painPoints.push('Active Roof Damage / Leak Urgency');
  if (/\b(time|fast|slow|repeat|already|cut me off)\b/i.test(lower)) painPoints.push('Wasted Time / Friction');
  if (/\b(explain|process|how does|what is|confused|callback)\b/i.test(lower) || /\b(warranty|specs|cost|price)\b/i.test(lower)) {
    painPoints.push('Need for Clear Process & Pricing Transparency');
  }
  if (painPoints.length === 0) painPoints.push('Clarity & Reliable Execution');

  return {
    action: 'generate_omni_bird_profile',
    insufficientSpeechData,
    callerWordCount: combinedCallerWords,
    callerTurnCount: callerTurns.length,
    callerName: callerName || callSummary?.callerName || null,
    Profile_Summary: {
      Primary_Bird: primaryBird,
      Secondary_Bird: secondaryBird,
      Archetype_Name: archetypeName,
      Confidence_Score: `${confidencePct}%`,
      Primary_Emoji: baseProfile.emoji
    },
    Visual_Assets_Config: {
      Base_Species: primaryBird,
      Headgear: headgear,
      Torso_Armor: torsoArmor,
      Back_Prop: backProp,
      Eye_Wear: eyeWear,
      Wing_Tips: wingTips,
      Perch: perch
    },
    Psych_Metrics: {
      DISC_Breakdown: discBreakdown,
      Keyword_Hits: {
        Eagle: dHit.matched.slice(0, 6),
        Parrot: iHit.matched.slice(0, 6),
        Dove: sHit.matched.slice(0, 6),
        Owl: cHit.matched.slice(0, 6)
      },
      Pain_Points: painPoints,
      Buying_Trigger: baseProfile.buyingTrigger
    },
    Rapport_Strategy: {
      Vibe_Match: baseProfile.vibeMatch,
      Best_Friend_Move: baseProfile.bestFriendMove,
      The_Win_Phrase: baseProfile.winPhrase,
      The_Avoid_Phrase: baseProfile.avoidPhrase,
      Crisis_Deescalation: `${crisisPivot.pivotName}: ${crisisPivot.script}`
    },
    Roofing_Context: {
      Project_Risk_Tolerance: headgear === 'Circuit Crown' ? 'High (Wants Modern/Verified Tech)' : 'Measured (Wants Proven Protection)',
      Sales_Cycle_Prediction: backProp === 'Jetpack' ? 'Fast (< 3 Days)' : baseProfile.salesCycle,
      Suggested_Product_Tier: headgear === 'Circuit Crown' ? 'Duration FLEX / Quantum Series' : 'Owens Corning Duration w/ SureNail',
      Price_Meaning: baseProfile.priceMeaning
    }
  };
}

/**
 * Rate Honey's overall call performance using RHIVE QCI (Signal 40 + Brand 30 + Safety 30),
 * acoustic Listening/Timing accuracy, consultative Walkthrough quality, and Real Sentiment.
 */
function rateCallPerformance({
  callerLines = [],
  transcript = [],
  conversationTranscript = [],
  telemetry = {},
  aquaAudit = null,
  callSummary = {},
  birdProfile = null
} = {}) {
  const normalized = normalizeConversationInput({ callerLines, transcript, conversationTranscript });
  const profile = birdProfile || analyzeOmniBirdCallProfile({
    callerLines,
    transcript,
    conversationTranscript,
    telemetry,
    callSummary
  });
  const frustration = detectCallerFrustration({
    callerLines,
    transcript,
    conversationTranscript,
    telemetry
  });

  const agentLower = normalized.agentText.toLowerCase();
  const callerLower = normalized.callerText.toLowerCase();
  const deductions = [];

  // 1. QCI: Signal-to-Noise (40 pts)
  let signalToNoise = 40;
  const wordCounts = normalized.agentTurns.map((t) => t.split(/\s+/).filter(Boolean).length);
  const bloatedTurns = wordCounts.filter((w) => w > 42).length;
  if (bloatedTurns > 0) {
    const pen = Math.min(12, bloatedTurns * 4);
    signalToNoise -= pen;
    deductions.push(`Signal (-${pen}): ${bloatedTurns} overly long agent turn(s) > 42 words`);
  }
  const antiPatterns = agentLower.match(/\b(i hope this finds you|just checking in|delve into|unlock the potential|i think|maybe|hopefully|certainly|as an ai)\b/gi);
  if (antiPatterns && antiPatterns.length > 0) {
    const pen = Math.min(12, antiPatterns.length * 4);
    signalToNoise -= pen;
    deductions.push(`Signal (-${pen}): Weak/bot phrasing (${antiPatterns.slice(0, 3).join(', ')})`);
  }
  const repeatedTriageTurns = normalized.agentTurns.filter((t) =>
    /\b(storm|insurance damage).{0,45}(active leak|leak inside)\b|\bis this for storm or insurance\b/i.test(t)
  ).length;
  if (frustration.signals.some((s) => s.label === 'duplicate_agent_question_loop') || repeatedTriageTurns >= 2) {
    signalToNoise -= 12;
    deductions.push('Signal (-12): Agent repeated question(s) already answered');
  }
  const gotItNextMatches = (normalized.agentText.match(/\bgot it[!,.]?\s+next\b/gi) || []).length;
  const clinicalSoffitMatch = /\bperforated soffit vents\b/i.test(agentLower);
  if (gotItNextMatches >= 2 || clinicalSoffitMatch) {
    signalToNoise -= 6;
    deductions.push('Signal (-6): Repetitive checklist transition or clinical jargon detected');
  }
  const falseRecoveries = Number(telemetry.falseBargeInRecoveredCount || telemetry.false_barge_in_recovered_count || 0);
  if (falseRecoveries >= 2) {
    const pen = Math.min(12, falseRecoveries * 3);
    signalToNoise -= pen;
    deductions.push(`Signal (-${pen}): Interrupted signal flow (${falseRecoveries} false barge-in recoveries)`);
  }
  signalToNoise = Math.max(0, signalToNoise);

  // 2. QCI: Brand Resonance (30 pts)
  let brandResonance = 30;
  const saidRhive = /r-?hive|arr hive/i.test(normalized.agentText) || normalized.agentTurns.length === 0;
  if (!saidRhive && normalized.agentTurns.length > 0) {
    brandResonance -= 8;
    deductions.push('Brand (-8): Missing crisp R-hive brand identity in transcript');
  }
  const saidBadPronunciation = /\b(rhive construction|archive construction)\b/i.test(agentLower);
  if (saidBadPronunciation) {
    brandResonance -= 6;
    deductions.push('Brand (-6): Unhyphenated/slurred brand text detected');
  }
  const forbiddenVipLeak = /\b(vip protocol|fast-pass|direct transfer protocol)\b/i.test(agentLower);
  if (forbiddenVipLeak) {
    brandResonance -= 12;
    deductions.push('Brand (-12): Internal VIP/routing jargon leaked aloud');
  }
  const psychLeak = /\b(disc profile|tfl profile|tfl|omni-?bird|you(?:'re| are| sound like) (?:an? )?(?:eagle|parrot|dove|owl))\b/i.test(agentLower);
  if (psychLeak) {
    brandResonance -= 15;
    deductions.push('Brand (-15): Internal DISC/Omni-Bird terminology leaked aloud');
  }
  brandResonance = Math.max(0, brandResonance);

  // 3. QCI: Psychometric Safety (30 pts)
  let psychometricSafety = 30;
  if (frustration.frustrated) {
    const pen = Math.min(18, Math.round(frustration.score * 0.35));
    psychometricSafety -= pen;
    deductions.push(`Safety (-${pen}): Caller friction detected (${frustration.signals.map((s) => s.label).join(', ')})`);
  }
  const failedInvariants = Array.isArray(aquaAudit?.anomalies)
    ? aquaAudit.anomalies.length
    : (Array.isArray(aquaAudit?.violations)
      ? aquaAudit.violations.filter((v) => v.status === 'FAIL').length
      : (Array.isArray(aquaAudit?.invariants)
        ? aquaAudit.invariants.filter((r) => r.passed === false || r.status === 'FAIL').length
        : 0));
  if (failedInvariants > 0) {
    const pen = Math.min(18, failedInvariants * 6);
    psychometricSafety -= pen;
    deductions.push(`Safety (-${pen}): ${failedInvariants} AQuA invariant failure(s)`);
  }
  psychometricSafety = Math.max(0, psychometricSafety);

  const qciTotal = Math.max(0, Math.min(100, signalToNoise + brandResonance + psychometricSafety));
  const qci = {
    total: qciTotal,
    passed: qciTotal >= 80,
    grade: qciTotal >= 90 ? 'A' : (qciTotal >= 80 ? 'B' : (qciTotal >= 68 ? 'C' : 'F')),
    signalToNoise,
    brandResonance,
    psychometricSafety,
    deductions
  };

  // 4. Listening & Timing (0-100)
  const cutOffSignal = frustration.signals.find((s) => s.label === 'caller_cut_off_or_interrupted');
  let listeningScore = 100 - (falseRecoveries * 15) - (cutOffSignal ? 20 : 0);
  listeningScore = Math.max(10, Math.min(100, listeningScore));

  // 5. Consultative Walkthrough Score (0-100; skip aerial-walkthrough penalty on direct trade/office transfers)
  let walkthroughScore = 100;
  const isTransferCall = Boolean(telemetry.isTransfer || callSummary?.isTradeOrAdmin);
  const explainedAerial = /aerial|satellite|remote|without stepping|overhead|high-definition/i.test(normalized.agentText);
  const residentialIntake = !isTransferCall && /storm|leak|roof|quote|gutter|skylight|icicles|address/i.test(`${agentLower} ${callerLower}`);
  if (residentialIntake && normalized.agentTurns.length >= 4 && !explainedAerial) {
    walkthroughScore -= 15;
    deductions.push('Walkthrough (-15): Did not clearly explain the free remote aerial quote process upfront');
  }
  if (/didn'?t ask for a callback|don'?t want a phone call|never asked/i.test(callerLower)) {
    walkthroughScore -= 25;
    deductions.push('Walkthrough (-25): Unclear or surprise callback booking');
  }
  walkthroughScore = Math.max(15, Math.min(100, walkthroughScore));

  // 6. Real Sentiment (zero hardcoded 0.94 Verified!)
  let sentimentLabel = 'Neutral';
  let sentimentScore = 0.65;
  if (profile.insufficientSpeechData && !frustration.frustrated) {
    sentimentLabel = 'Neutral (Brief Call)';
    sentimentScore = 0.55;
  } else if (frustration.frustrated && frustration.score >= 50) {
    sentimentLabel = 'Frustrated';
    sentimentScore = 0.22;
  } else if (frustration.frustrated) {
    sentimentLabel = 'Mixed / Friction';
    sentimentScore = 0.42;
  } else if (/\b(thank you|awesome|great|appreciate|wonderful|helpful|sounds good|perfect)\b/i.test(callerLower)) {
    sentimentLabel = 'Positive';
    sentimentScore = 0.88;
  } else if (qciTotal >= 85 && listeningScore >= 85) {
    sentimentLabel = 'Positive';
    sentimentScore = 0.81;
  }

  const realSentiment = {
    label: sentimentLabel,
    display: `${sentimentLabel} (${sentimentScore.toFixed(2)} Measured)`,
    score: sentimentScore,
    source: 'transcript_and_telemetry',
    adjustedFromMock: true
  };

  const overallScore = Math.round((qciTotal * 0.45) + (listeningScore * 0.30) + (walkthroughScore * 0.25));
  const uxDriftFlagged = overallScore < 85 || qciTotal < 80 || falseRecoveries >= 2 || frustration.frustrated;

  return {
    overallScore,
    uxDriftFlagged,
    qci,
    listeningTiming: {
      score: listeningScore,
      falseBargeInRecoveries: falseRecoveries,
      cutOffDetected: Boolean(cutOffSignal),
      callerTurnCount: normalized.callerTurns.length,
      agentTurnCount: normalized.agentTurns.length
    },
    walkthrough: {
      score: walkthroughScore,
      explainedAerialProcess: explainedAerial
    },
    frustration,
    realSentiment
  };
}

/**
 * Format rich Omni-Bird + QCI section for Drive Markdown Call Dossier.
 */
function formatCallRatingForDossier({ birdProfile, callRating, callerName = '' } = {}) {
  if (!birdProfile || !callRating) return '';
  const ps = birdProfile.Profile_Summary || {};
  const va = birdProfile.Visual_Assets_Config || {};
  const pm = birdProfile.Psych_Metrics || {};
  const disc = pm.DISC_Breakdown || {};
  const rs = birdProfile.Rapport_Strategy || {};
  const qci = callRating.qci || {};
  const lt = callRating.listeningTiming || {};
  const ded = Array.isArray(qci.deductions) && qci.deductions.length > 0
    ? qci.deductions.map((d) => `  - ${d}`).join('\n')
    : '  - None (Clean execution)';

  return [
    `\n🦅 OMNI-BIRD PSYCHOMETRIC & QCI CALL RATING (${callerName || birdProfile.callerName || 'Caller'}):`,
    `- **Omni-Bird Archetype:** ${ps.Primary_Emoji || ''} ${ps.Primary_Bird}/${ps.Secondary_Bird} — *${ps.Archetype_Name}* (${ps.Confidence_Score}${birdProfile.insufficientSpeechData ? ' · Short Call Baseline' : ''})`,
    `- **Unique DISC Blend:** D ${disc.D}% | I ${disc.I}% | S ${disc.S}% | C ${disc.C}%`,
    `- **7-Point Hardware Rig:** Crown=${va.Headgear} | Eyes=${va.Eye_Wear} | Armor=${va.Torso_Armor} | Wings=${va.Wing_Tips} | Prop=${va.Back_Prop} | Perch=${va.Perch}`,
    `- **Best Friend Move:** ${rs.Best_Friend_Move}`,
    `- **Win Phrase:** "${rs.The_Win_Phrase}"`,
    `- **Avoid Phrase:** "${rs.The_Avoid_Phrase}"`,
    `- **Crisis De-escalation:** ${rs.Crisis_Deescalation}`,
    `- **QCI Score:** ${qci.total}/100 (Grade ${qci.grade} · Signal ${qci.signalToNoise}/40 | Brand ${qci.brandResonance}/30 | Safety ${qci.psychometricSafety}/30)`,
    `- **Listening & Timing:** ${lt.score}/100 (False Barge-In Recoveries: ${lt.falseBargeInRecoveries}, Cut-Off Detected: ${lt.cutOffDetected ? 'YES' : 'NO'})`,
    `- **Measured Sentiment:** ${callRating.realSentiment?.display || 'Neutral'} | Overall Call Score: ${callRating.overallScore}/100${callRating.uxDriftFlagged ? ' ⚠️ UX DRIFT FLAGGED' : ''}`,
    `- **QCI Deductions:**\n${ded}`
  ].join('\n');
}

/**
 * Format compact <= 320 char executive SMS / mobile briefing line.
 */
function formatCompactSmsRating({ birdProfile, callRating, callerName = '' } = {}) {
  if (!birdProfile || !callRating) return '';
  const ps = birdProfile.Profile_Summary || {};
  const va = birdProfile.Visual_Assets_Config || {};
  const d = birdProfile.Psych_Metrics?.DISC_Breakdown || {};
  const sent = callRating.realSentiment?.label || 'Neutral';
  const namePrefix = callerName ? `${callerName}: ` : '';
  const raw = `${namePrefix}${ps.Primary_Emoji || ''}${ps.Primary_Bird}/${ps.Secondary_Bird} (D${d.D}/I${d.I}/S${d.S}/C${d.C}) | ${va.Torso_Armor}+${va.Wing_Tips} | QCI ${callRating.qci?.total}/100 | Score ${callRating.overallScore} | ${sent}`;
  return raw.slice(0, 320);
}

module.exports = {
  BIRD_PROFILES,
  ARCHETYPE_NAMES,
  CRISIS_PIVOTS,
  normalizeUniqueDiscPercentages,
  detectCallerFrustration,
  analyzeOmniBirdCallProfile,
  rateCallPerformance,
  formatCallRatingForDossier,
  formatCompactSmsRating
};
