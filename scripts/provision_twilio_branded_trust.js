#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE TELEPHONY - TWILIO VOICE INTEGRITY & ENHANCED BRANDED CALLING PROVISIONER
 * ============================================================================
 * Idempotently provisions:
 *   1. Voice Integrity (Policy RN5b3660f9598883b1df4e77f77acefba0, $0 FREE):
 *      Anti-spam analytics remediation across AT&T/Hiya, T-Mobile/First Orion,
 *      and Verizon/TNS, linked to Customer Profile BU536e42c36bc0cb09c3e1fe4698ae5b86.
 *   2. Enhanced Branded Calling (Policy RNf46975ef6ab3a1a6a4244b58dd106a11):
 *      Staged in DRAFT with 32-char Display Name, RHIVE Logo, and Call Reason,
 *      ready for 1-click signed LOA upload in Twilio Console (~$0.12/delivered call).
 * ============================================================================
 */
require('dotenv').config();

const ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const API_KEY = process.env.TWILIO_API_KEY_SID;
const API_SECRET = process.env.TWILIO_API_SECRET;
const CUSTOMER_PROFILE_SID = process.env.TWILIO_CUSTOMER_PROFILE_SID || 'BU536e42c36bc0cb09c3e1fe4698ae5b86';
const ADDRESS_SID = process.env.TWILIO_ADDRESS_SID || 'ADedcd3eb664fad4ef95cbc28b02da1895';

const VOICE_INTEGRITY_POLICY_SID = 'RN5b3660f9598883b1df4e77f77acefba0';
const BRANDED_CALLING_POLICY_SID = 'RNf46975ef6ab3a1a6a4244b58dd106a11';

const NUMBERS_TO_BIND = [
  { sid: 'PN0e8090bedadaf8bbfbe507a3bfdb4f27', e164: '+18398676637' },
  { sid: 'PNa11d967da2d1c199b7e9682ac273224c', e164: '+18017833317' }
];

if (!ACCOUNT_SID || !API_KEY || !API_SECRET) {
  console.error('Missing TWILIO_ACCOUNT_SID / TWILIO_API_KEY_SID / TWILIO_API_SECRET');
  process.exit(1);
}

const AUTH_HEADER = 'Basic ' + Buffer.from(`${API_KEY}:${API_SECRET}`).toString('base64');

async function twilioReq(url, method = 'GET', formParams = null) {
  const opts = { method, headers: { Authorization: AUTH_HEADER } };
  if (formParams) {
    opts.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(formParams)) {
      if (v !== undefined && v !== null) {
        usp.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
    }
    opts.body = usp.toString();
  }
  const r = await fetch(url, opts);
  const text = await r.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
  return { ok: r.ok, status: r.status, data };
}

async function listAll(url) {
  const out = [];
  let next = url;
  let guard = 0;
  while (next && guard++ < 10) {
    const r = await twilioReq(next);
    if (!r.ok) break;
    out.push(...(r.data.results || []));
    next = r.data.meta?.next_page_url || null;
  }
  return out;
}

async function upsertEndUser(existingAssignments, type, friendlyName, attributes) {
  const existingEndUserSids = existingAssignments
    .filter(a => String(a.object_sid || '').startsWith('IT'))
    .map(a => a.object_sid);

  for (const sid of existingEndUserSids) {
    const r = await twilioReq(`https://trusthub.twilio.com/v1/EndUsers/${sid}`);
    if (r.ok && r.data.type === type) {
      const upd = await twilioReq(`https://trusthub.twilio.com/v1/EndUsers/${sid}`, 'POST', {
        FriendlyName: friendlyName,
        Attributes: attributes
      });
      if (!upd.ok) throw new Error(`Failed updating EndUser ${type} (${sid}): ${JSON.stringify(upd.data)}`);
      return upd.data.sid;
    }
  }

  const created = await twilioReq('https://trusthub.twilio.com/v1/EndUsers', 'POST', {
    FriendlyName: friendlyName,
    Type: type,
    Attributes: attributes
  });
  if (!created.ok) throw new Error(`Failed creating EndUser ${type}: ${JSON.stringify(created.data)}`);
  return created.data.sid;
}

