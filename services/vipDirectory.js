/**
 * ============================================================================
 * RHIVE TELEPHONY V6.5 - SILENT VIP COMMERCIAL ACCOUNT & CUSTOMER DIRECTORY
 * WITH PRIVACY SHIELD & ZERO-STONEWALL FAST-PASS ROUTING
 * ============================================================================
 * Continuously indexes (5-min TTL cache, 0ms hot-path matching):
 *   1. Google Drive Commercial Shared Drive (1Vq4gODo_veMJUoE6KzOSTX-gc9EVXAU8)
 *   2. Google Drive Residential Shared Drive (1vkfdY4OYdljEevai3oZTGxUGSqytekSi)
 *   3. Google Contacts (People API - up to 1,000 contacts)
 *   4. Firestore Contacts & Commercial Account Aliases / Phonetic Variants
 *
 * PRIVACY INVARIANT:
 *   When a caller matches a VIP Commercial Account or Known Customer, Honey
 *   MUST NOT disclose, verify, or read back private CRM/Drive account details
 *   aloud to the caller. Instead, Honey silently passes the caller straight
 *   through to Michael or Kara (putting the full VIP context ONLY in the
 *   private internal /screen-whisper briefing to Michael/Kara!).
 * ============================================================================
 */

const SHARED_DRIVE_COMMERCIAL_ID = process.env.SHARED_DRIVE_COMMERCIAL_ID || '1Vq4gODo_veMJUoE6KzOSTX-gc9EVXAU8';
const SHARED_DRIVE_RESIDENTIAL_ID = process.env.SHARED_DRIVE_RESIDENTIAL_ID || '1vkfdY4OYdljEevai3oZTGxUGSqytekSi';

const CACHE_TTL_MS = 5 * 60 * 1000;

const INTERNAL_TEST_PHONES = new Set(['8019284434', '7275376637', '8017833317']);

const SYNTHETIC_TEST_PROBE_ID_RX = /^(SIM_|TEST_|CA_TEST|CA_AQUA|CA_E2E|CA_PROD_CANARY|CA_PROD_FALLBACK|CP_TEST|MZ_TEST|MZ_AQUA|MZ_E2E|MZ_PROD_)/i;
const RESERVED_555_TEST_PHONE_RX = /^\+?1?\d{3}555\d{4}$/;
const REAL_CARRIER_CALLER_ID_WORDS_RX = /^(?:unknown|anonymous|restricted|blocked|private|unavailable|no\s*phone|n\/?a)$/i;
const EMBEDDED_SYNTHETIC_PROBE_TEXT_RX = /\b(?:SIM_[A-Za-z0-9_-]*|TEST_[A-Za-z0-9_-]+|CA_TEST[A-Za-z0-9_-]*|CA_AQUA[A-Za-z0-9_-]*|CA_E2E[A-Za-z0-9_-]*|CA_PROD_CANARY[A-Za-z0-9_-]*|CA_PROD_FALLBACK[A-Za-z0-9_-]*|CP_TEST[A-Za-z0-9_-]*|MZ_TEST[A-Za-z0-9_-]*|MZ_AQUA[A-Za-z0-9_-]*|MZ_E2E[A-Za-z0-9_-]*|MZ_PROD_[A-Za-z0-9_-]*)\b|(?:^|[^\d])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?555[\s.-]?\d{4}(?!\d)/;

function isSyntheticPhoneToken(rawPhone = '') {
  const raw = String(rawPhone || '').trim();
  if (!raw) return false;
  if (REAL_CARRIER_CALLER_ID_WORDS_RX.test(raw)) return false;
  if (SYNTHETIC_TEST_PROBE_ID_RX.test(raw)) return true;
  if (/[A-Za-z_]/.test(raw) && !/^client:/i.test(raw)) return true;
  const stripped = raw.replace(/[\s().-]/g, '');
  return RESERVED_555_TEST_PHONE_RX.test(stripped);
}

function isSyntheticTestProbe({ callSid = '', callerPhone = '', streamSid = '', text = '' } = {}) {
  const sid = String(callSid || '').trim();
  const mSid = String(streamSid || '').trim();
  const phone = String(callerPhone || '').trim();
  const payloadText = String(text || '');
  if (sid && SYNTHETIC_TEST_PROBE_ID_RX.test(sid)) return true;
  if (mSid && SYNTHETIC_TEST_PROBE_ID_RX.test(mSid)) return true;
  if (phone && isSyntheticPhoneToken(phone)) return true;
  if (payloadText && EMBEDDED_SYNTHETIC_PROBE_TEXT_RX.test(payloadText)) return true;
  return false;
}

const SOLICITOR_KEYWORD_REGEX = /\b(google business profile|google listing|business listing specialists?|google search(?:es)?|listing (?:is |has been )?(?:flagged|suspended|not verified|incomplete)|not showing up on google|press (?:1|one|2|two) to (?:update|verify|speak|be removed|opt out)|verify your google|seo(?: services)?|search engine optimization|software sales|marketing agency|lead gen(?:eration)?|buy leads|exclusive leads|roofing leads|homeowner leads|storm leads|appointment setting|pay per appointment|digital marketing|google ads|facebook ads|website redesign|ranking on google|google maps|unclaimed listing|business funding|merchant cash advance|payroll services|workers comp(?:ensation)? quote|fleet tracking|solar partnership|voice broadcast|press (?:1|one) to speak|recruiting|staffing(?: agency| recruiter)?|merchant services|credit card processing|experian business credit|(?:business )?line of credit|pre-qualified for|working capital loan|zoho|hook point|promotional offer|telemarket(?:ing|er)?|cold call|(?:sales|vendor|marketing|cold)\s+pitch)\b/i;

