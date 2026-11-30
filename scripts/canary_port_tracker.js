#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE TELEPHONY V2.0 - CANARY CARRIER PORT BENCHMARK & SLA TRACKER
 * ============================================================================
 * Benchmarks every real-world milestone on the unused canary number
 * (+1-743-887-6637 | JustCall ID 164045 | Label: "Hunni Emergency") BEFORE
 * migrating Main Office (+1-435-417-6637) or active lines.
 *
 * Usage:
 *   node scripts/canary_port_tracker.js init
 *   node scripts/canary_port_tracker.js mark csr_requested "Sent CSR request email"
 *   node scripts/canary_port_tracker.js status
 * ============================================================================
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');

const BENCHMARK_PATH = path.join(__dirname, '..', 'docs', 'canary_port_benchmark_17438876637.json');

const MILESTONES_ORDER = [
  'csr_requested',
  'csr_received',
  'twilio_submitted',
  'foc_completed',
  'webhooks_bound',
  'tendoc_verified',
  'stir_verified',
  'cnam_live',
  'live_call_passed'
];

function defaultState() {
  return {
    schemaVersion: '2.0.0',
    canaryNumber: '+17438876637',
    justCallId: '164045',
    justCallLabel: 'Hunni Emergency',
    mainLineProtected: '+14354176637',
    twilioTrustHub: {
      customerProfileSid: 'BU536e42c36bc0cb09c3e1fe4698ae5b86',
      messagingServiceSid: 'MG9e8bff30d3f2a2807c01157822c3a16d',
      campaignId: 'CQRSSYM',
      cnamTrustProductSid: 'BUaac79dc903c3df8f45cf00d61a376d36',
      shakenStirTrustProductSid: 'BU96ef4404d77db00764afed35e5067aad',
      voiceIntegrityTrustProductSid: 'BUca98fa7934f45c59d92b635b77ab0a42',
      brandedCallingTrustProductSid: null,
      brandedCallingConsoleUrl: 'https://console.twilio.com/us1/develop/voice/manage/branded-calling'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    milestones: {},
    slaSummaryHours: {},
    notes: []
  };
}

function loadBenchmark() {
  if (fs.existsSync(BENCHMARK_PATH)) {
    return JSON.parse(fs.readFileSync(BENCHMARK_PATH, 'utf8'));
  }
  return defaultState();
}

function hoursBetween(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const diffMs = new Date(isoB).getTime() - new Date(isoA).getTime();
  return Math.round((diffMs / 3600000) * 100) / 100;
}

function recomputeSlas(data) {
  const m = data.milestones || {};
  data.slaSummaryHours = {
    csrTurnaroundHours: hoursBetween(m.csr_requested?.at, m.csr_received?.at),
    twilioPortFocHours: hoursBetween(m.twilio_submitted?.at, m.foc_completed?.at),
    webhookBindHoursPostFoc: hoursBetween(m.foc_completed?.at, m.webhooks_bound?.at),
    tenDlcApprovalHoursPostFoc: hoursBetween(m.foc_completed?.at, m.tendoc_verified?.at),
    stirAttestationHoursPostFoc: hoursBetween(m.foc_completed?.at, m.stir_verified?.at),
    cnamPropagationHoursPostFoc: hoursBetween(m.foc_completed?.at, m.cnam_live?.at),
    totalEndToEndHours: hoursBetween(m.csr_requested?.at, m.live_call_passed?.at)
  };
  return data;
}

function saveBenchmark(data) {
  data.updatedAt = new Date().toISOString();
  recomputeSlas(data);
  fs.mkdirSync(path.dirname(BENCHMARK_PATH), { recursive: true });
  fs.writeFileSync(BENCHMARK_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return data;
}

function printStatus(data) {
  const doneCount = MILESTONES_ORDER.filter(k => Boolean(data.milestones[k])).length;
  console.log(`\n=== CANARY PORT BENCHMARK: ${data.canaryNumber} (${data.justCallLabel}, ID ${data.justCallId}) ===`);
  console.log(`Protected Main Line: ${data.mainLineProtected} (untouched until canary reaches ${MILESTONES_ORDER.length}/${MILESTONES_ORDER.length})`);
  console.log(`Progress: ${doneCount} / ${MILESTONES_ORDER.length} milestones completed\n`);
  for (const key of MILESTONES_ORDER) {
    const entry = data.milestones[key];
    console.log(`  ${entry ? '[DONE]' : '[OPEN]'} ${key.padEnd(20)} ${entry ? entry.at + (entry.note ? ' — ' + entry.note : '') : 'Pending'}`);
  }
  console.log('\nSLA Timings (Hours):', JSON.stringify(data.slaSummaryHours));
  console.log(`Day-0 JustCall Email Target: help@justcall.io | Subject: Port-Out CSR, Account Number & PIN Request — ${data.canaryNumber} (JustCall ID: ${data.justCallId})`);
  console.log(`Post-FOC Cutover Command: node scripts/register_ported_number.js ${data.canaryNumber}\n`);
}

function main() {
  const cmd = process.argv[2] || 'status';
  if (cmd === 'init') {
    const existing = fs.existsSync(BENCHMARK_PATH) ? loadBenchmark() : defaultState();
    const saved = saveBenchmark(existing);
    printStatus(saved);
    return;
  }
  if (cmd === 'mark') {
    const milestone = process.argv[3];
    const note = process.argv.slice(4).join(' ');
    if (!MILESTONES_ORDER.includes(milestone)) {
      console.error(`Invalid milestone "${milestone}". Valid: ${MILESTONES_ORDER.join(', ')}`);
      process.exit(1);
    }
    const data = loadBenchmark();
    data.milestones[milestone] = { at: new Date().toISOString(), note: note || '' };
    const saved = saveBenchmark(data);
    printStatus(saved);
    return;
  }
  if (cmd === 'status') {
    const data = loadBenchmark();
    printStatus(data);
    return;
  }
  console.error('Unknown command. Use: init | mark <milestone> [note] | status');
  process.exit(1);
}

main();