async function ensureAssigned(bundleSid, objectSid) {
  const assignments = await listAll(`https://trusthub.twilio.com/v1/TrustProducts/${bundleSid}/EntityAssignments?PageSize=50`);
  if (assignments.some(a => a.object_sid === objectSid)) return false;
  const res = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundleSid}/EntityAssignments`, 'POST', {
    ObjectSid: objectSid
  });
  if (!res.ok) throw new Error(`Failed assigning ${objectSid} to ${bundleSid}: ${JSON.stringify(res.data)}`);
  return true;
}

async function ensureBusinessAddressDoc(existingAssignments) {
  const docSids = existingAssignments
    .filter(a => String(a.object_sid || '').startsWith('RD'))
    .map(a => a.object_sid);
  for (const sid of docSids) {
    const r = await twilioReq(`https://trusthub.twilio.com/v1/SupportingDocuments/${sid}`);
    if (r.ok && r.data.type === 'business_address') {
      await twilioReq(`https://trusthub.twilio.com/v1/SupportingDocuments/${sid}`, 'POST', {
        FriendlyName: 'RHIVE South Jordan HQ Address',
        Attributes: { address_sids: [ADDRESS_SID] }
      });
      return sid;
    }
  }
  const created = await twilioReq('https://trusthub.twilio.com/v1/SupportingDocuments', 'POST', {
    FriendlyName: 'RHIVE South Jordan HQ Address',
    Type: 'business_address',
    Attributes: { address_sids: [ADDRESS_SID] }
  });
  if (!created.ok) throw new Error(`Failed creating business_address doc: ${JSON.stringify(created.data)}`);
  return created.data.sid;
}

async function provisionVoiceIntegrity(existingProducts) {
  let bundle = existingProducts.find(p => p.policy_sid === VOICE_INTEGRITY_POLICY_SID);
  if (!bundle) {
    const created = await twilioReq('https://trusthub.twilio.com/v1/TrustProducts', 'POST', {
      FriendlyName: 'RHIVE Construction Voice Integrity',
      PolicySid: VOICE_INTEGRITY_POLICY_SID,
      Email: 'michael@rhiveconstruction.com'
    });
    if (!created.ok) throw new Error(`Voice Integrity create failed: ${JSON.stringify(created.data)}`);
    bundle = created.data;
  }

  let evalRes = { data: { status: bundle.status === 'twilio-approved' ? 'compliant' : bundle.status, results: [] } };
  if (bundle.status === 'draft' || bundle.status === 'twilio-rejected') {
    const assignments = await listAll(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}/EntityAssignments?PageSize=50`);
    const viEndUserSid = await upsertEndUser(
      assignments,
      'voice_integrity_information',
      'RHIVE Voice Integrity Info',
      {
        use_case: 'Customer Support',
        average_business_day_call_volume: '50',
        business_employee_count: '10',
        notes: 'RHIVE Construction LLC outbound roofing estimates, emergency leak dispatch, and active project updates for Utah customers.'
      }
    );
    await ensureAssigned(bundle.sid, viEndUserSid);
    await ensureAssigned(bundle.sid, CUSTOMER_PROFILE_SID);

    // Refresh status & evaluate if still draft
    const current = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}`);
    bundle = current.data;
    evalRes = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}/Evaluations`, 'POST', {
      PolicySid: VOICE_INTEGRITY_POLICY_SID
    });

    if (bundle.status === 'draft' && evalRes.data?.status === 'compliant') {
      const sub = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}`, 'POST', {
        Status: 'pending-review'
      });
      if (sub.ok) bundle = sub.data;
    }
  }

  // Attempt attaching active Twilio numbers
  const channelAssignments = await listAll(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}/ChannelEndpointAssignments?PageSize=50`);
  const boundNumbers = [];
  const bindNotes = [];
  for (const num of NUMBERS_TO_BIND) {
    if (channelAssignments.some(c => c.channel_endpoint_sid === num.sid)) {
      boundNumbers.push(num.e164);
      continue;
    }
    const attach = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}/ChannelEndpointAssignments`, 'POST', {
      ChannelEndpointType: 'phone-number',
      ChannelEndpointSid: num.sid
    });
    if (attach.ok) boundNumbers.push(num.e164);
    else bindNotes.push(`${num.e164}: ${attach.data?.message || attach.status}`);
  }

  return {
    trustProductSid: bundle.sid,
    policySid: VOICE_INTEGRITY_POLICY_SID,
    status: bundle.status,
    evaluationStatus: evalRes.data?.status || 'unknown',
    evaluationResults: evalRes.data?.results || [],
    boundNumbers,
    bindNotes
  };
}