const QUOTE_OR_ESTIMATE_INQUIRY_REGEX = /\b(quote|quotes|quoting|estimate|estimates|rain\s+gutters?|new\s+gutters?|gutter\s+(?:replacement|quote|estimate)|gutters?\s+only|roof\s+(?:replacement|quote|estimate)|replace\s+(?:my|our|the)\s+(?:roof|gutters?)|new\s+roof|heat\s*cable|heat\s*tape|heat\s*trace)\b/i;

const EXPLICIT_PERSON_OR_TRANSFER_REQUEST_REGEX = /\b(speak\s+(?:to|with)|talk\s+(?:to|with)|transfer(?:\s+me)?|connect\s+(?:me(?:\s+(?:to|with))?|(?:to|with))|put\s+me\s+through|live\s+person|real\s+person|representative|human|(?:is|are)\s+(?:michael|mike|kara|cara|carrie)\s+(?:there|in|available|around)|(?:ask(?:ing)?|call(?:ing)?|looking)\s+for\s+(?:michael|mike|kara|cara|carrie)|(?:get|reach)\s+(?:michael|mike|kara|cara|carrie)|(?:michael|mike|kara|cara|carrie)\s+(?:in\s+the\s+office|please))\b/i;

function isPureQuoteInquiryWithoutTransferRequest({
  reason = '',
  callerSpokenText = '',
  serviceScope = ''
} = {}) {
  const combined = `${reason || ''} ${callerSpokenText || ''}`.trim();
  const scope = String(serviceScope || '').trim().toLowerCase();
  const hasQuoteIntent =
    QUOTE_OR_ESTIMATE_INQUIRY_REGEX.test(combined) ||
    scope === 'gutters_only' ||
    scope === 'gutters_and_heat_cable' ||
    scope === 'roofing_quote';
  if (!hasQuoteIntent) return false;
  return !EXPLICIT_PERSON_OR_TRANSFER_REQUEST_REGEX.test(combined);
}

const IGNORE_FUZZY_WORDS = new Set([
  'construction', 'roofing', 'specialists', 'company', 'service', 'services',
  'group', 'corp', 'corporation', 'inc', 'llc', 'calling', 'called', 'call',
  'michael', 'kara', 'carrie', 'cara', 'honey', 'rhive', 'r-hive', 'office',
  'property', 'properties', 'invoice', 'billing', 'order', 'account', 'customer',
  'client', 'manager', 'transfer', 'transferring', 'connect', 'connecting',
  'speak', 'speaking', 'talk', 'talking', 'please', 'someone', 'person',
  'representative', 'human', 'operator', 'looking', 'asking', 'wanted', 'needed',
  'regarding', 'about', 'there', 'their', 'these', 'those', 'where', 'which',
  'morning', 'afternoon', 'evening', 'today', 'tomorrow', 'yesterday',
  'estimate', 'quote', 'inspection', 'repair', 'emergency', 'leak', 'water',
  'status', 'check', 'checking', 'follow', 'following', 'question', 'number',
  'phone', 'callback', 'message', 'leave', 'hold', 'holding'
]);

/**
 * Built-in phonetic & alias registry for RHIVE's core commercial accounts,
 * their spoken acronyms ("U-N-P-H-C"), properties ("Dominguez Park", "Preston Place"),
 * and known key contacts — always active at 0ms even during container cold start.
 */
const COMMERCIAL_VIP_SEEDS = [
  {
    accountName: 'UNPHC (Utah Nonprofit Housing Corporation)',
    canonicalCode: 'UNPHC',
    aliases: [
      'unphc', 'u n p h c', 'u-n-p-h-c', 'u.n.p.h.c', 'u and p h c', 'un phc',
      'uphc', 'u p h c', 'u m p h c', 'nonprofit housing',
      'utah nonprofit housing', 'utah non-profit housing', 'utah non profit housing',
      'utah nonprofit housing corporation', 'utah nonprofit housing corp',
      'dominguez park', 'dominguez lp', 'preston place', 'unphc.org'
    ],
    knownPhones: ['3852598179', '8013009923'],
    knownContacts: ['greg wright', 'esperanza vicente'],
    defaultSpecialist: 'kara'
  },
  {
    accountName: 'PPC-Utah',
    canonicalCode: 'PPC',
    aliases: ['ppc', 'p p c', 'p-p-c', 'ppc utah', 'p p c utah', 'ppc-utah', 'ppc_utah'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'ACS Advanced Community Services',
    canonicalCode: 'ACS',
    aliases: ['acs', 'a c s', 'a-c-s', 'advanced community services', 'acs advanced community services'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'ICON National',
    canonicalCode: 'ICON National',
    aliases: ['icon national'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Wadman Corp',
    canonicalCode: 'Wadman Corp',
    aliases: ['wadman', 'wadman corp', 'wadman corporation'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Mint Construction',
    canonicalCode: 'Mint Construction',
    aliases: ['mint construction'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Heritage Investment Group',
    canonicalCode: 'Heritage Investment Group',
    aliases: ['heritage investment', 'heritage investment group'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Larry H Miller',
    canonicalCode: 'Larry H Miller',
    aliases: ['larry h miller', 'larry h. miller', 'larry miller', 'lhm', 'l h m'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Ken Garff West Valley',
    canonicalCode: 'Ken Garff West Valley',
    aliases: ['ken garff', 'ken garff west valley', 'garff'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Wellness Farms',
    canonicalCode: 'Wellness Farms',
    aliases: ['wellness farms'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Transtar',
    canonicalCode: 'Transtar',
    aliases: ['transtar'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Dojo',
    canonicalCode: 'Dojo',
    aliases: ['dojo'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'michael'
  },
  {
    accountName: 'Trade Supply Partners (SRS / ABC / Beacon)',
    canonicalCode: 'Trade Supply',
    aliases: ['srs distribution', 'srs building', 'srs', 's r s', 'abc supply', 'a b c', 'a b c supply', 'beacon building', 'beacon supply'],
    knownPhones: [],
    knownContacts: [],
    defaultSpecialist: 'kara'
  }
];

const IGNORE_FOLDER_NAMES = new Set([
  'video_analysis_test', 'test1', 'test', 'past clients', 'archive', 'templates', 'misc'
]);

const directoryCache = {
  lastSyncedAt: 0,
  syncInFlight: null,
  commercialFolders: [],
  residentialFolders: [],
  googleContacts: [],
  firestoreContacts: []
};

function cleanPhone10(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function normalizeMatchText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[._-]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generates spoken-acronym & spaced-letter variants for any multi-word company folder
 * e.g. "Utah Nonprofit Housing Corporation" -> ["utah nonprofit housing corporation", "unhc", "u n h c"]
 */
function buildFolderVariants(folderName) {
  const clean = normalizeMatchText(folderName);
  if (!clean || IGNORE_FOLDER_NAMES.has(clean)) return [];
  const variants = new Set([clean]);
  const words = clean.split(' ').filter(w => w.length > 0 && w !== 'and' && w !== '&');
  if (words.length >= 2 && words.length <= 6) {
    const acronym = words.map(w => w[0]).join('');
    if (acronym.length >= 3) {
      variants.add(acronym);
      variants.add(acronym.split('').join(' '));
    }
  }
  // If folder name is already an acronym (e.g. "UNPHC", "ACS", "PPC"), add spaced letters "u n p h c"
  if (words.length === 1 && words[0].length >= 3 && words[0].length <= 6) {
    variants.add(words[0].split('').join(' '));
  }
  return Array.from(variants);
}

/**
 * Refreshes live Commercial Drive, Residential Drive, Google Contacts & Firestore Contacts.
 * Non-blocking when cached; enforces a tight timeout so calls never stall.
 */
async function syncVipDirectory({ driveClient = null, fetchGoogleContacts = null, initFirestore = null, force = false } = {}) {
  const now = Date.now();
  if (!force && directoryCache.lastSyncedAt > 0 && (now - directoryCache.lastSyncedAt < CACHE_TTL_MS)) {
    return directoryCache;
  }
  if (directoryCache.syncInFlight) {
    return directoryCache.syncInFlight;
  }

  directoryCache.syncInFlight = (async () => {
    const tasks = [];

    // 1. Live Google Drive Commercial & Residential Folders
    if (driveClient) {
      tasks.push(
        driveClient.files.list({
          q: `'${SHARED_DRIVE_COMMERCIAL_ID}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
          fields: 'files(id, name)',
          pageSize: 150,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true
        }).then(res => {
          directoryCache.commercialFolders = (res.data.files || [])
            .map(f => ({ id: f.id, name: String(f.name || '').trim(), variants: buildFolderVariants(f.name) }))
            .filter(f => f.name && !IGNORE_FOLDER_NAMES.has(f.name.toLowerCase()));
        }).catch(err => console.warn('[VIP Directory] Commercial Drive sync note:', err.message))
      );

      tasks.push(
        driveClient.files.list({
          q: `'${SHARED_DRIVE_RESIDENTIAL_ID}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
          fields: 'files(id, name)',
          pageSize: 150,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true
        }).then(res => {
          directoryCache.residentialFolders = (res.data.files || [])
            .map(f => ({ id: f.id, name: String(f.name || '').trim(), clean: normalizeMatchText(f.name) }))
            .filter(f => f.name && !IGNORE_FOLDER_NAMES.has(f.name.toLowerCase()));
        }).catch(err => console.warn('[VIP Directory] Residential Drive sync note:', err.message))
      );
    }

    // 2. Live Google Contacts (all contacts up to 1,000)
    if (typeof fetchGoogleContacts === 'function') {
      tasks.push(
        fetchGoogleContacts(force).then(list => {
          if (Array.isArray(list)) {
            directoryCache.googleContacts = list;
          }
        }).catch(err => console.warn('[VIP Directory] Google Contacts sync note:', err.message))
      );
    }

    // 3. Firestore Contacts
    if (typeof initFirestore === 'function') {
      tasks.push((async () => {
        try {
          const db = initFirestore();
          if (!db) return;
          const snap = await db.collection('contacts').where('isDeleted', '==', false).limit(300).get();
          const list = [];
          snap.forEach(doc => {
            const d = doc.data() || {};
            list.push({
              id: doc.id,
              name: d.full_name || d.name || '',
              company: d.company || d.companyName || '',
              vipVerified: Boolean(d.vipVerified),
              phone10: cleanPhone10(d.phone || doc.id)
            });
          });
          directoryCache.firestoreContacts = list;
        } catch (err) {
          console.warn('[VIP Directory] Firestore contacts sync note:', err.message);
        }
      })());
    }

    await Promise.allSettled(tasks);
    directoryCache.lastSyncedAt = Date.now();
    directoryCache.syncInFlight = null;
    console.log(
      `[VIP Directory] Synced ${directoryCache.commercialFolders.length} Commercial Drive accounts, ` +
      `${directoryCache.residentialFolders.length} Residential Drive customers, ` +
      `${directoryCache.googleContacts.length} Google Contacts, ${directoryCache.firestoreContacts.length} Firestore contacts.`
    );
    return directoryCache;
  })();

  return directoryCache.syncInFlight;
}

/**
 * Checks whether a spoken phrase contains a whole-word / whole-phrase token match
 * (prevents false matches like "icon" matching "silicone" or "acs" matching "facts").
 */
function hasTokenMatch(haystack, needle) {
  const h = normalizeMatchText(haystack);
  const n = normalizeMatchText(needle);
  if (!h || !n || n.length < 3) return false;
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`, 'i').test(h);
}

function levenshteinDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const dp = Array.from({ length: s.length + 1 }, () => new Array(t.length + 1).fill(0));
  for (let i = 0; i <= s.length; i++) dp[i][0] = i;
  for (let j = 0; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[s.length][t.length];
}

const SHORT_ORG_STOP_WORDS = new Set(['of', 'at', 'in', 'to', 'on', 'by', 'an', 'as', 'is', 'it', 'or', 'we', 'my']);

function stripCallerPersonalNameFromOrgTranscript(transcript = '', callerName = '') {
  const rawTranscript = String(transcript || '');
  if (!rawTranscript) return '';
  const normCaller = normalizeMatchText(callerName);
  if (!normCaller) return rawTranscript;
  const escapedFull = normCaller.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  let cleaned = rawTranscript.replace(
    new RegExp(`\\b(?:this\\s+is|my\\s+name\\s+is|name'?s|i\\s+am|i'?m|it'?s)\\s+${escapedFull}\\b`, 'gi'),
    ' '
  );
  cleaned = cleaned.replace(
    new RegExp(`(?<!\\b(?:from|with|at|for|representing)\\s)${escapedFull}\\b`, 'gi'),
    ' '
  );
  return cleaned;
}

function fuzzyTokenMatch(haystack, needle) {
  const h = normalizeMatchText(haystack);
  const n = normalizeMatchText(needle);
  if (!h || !n || n.length < 4) return false;
  if (hasTokenMatch(h, n)) return true;

  const rawNeedleTokens = n.includes(' ')
    ? n.split(' ').filter(w => w.length >= 2 && !SHORT_ORG_STOP_WORDS.has(w) && !IGNORE_FUZZY_WORDS.has(w))
    : [];
  if (rawNeedleTokens.length >= 2 && rawNeedleTokens.some(w => w.length === 2)) {
    const rawHayTokens = h.split(' ').filter(w => w.length >= 2 && !SHORT_ORG_STOP_WORDS.has(w) && !IGNORE_FUZZY_WORDS.has(w));
    if (rawHayTokens.length === 0) return false;
    return rawNeedleTokens.every(nt => {
      const maxDist = nt.length <= 3 ? 0 : (nt.length <= 5 ? 1 : 2);
      return rawHayTokens.some(ht => Math.abs(ht.length - nt.length) <= maxDist && levenshteinDistance(ht, nt) <= maxDist);
    });
  }

  const hayTokens = h.split(' ').filter(w => w.length >= 3 && !IGNORE_FUZZY_WORDS.has(w));
  const needleTokens = n.split(' ').filter(w => w.length >= 3 && !IGNORE_FUZZY_WORDS.has(w));
  if (hayTokens.length === 0 || needleTokens.length === 0) return false;

  // Single significant token fuzzy match (requires >= 5 chars so 4-letter English words like "mind"/"door" never false-match "Mint"/"Dojo")
  if (needleTokens.length === 1) {
    const nt = needleTokens[0];
    if (nt.length < 5) return false;
    const maxDist = nt.length <= 5 ? 1 : 2;
    return hayTokens.some(ht => {
      if (ht.length < 5) return false;
      if (Math.abs(ht.length - nt.length) > maxDist) return false;
      return levenshteinDistance(ht, nt) <= maxDist;
    });
  }

  // Multi-word fuzzy match: all significant needle tokens (<=3) must fuzzy-match distinct hay tokens in order/set
  if (needleTokens.some(nt => nt.length < 3)) return false;
  return needleTokens.every(nt => {
    const maxDist = nt.length <= 3 ? 0 : (nt.length <= 5 ? 1 : 2);
    return hayTokens.some(ht => Math.abs(ht.length - nt.length) <= maxDist && levenshteinDistance(ht, nt) <= maxDist);
  });
}

function isKnownCommercialCompany(companyText) {
  const txt = normalizeMatchText(companyText);
  if (!txt) return false;
  if (COMMERCIAL_VIP_SEEDS.some(s => s.aliases.some(a => hasTokenMatch(txt, a)) || hasTokenMatch(txt, s.canonicalCode))) {
    return true;
  }
  return directoryCache.commercialFolders.some(f => f.variants.some(v => hasTokenMatch(txt, v)));
}

/**
 * Resolves preferred routing specialist (Michael vs Kara) for a matched VIP / Customer.
 */
function resolveVipTarget(defaultSpecialist, combinedText) {
  const txt = String(combinedText || '').toLowerCase();
  if (/\b(kara|carrie|cara)\b/i.test(txt)) {
    return 'kara';
  }
  if (/\b(michael|mike)\b/i.test(txt)) {
    return 'michael';
  }
  if (/\b(billing|invoice|payable|receivable|accounting|payment|order|supplier|delivery|customer service)\b/i.test(txt)) {
    return 'kara';
  }
  if (/\b(leak|water|estimate|quote|inspection|roof|tarp|repair|commercial roof)\b/i.test(txt)) {
    return 'michael';
  }
  return defaultSpecialist || 'michael';
}

function matchGoogleContact({ phone10, combinedNorm, orgContextNorm, combinedText, phoneOnly = false }) {
  const orgSearchNorm = orgContextNorm !== undefined ? orgContextNorm : combinedNorm;
  for (const c of directoryCache.googleContacts) {
    const phoneHit = phone10 && !INTERNAL_TEST_PHONES.has(phone10) && Array.isArray(c.phones) && c.phones.some(p => p.clean === phone10);
    const orgHit = !phoneOnly && orgSearchNorm && c.organization && c.organization.length >= 4 && hasTokenMatch(orgSearchNorm, c.organization);
    const fullNameHit = !phoneOnly && combinedNorm && c.givenName && c.familyName && c.familyName.length >= 3 &&
      hasTokenMatch(combinedNorm, `${c.givenName} ${c.familyName}`);

    if (phoneHit || orgHit || fullNameHit) {
      const target = resolveVipTarget('michael', combinedText);
      const acctLabel = c.organization ? `${c.name} (${c.organization})` : c.name;
      return {
        matched: true,
        matchConfidence: 'exact',
        tier: c.organization ? 'KNOWN_COMMERCIAL_CONTACT' : 'KNOWN_CONTACT',
        accountName: c.organization || c.name,
        canonicalCode: c.organization || c.name,
        matchedContactName: c.name,
        matchedBy: phoneHit ? 'google_contacts_phone' : (orgHit ? 'google_contacts_org' : 'google_contacts_name'),
        preferredTarget: target,
        privacyShield: true,
        whisperSummary: `Known Contact ${acctLabel}`
      };
    }
  }
  return null;
}

function matchFirestoreContact({ phone10, combinedText }) {
  if (!phone10 || INTERNAL_TEST_PHONES.has(phone10)) return null;
  for (const fc of directoryCache.firestoreContacts) {
    const isTrustedFirestoreVip = Boolean(fc.vipVerified) || isKnownCommercialCompany(fc.company);
    if (fc.phone10 === phone10 && isTrustedFirestoreVip && (fc.company || (fc.name && fc.name.includes(' ')))) {
      const target = resolveVipTarget('kara', combinedText);
      const acctLabel = fc.company ? `${fc.name || 'Caller'} (${fc.company})` : fc.name;
      return {
        matched: true,
        matchConfidence: 'exact',
        tier: fc.company ? 'KNOWN_COMMERCIAL_CONTACT' : 'KNOWN_CONTACT',
        accountName: fc.company || fc.name,
        canonicalCode: fc.company || fc.name,
        matchedContactName: fc.name || '',
        matchedBy: 'firestore_contact_phone',
        preferredTarget: target,
        privacyShield: true,
        whisperSummary: `Returning Account ${acctLabel}`
      };
    }
  }
  return null;
}

/**
 * Silent VIP Commercial Account & Known Customer Matcher.
 * Evaluates Caller ID + spoken name/company/property/transcript against:
 *   1. Built-in Commercial VIP Seeds (UNPHC, PPC, ACS, Wadman, Larry H Miller, Ken Garff, etc.)
 *   2. Live Google Drive Commercial Shared Drive folders
 *   3. Live Google Drive Residential Shared Drive customer folders
 *   4. Live Google Contacts (phone, name, organization)
 *   5. Live Firestore Contacts (excluding generic/solicitor records)
 *
 * Returns { matched, tier, accountName, matchedContactName, matchedBy, preferredTarget, privacyShield, whisperSummary }
 */
function matchVipOrCustomer({
  phone = '',
  callerName = '',
  companyName = '',
  propertyAddress = '',
  reason = '',
  transcript = ''
} = {}) {
  const phone10 = cleanPhone10(phone);
  const combinedText = [callerName, companyName, propertyAddress, reason, transcript].filter(Boolean).join(' ');
  const combinedNorm = normalizeMatchText(combinedText);
  const orgTranscript = stripCallerPersonalNameFromOrgTranscript(transcript, callerName);
  const orgContextText = [companyName, propertyAddress, reason, orgTranscript].filter(Boolean).join(' ');
  const orgContextNorm = normalizeMatchText(orgContextText);
  const isSolicitorText = SOLICITOR_KEYWORD_REGEX.test(combinedText);
  const companyLooksSolicitor = Boolean(companyName && SOLICITOR_KEYWORD_REGEX.test(companyName));

  // 1. Check Commercial VIP Seeds (Phone -> Org Alias/Acronym -> Known Full-Name Contact; verified VIPs exempt from keyword block)
  for (const seed of COMMERCIAL_VIP_SEEDS) {
    if (phone10 && seed.knownPhones.includes(phone10)) {
      const target = resolveVipTarget(seed.defaultSpecialist, combinedText);
      return {
        matched: true,
        matchConfidence: 'exact',
        tier: 'VIP_COMMERCIAL',
        accountName: seed.accountName,
        canonicalCode: seed.canonicalCode,
        matchedContactName: callerName || seed.knownContacts[0] || '',
        matchedBy: 'vip_commercial_phone',
        preferredTarget: target,
        privacyShield: true,
        whisperSummary: `VIP Commercial Account ${seed.accountName}${callerName ? ' — ' + callerName : ''}`
      };
    }
    if (orgContextNorm && !companyLooksSolicitor) {
      const matchedAlias = seed.aliases.find(a => hasTokenMatch(orgContextNorm, a));
      if (matchedAlias) {
        const target = resolveVipTarget(seed.defaultSpecialist, combinedText);
        return {
          matched: true,
          matchConfidence: 'exact',
          tier: 'VIP_COMMERCIAL',
          accountName: seed.accountName,
          canonicalCode: seed.canonicalCode,
          matchedContactName: callerName || '',
          matchedBy: `vip_commercial_alias:${matchedAlias}`,
          preferredTarget: target,
          privacyShield: true,
          whisperSummary: `VIP Commercial Account ${seed.accountName}${callerName ? ' — ' + callerName : ''}`
        };
      }
    }
    if (combinedNorm && !companyLooksSolicitor) {
      const matchedContact = seed.knownContacts.find(c => hasTokenMatch(combinedNorm, c));
      if (matchedContact) {
        const target = resolveVipTarget(seed.defaultSpecialist, combinedText);
        return {
          matched: true,
          matchConfidence: 'exact',
          tier: 'VIP_COMMERCIAL',
          accountName: seed.accountName,
          canonicalCode: seed.canonicalCode,
          matchedContactName: callerName || matchedContact,
          matchedBy: `vip_commercial_contact:${matchedContact}`,
          preferredTarget: target,
          privacyShield: true,
          whisperSummary: `VIP Commercial Account ${seed.accountName} — ${callerName || matchedContact}`
        };
      }
    }
  }

  // Never VIP-fast-pass obvious spam/cold-sales solicitors unless verified by trusted VIP phone
  if (isSolicitorText) {
    const phoneMatch = matchGoogleContact({ phone10, combinedNorm, orgContextNorm, combinedText, phoneOnly: true }) ||
      matchFirestoreContact({ phone10, combinedText });
    return phoneMatch || { matched: false, isSolicitor: true };
  }

  // 2. Check Live Google Drive Commercial Shared Drive Folders (strictly against orgContextNorm, NEVER personal callerName!)
  for (const folder of directoryCache.commercialFolders) {
    if (orgContextNorm && folder.variants.some(v => hasTokenMatch(orgContextNorm, v))) {
      const target = resolveVipTarget('michael', combinedText);
      return {
        matched: true,
        matchConfidence: 'exact',
        tier: 'VIP_COMMERCIAL',
        accountName: folder.name,
        canonicalCode: folder.name,
        matchedContactName: callerName || '',
        matchedBy: 'drive_commercial_folder',
        preferredTarget: target,
        privacyShield: true,
        whisperSummary: `VIP Commercial Drive Account ${folder.name}${callerName ? ' — ' + callerName : ''}`
      };
    }
  }

  // 3. Check Live Google Drive Residential Customer Folders (strictly requires full First + Last name, NEVER bare surname!)
  if (combinedNorm) {
    for (const folder of directoryCache.residentialFolders) {
      const cleanName = folder.clean;
      if (!cleanName || cleanName.length < 5 || !cleanName.includes(' ')) continue;
      const parts = cleanName.split(' ').filter(w => w.length >= 3 && w !== 'and');
      if (parts.length < 2) continue;
      const fullHit = hasTokenMatch(combinedNorm, cleanName);
      const lastName = parts[parts.length - 1];
      const firstAndLastHit = parts.length >= 2 && lastName.length >= 4 &&
        hasTokenMatch(combinedNorm, lastName) &&
        parts.slice(0, -1).some(fn => fn.length >= 3 && hasTokenMatch(combinedNorm, fn));

      if (fullHit || firstAndLastHit) {
        const target = resolveVipTarget('michael', combinedText);
        return {
          matched: true,
          matchConfidence: 'exact',
          tier: 'EXISTING_RESIDENTIAL',
          accountName: folder.name,
          canonicalCode: folder.name,
          matchedContactName: callerName || folder.name,
          matchedBy: 'drive_residential_customer',
          preferredTarget: target,
          privacyShield: true,
          whisperSummary: `Existing Residential Customer ${folder.name}`
        };
      }
    }
  }

  // 4. Check Live Google Contacts (by phone, full First+Last name, or orgContextNorm organization)
  const googleContactMatch = matchGoogleContact({ phone10, combinedNorm, orgContextNorm, combinedText });
  if (googleContactMatch) return googleContactMatch;

  // 5. Check Firestore Contacts ONLY if not an internal test phone AND explicitly verified VIP or matched to a known commercial account
  const firestoreContactMatch = matchFirestoreContact({ phone10, combinedText });
  if (firestoreContactMatch) return firestoreContactMatch;

  // 6. Fuzzy / Phonetic Account Pass for slightly unclear audio (e.g. "UMPHC", "Woodman", "Ken Garf") — strictly orgContextNorm for commercial!
  if (orgContextNorm) {
    for (const seed of COMMERCIAL_VIP_SEEDS) {
      const fuzzyAlias = seed.aliases.find(a => fuzzyTokenMatch(orgContextNorm, a)) ||
        (fuzzyTokenMatch(orgContextNorm, seed.canonicalCode) ? seed.canonicalCode : null);
      if (fuzzyAlias) {
        const target = resolveVipTarget(seed.defaultSpecialist, combinedText);
        return {
          matched: true,
          matchConfidence: 'fuzzy',
          tier: 'VIP_COMMERCIAL',
          accountName: seed.accountName,
          canonicalCode: seed.canonicalCode,
          matchedContactName: callerName || '',
          matchedBy: `fuzzy_commercial_alias:${fuzzyAlias}`,
          preferredTarget: target,
          privacyShield: true,
          whisperSummary: `Possible account match (unclear audio): ${seed.accountName}`
        };
      }
    }
    for (const folder of directoryCache.commercialFolders) {
      if (folder.variants.some(v => fuzzyTokenMatch(orgContextNorm, v))) {
        const target = resolveVipTarget('michael', combinedText);
        return {
          matched: true,
          matchConfidence: 'fuzzy',
          tier: 'VIP_COMMERCIAL',
          accountName: folder.name,
          canonicalCode: folder.name,
          matchedContactName: callerName || '',
          matchedBy: 'fuzzy_drive_folder',
          preferredTarget: target,
          privacyShield: true,
          whisperSummary: `Possible account match (unclear audio): ${folder.name}`
        };
      }
    }
  }
  if (combinedNorm) {
    for (const folder of directoryCache.residentialFolders) {
      const cleanName = folder.clean;
      if (!cleanName || cleanName.length < 5 || !cleanName.includes(' ')) continue;
      if (cleanName.split(' ').filter(w => w.length >= 3 && w !== 'and').length < 2) continue;
      if (fuzzyTokenMatch(combinedNorm, cleanName)) {
        const target = resolveVipTarget('michael', combinedText);
        return {
          matched: true,
          matchConfidence: 'fuzzy',
          tier: 'EXISTING_RESIDENTIAL',
          accountName: folder.name,
          canonicalCode: folder.name,
          matchedContactName: callerName || folder.name,
          matchedBy: 'fuzzy_residential_customer',
          preferredTarget: target,
          privacyShield: true,
          whisperSummary: `Possible account match (unclear audio): ${folder.name}`
        };
      }
    }
  }

  return { matched: false };
}

function getVipDirectorySummary() {
  return {
    lastSyncedAt: directoryCache.lastSyncedAt ? new Date(directoryCache.lastSyncedAt).toISOString() : null,
    commercialSeedsCount: COMMERCIAL_VIP_SEEDS.length,
    commercialDriveFoldersCount: directoryCache.commercialFolders.length,
    commercialDriveFolders: directoryCache.commercialFolders.map(f => f.name),
    residentialDriveFoldersCount: directoryCache.residentialFolders.length,
    residentialDriveFolders: directoryCache.residentialFolders.map(f => f.name),
    googleContactsCount: directoryCache.googleContacts.length,
    firestoreContactsCount: directoryCache.firestoreContacts.length,
    privacyShieldMode: 'SILENT_PASS_THROUGH_ZERO_DISCLOSURE'
  };
}

function evaluateTransferAttempt({
  callerPhone = '',
  stirVerstat = 'unknown',
  screeningAttempts = 0,
  args = {},
  callerSpokenText = '',
  sessionData = {},
  existingVipMatch = null,
  selection = ''
} = {}) {
  const rawCallerName = (args?.callerName || sessionData.callerName || sessionData.customerName || '').trim();
  let companyName = (args?.companyName || args?.vendorName || sessionData.companyName || '').trim();
  let propertyAddress = (args?.propertyAddress || sessionData.verifiedAddress || '').trim();
  const rawReason = (args?.reason || sessionData.transferReason || '').trim();
  if (!propertyAddress || /^(none|property on file|n\/?a)$/i.test(propertyAddress)) {
    const propMatch = `${rawReason} ${callerSpokenText}`.match(/\b([A-Z0-9][A-Za-z0-9'.-]*(?:\s+[A-Z0-9][A-Za-z0-9'.-]*){0,3}\s+(?:property|project|building|site|plaza|apartments))\b/i);
    if (propMatch && propMatch[1]) {
      const candidateProp = propMatch[1].replace(/^(?:the|my|a|our|this|that)\s+/i, '').trim();
      if (candidateProp && !/^(?:new|roof|roofing|commercial|residential|active|current|specific)\s+(?:property|project|building|site)$/i.test(candidateProp)) {
        propertyAddress = candidateProp;
      }
    }
  }
  const auditString = `${rawCallerName} ${companyName} ${rawReason} ${propertyAddress} ${callerSpokenText}`.toLowerCase();

  const vipMatch = existingVipMatch?.matched
    ? existingVipMatch
    : matchVipOrCustomer({
        phone: callerPhone,
        callerName: rawCallerName,
        companyName,
        propertyAddress,
        reason: rawReason,
        transcript: callerSpokenText
      });

  const isStirFailed = /failed|c$/i.test(String(stirVerstat || ''));
  const isVerifiedVip = Boolean(vipMatch.matched && !isStirFailed);
  const solicitorMatch = !isVerifiedVip ? auditString.match(SOLICITOR_KEYWORD_REGEX) : null;
  const isSolicitor = Boolean((!isVerifiedVip && vipMatch.isSolicitor) || solicitorMatch);
  const solicitorSignal = solicitorMatch ? solicitorMatch[0] : (!isVerifiedVip && vipMatch.isSolicitor ? 'vip_directory_solicitor' : null);
  const nextAttempts = (screeningAttempts || 0) + 1;
  const isGenericName = !rawCallerName ||
    /^(caller|customer|unknown|anonymous|user|homeowner|n\/?a|none|someone|person|guest|client|direct caller)$/i.test(rawCallerName);
  const isGenericReason = !rawReason ||
    /^(your call|their call|transfer|general|call|speak to (?:michael|kara)|talk to (?:michael|kara)|connect(?: me)?)$/i.test(rawReason);
  const hasCallerName = !isGenericName;
  const hasPropertyAddress = Boolean(propertyAddress && !/^(none|property on file|n\/?a)$/i.test(propertyAddress));
  const hasCompanyOrProperty = Boolean(companyName || hasPropertyAddress);
  const hasSpecificReason = !isGenericReason;

  const missingFields = [];
  if (!hasCallerName) missingFields.push('callerName');
  if (!hasCompanyOrProperty) missingFields.push('companyOrProperty');
  if (!hasSpecificReason && !hasCompanyOrProperty) missingFields.push('reason');

  let screeningQuestion = 'Of course! Who may I say is calling?';
  if (!hasCallerName && hasCompanyOrProperty) {
    const contextPhrase = hasPropertyAddress
      ? (/^the\s+/i.test(propertyAddress)
          ? `about ${propertyAddress}`
          : (/property|project|building|site/i.test(propertyAddress)
              ? `about the ${propertyAddress}`
              : `about ${propertyAddress}`))
      : `with ${companyName}`;
    screeningQuestion = `Of course! Who may I say is calling ${contextPhrase}?`;
  } else if (!hasCallerName && !hasCompanyOrProperty && hasSpecificReason) {
    screeningQuestion = 'Of course! Who may I say is calling?';
  } else if (hasCallerName && !hasCompanyOrProperty && !hasSpecificReason) {
    screeningQuestion = `Of course, ${rawCallerName}! What company or project is this regarding?`;
  }

  const shouldEnforceAttempt1Screening = !isVerifiedVip && nextAttempts === 1 && (!hasCallerName || (!hasCompanyOrProperty && !hasSpecificReason));

  const explicitKara = Boolean(
    args?.askedForPerson === 'kara' ||
    /(^|\b)(kara|carrie|cara)\b/i.test(rawReason) ||
    /(^|\b)(kara|carrie|cara)\b/i.test(callerSpokenText)
  );
  const explicitMichael = Boolean(
    args?.askedForPerson === 'michael' ||
    /(^|\b)(michael|mike)\b/i.test(rawReason) ||
    /(^|\b)(michael|mike)\b/i.test(callerSpokenText)
  );
  const explicitDirectPersonRequest = Boolean(
    explicitMichael ||
    explicitKara ||
    /\b(speak to|talk to|transfer me|put me through|connect me|live person|representative|human)\b/i.test(callerSpokenText)
  );
  const isEmergency = Boolean(
    selection === '2' ||
    /leak|water|drip|tarp|emergency|flood/i.test(`${rawReason} ${callerSpokenText}`)
  );
  const pureQuoteInquiryWithoutTransfer = isPureQuoteInquiryWithoutTransferRequest({
    reason: rawReason,
    callerSpokenText,
    serviceScope: sessionData?.serviceScope || args?.serviceScope || ''
  });
  const shouldProtect24x7QuoteIntake = Boolean(
    pureQuoteInquiryWithoutTransfer &&
    !isEmergency &&
    args?.askedForPerson !== 'michael' &&
    args?.askedForPerson !== 'kara'
  );
  const shouldRouteToQuoteFallback = Boolean(
    !explicitDirectPersonRequest &&
    !isEmergency &&
    (
      shouldProtect24x7QuoteIntake ||
      (
        !isVerifiedVip &&
        nextAttempts < 2 &&
        (selection === '1' || /\b(quote|estimate|bid|new roof|replace(?:ment)?)\b/i.test(rawReason))
      )
    )
  );

  return {
    vipMatch,
    isStirFailed,
    isVerifiedVip,
    isSolicitor,
    solicitorSignal,
    screeningAttempts: nextAttempts,
    isGenericName,
    isGenericReason,
    hasCallerName,
    hasPropertyAddress,
    hasCompanyOrProperty,
    hasSpecificReason,
    missingFields,
    screeningQuestion,
    shouldEnforceAttempt1Screening,
    explicitKara,
    explicitMichael,
    explicitDirectPersonRequest,
    isEmergency,
    isPureQuoteInquiryWithoutTransferRequest: pureQuoteInquiryWithoutTransfer,
    shouldProtect24x7QuoteIntake,
    shouldRouteToQuoteFallback,
    auditString,
    rawCallerName,
    companyName,
    propertyAddress,
    rawReason
  };
}

function extractInvoiceNumberFromText(text = '') {
  const match = String(text || '').match(
    /\b(?:invoice|inv\.?|p\.?o\.?|bill|ticket|ref(?:erence)?)(?:\s+(?:number|num|no\.?))?(?:\s*[:#-]|\s+)([a-z0-9-]*\d[a-z0-9-]*)\b/i
  );
  return match && match[1] ? match[1].trim() : '';
}

function sanitizeInvoiceNumber(raw = '') {
  const cleaned = String(raw || '').replace(/^#/, '').trim();
  if (!cleaned || cleaned.length > 32) return '';
  if (/^(?:none|n\/?a|inquiry|general|unknown|invoicing|billing)$/i.test(cleaned)) return '';
  if (!/\d/.test(cleaned)) return '';
  return cleaned;
}

module.exports = {
  COMMERCIAL_VIP_SEEDS,
  INTERNAL_TEST_PHONES,
  SOLICITOR_KEYWORD_REGEX,
  QUOTE_OR_ESTIMATE_INQUIRY_REGEX,
  EXPLICIT_PERSON_OR_TRANSFER_REQUEST_REGEX,
  isPureQuoteInquiryWithoutTransferRequest,
  isSyntheticPhoneToken,
  isSyntheticTestProbe,
  syncVipDirectory,
  matchVipOrCustomer,
  getVipDirectorySummary,
  cleanPhone10,
  normalizeMatchText,
  levenshteinDistance,
  fuzzyTokenMatch,
  evaluateTransferAttempt,
  extractInvoiceNumberFromText,
  sanitizeInvoiceNumber
};