async function provisionBrandedCallingDraft(existingProducts) {
  let bundle = existingProducts.find(p => p.policy_sid === BRANDED_CALLING_POLICY_SID);
  if (!bundle) {
    const created = await twilioReq('https://trusthub.twilio.com/v1/TrustProducts', 'POST', {
      FriendlyName: 'RHIVE Construction Branded Calling',
      PolicySid: BRANDED_CALLING_POLICY_SID,
      Email: 'michael@rhiveconstruction.com'
    });
    if (!created.ok) {
      return {
        trustProductSid: null,
        policySid: BRANDED_CALLING_POLICY_SID,
        status: 'account_upgrade_required_v4',
        errorCode: created.data?.code || created.status,
        errorMessage: created.data?.message || 'Branded Calling v2 API deprecated; upgrade to v4 required.',
        onboardingFormUrl: 'https://airtable.com/appU2UfGNjztpFOeu/pagdvnRAJdjGjkPEO/form',
        docsUrl: 'https://www.twilio.com/docs/voice/branded-calling/onboard-customers-using-api',
        consoleUrl: 'https://console.twilio.com/us1/develop/voice/manage/branded-calling'
      };
    }
    bundle = created.data;
  }

  const assignments = await listAll(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}/EntityAssignments?PageSize=50`);

  const specs = [
    [
      'branded_calls_information',
      'RHIVE Branded Calling Display Info',
      {
        branded_calls_display_name: 'RHIVE ROOFING',
        branded_calls_long_display_name: 'R-HIVE Construction Roofing',
        branded_calls_call_reason: 'Roof Quote & Project Update',
        branded_calls_logo_url: 'https://rhive-quantum-quoter.web.app/rhive-logo-black.png',
        branded_calls_logo_name: 'RHIVE Logo'
      }
    ],
    [
      'authorized_representative_1',
      'Michael Robinson (Owner)',
      {
        first_name: 'Michael',
        last_name: 'Robinson',
        email: 'michael@rhiveconstruction.com',
        phone_number: '+18019284434',
        job_position: 'Owner'
      }
    ],
    [
      'authorized_contact',
      'Michael Robinson Verification Contact',
      {
        first_name: 'Michael',
        last_name: 'Robinson',
        verification_email: 'michael@rhiveconstruction.com',
        mobile_phone_number: '+18019284434'
      }
    ],
    [
      'business',
      'RHIVE CONSTRUCTION LLC Business Info',
      {
        business_name: 'RHIVE CONSTRUCTION LLC',
        trade_name: 'RHIVE Construction',
        business_type: 'Limited Liability Corporation',
        business_identity: 'direct_customer',
        business_registration_number: '88-0883992',
        business_registration_identifier: 'EIN',
        business_industry: 'CONSTRUCTION',
        business_website: 'https://www.rhiveconstruction.com/',
        is_subassigned: 'false',
        privacy_notice_url: 'https://www.rhiveconstruction.com/',
        business_employee_count: '10'
      }
    ],
    [
      'use_case',
      'RHIVE Outbound Customer Care Use Case',
      {
        category: 'Customer Care',
        use_case_description: 'Outbound roofing estimates, emergency leak dispatch, and active residential/commercial project updates for Utah customers who requested contact.',
        consent_description: 'Customers explicitly request roof quotes, emergency dispatch, or callbacks via inbound phone call, web form, or active project agreement.',
        call_volume_daily: '50'
      }
    ]
  ];

  for (const [type, name, attrs] of specs) {
    const euSid = await upsertEndUser(assignments, type, name, attrs);
    await ensureAssigned(bundle.sid, euSid);
  }

  const addrDocSid = await ensureBusinessAddressDoc(assignments);
  await ensureAssigned(bundle.sid, addrDocSid);

  const evalRes = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}/Evaluations`, 'POST', {
    PolicySid: BRANDED_CALLING_POLICY_SID
  });
  const refreshed = await twilioReq(`https://trusthub.twilio.com/v1/TrustProducts/${bundle.sid}`);

  return {
    trustProductSid: bundle.sid,
    policySid: BRANDED_CALLING_POLICY_SID,
    status: refreshed.data?.status || bundle.status,
    evaluationStatus: evalRes.data?.status || 'unknown',
    evaluationResults: evalRes.data?.results || [],
    consoleUrl: `https://console.twilio.com/us1/develop/trust-hub/trust-products/${bundle.sid}`
  };
}

async function run() {
  const existingProducts = await listAll('https://trusthub.twilio.com/v1/TrustProducts?PageSize=50');
  const voiceIntegrity = await provisionVoiceIntegrity(existingProducts);
  const brandedCalling = await provisionBrandedCallingDraft(existingProducts);
  console.log(JSON.stringify({ voiceIntegrity, brandedCalling }, null, 2));
}

run().catch(err => {
  console.error('[Provision Branded Trust Error]', err.message);
  process.exit(1);
});
