#!/usr/bin/env node
/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — TWILIO RECORDING STORAGE PURGE & ARCHIVE CLI
 * ============================================================================
 * Eliminates Twilio's compounding $0.0005/min/mo perpetual recording storage
 * bill (815+ stored minutes and growing) with a strict ZERO-DATA-LOSS gate:
 *
 *   1. Paginates ALL Twilio `/Recordings.json` across `next_page_uri`.
 *   2. For every recording, verifies whether it is already backed up in Google
 *      Drive (`TWILIO_DRIVE_FOLDER_ID = 12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3`).
 *   3. Uploads any unarchived MP3 directly to Google Drive (skipping already-
 *      archived recordings safely) and patches Firestore `telephony_calls/{callSid}`.
 *   4. Calls `DELETE /Recordings/{sid}.json` on Twilio ONLY AFTER confirmed
 *      Google Drive backup (verified existing Drive file OR confirmed upload ID).
 *
 * Usage:
 *   node scripts/purge_twilio_recordings.js                # Safe --dry-run default
 *   node scripts/purge_twilio_recordings.js --dry-run      # Explicit dry-run
 *   node scripts/purge_twilio_recordings.js --execute      # Live archive + purge
 *   node scripts/purge_twilio_recordings.js --execute --limit 25 --older-than-days 1
 *   node scripts/purge_twilio_recordings.js --dry-run --json
 * ============================================================================
 */

try {
  require('dotenv').config();
} catch (_) {}

const { Readable } = require('stream');
const {
  TWILIO_DRIVE_FOLDER_ID,
  getOrInitDriveClient,
  getOrCreatePhoneFolder,
  persistRecordingUrlToFirestore
} = require('../src/voice/zeroTaxRecorder');

let _defaultFirestore = undefined;
function getDefaultFirestore() {
  if (_defaultFirestore !== undefined) return _defaultFirestore;
  try {
    _defaultFirestore = require('../db/firestore');
  } catch (_) {
    _defaultFirestore = null;
  }
  return _defaultFirestore;
}

const TWILIO_STORAGE_USD_PER_MIN_MONTH = 0.0005;

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = Array.isArray(argv) ? argv : [];
  const hasDryRun = args.includes('--dry-run');
  const hasExecute = args.includes('--execute');
  // Safety-first: default is dry-run; explicit --dry-run always wins over --execute
  const execute = hasExecute && !hasDryRun;
  const jsonOutput = args.includes('--json');

  const readNumericFlag = (flagName, fallback = null) => {
    const idx = args.indexOf(flagName);
    if (idx === -1 || idx + 1 >= args.length) return fallback;
    const parsed = Number(args[idx + 1]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  return {
    execute,
    dryRun: !execute,
    jsonOutput,
    limit: readNumericFlag('--limit', null),
    pageSize: Math.min(Math.max(readNumericFlag('--page-size', 100) || 100, 1), 1000),
    olderThanDays: readNumericFlag('--older-than-days', null)
  };
}

function buildTwilioCredentials(env = process.env) {
  const accountSid = String(env.TWILIO_ACCOUNT_SID || '').trim();
  const apiKeySid = String(env.TWILIO_API_KEY_SID || '').trim();
  const apiSecret = String(env.TWILIO_API_SECRET || '').trim();
  const authToken = String(env.TWILIO_AUTH_TOKEN || '').trim();

  if (!accountSid) {
    throw new Error('Missing TWILIO_ACCOUNT_SID in environment');
  }
  if (apiKeySid && apiSecret) {
    return {
      accountSid,
      authHeader: 'Basic ' + Buffer.from(`${apiKeySid}:${apiSecret}`).toString('base64')
    };
  }
  if (authToken) {
    return {
      accountSid,
      authHeader: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64')
    };
  }
  throw new Error('Missing TWILIO_API_KEY_SID/TWILIO_API_SECRET (or TWILIO_AUTH_TOKEN) in environment');
}

function escapeDriveQuery(val) {
  return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizePhone(phone) {
  const cleaned = String(phone || 'Unknown_Phone').replace(/[^0-9+]/g, '');
  return cleaned || 'Unknown_Phone';
}

/**
 * Paginate ALL recordings from Twilio `/2010-04-01/Accounts/{sid}/Recordings.json`
 * following `next_page_uri` until exhausted or `limit` reached.
 */
async function paginateTwilioRecordings({
  accountSid,
  authHeader,
  fetchImpl = global.fetch,
  pageSize = 100,
  limit = null
}) {
  const recordings = [];
  const visited = new Set();
  let pagesFetched = 0;
  let nextUrl = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Recordings.json?PageSize=${pageSize}`;

  while (nextUrl) {
    if (visited.has(nextUrl)) {
      break;
    }
    visited.add(nextUrl);

    const res = await fetchImpl(nextUrl, {
      method: 'GET',
      headers: { Authorization: authHeader }
    });

    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { raw: text };
    }

    if (!res.ok) {
      throw new Error(
        `Twilio Recordings pagination failed (HTTP ${res.status}): ${data.message || text.slice(0, 200)}`
      );
    }

    pagesFetched += 1;
    const pageItems = Array.isArray(data.recordings) ? data.recordings : [];
    for (const item of pageItems) {
      recordings.push(item);
      if (limit && recordings.length >= limit) {
        return { recordings, pagesFetched };
      }
    }

    if (data.next_page_uri) {
      nextUrl = data.next_page_uri.startsWith('http')
        ? data.next_page_uri
        : `https://api.twilio.com${data.next_page_uri}`;
    } else {
      nextUrl = null;
    }
  }

  return { recordings, pagesFetched };
}

/**
 * Extract any recording SID marker embedded in a Drive filename (supports both
 * Twilio 34-char `RE<32hex>` SIDs and synthetic `RE_<id>` test SIDs).
 */
function extractRecordingSidFromFileName(fileName = '') {
  const name = String(fileName || '');
  const twilioSidMatch = name.match(/\b(RE[0-9a-f]{32})\b/i);
  if (twilioSidMatch) return twilioSidMatch[1];
  const syntheticMatch = name.match(/(?:^|[^A-Za-z0-9])(RE_[A-Za-z0-9]+)/);
  if (syntheticMatch) return syntheticMatch[1];
  return null;
}

/**
 * Verify whether a specific Twilio `recordingSid` is already backed up in Google Drive.
 *
 * SAFETY INVARIANT (Zero Multi-Recording Data Loss):
 * - Always prefers strict `recordingSid` match (`appProperties.recordingSid` or filename).
 * - Legacy `callSid`-only matching is ONLY permitted when `allowLegacyCallSidMatch === true`
 *   (strictly for `callSid`s with exactly 1 Twilio recording) AND strictly rejects any
 *   Drive file tagged with a different `recordingSid` in `appProperties` or filename.
 */
async function findExistingDriveRecording({
  driveClient,
  recordingSid,
  callSid,
  allowLegacyCallSidMatch = false
}) {
  if (!driveClient || !recordingSid) {
    return { found: false, file: null };
  }

  const safeRecSid = escapeDriveQuery(recordingSid);
  const clauses = [
    `appProperties has { key='recordingSid' and value='${safeRecSid}' }`,
    `name contains '${safeRecSid}'`
  ];
  if (allowLegacyCallSidMatch && callSid) {
    const safeCallSid = escapeDriveQuery(callSid);
    clauses.push(`(name contains '${safeCallSid}' and (mimeType = 'audio/mpeg' or mimeType = 'audio/wav'))`);
  }

  const q = `(${clauses.join(' or ')}) and trashed = false`;
  const listRes = await driveClient.files.list({
    q,
    fields: 'files(id, name, webViewLink, size, mimeType, appProperties)',
    pageSize: 10,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true
  });

  const files = listRes?.data?.files || [];
  // Pass 1: Strict recordingSid match
  for (const file of files) {
    if (!file || !file.id) continue;
    const propRecSid = file.appProperties?.recordingSid ? String(file.appProperties.recordingSid) : '';
    if (propRecSid === recordingSid) {
      return { found: true, file };
    }
    if (!propRecSid && file.name && String(file.name).includes(recordingSid)) {
      return { found: true, file };
    }
  }

  // Pass 2: Legacy callSid-only fallback (ONLY when callSid has 1 recording AND file has NO conflicting recordingSid)
  if (allowLegacyCallSidMatch && callSid) {
    for (const file of files) {
      if (!file || !file.id) continue;
      const propRecSid = file.appProperties?.recordingSid ? String(file.appProperties.recordingSid) : '';
      if (propRecSid && propRecSid !== recordingSid) continue;
      const fileNameRecSid = extractRecordingSidFromFileName(file.name);
      if (fileNameRecSid && fileNameRecSid !== recordingSid) continue;
      const isAudio = file.mimeType === 'audio/mpeg' || file.mimeType === 'audio/wav';
      if (isAudio && file.name && String(file.name).includes(callSid)) {
        return { found: true, file };
      }
    }
  }

  return { found: false, file: null };
}

async function resolveCallerPhone({ callSid, accountSid, authHeader, fetchImpl, firestore }) {
  if (!callSid) return 'Unknown_Phone';

  // 1. Check Firestore telephony_calls first to avoid extra Twilio API call
  try {
    const db = firestore && typeof firestore.initFirestore === 'function' ? firestore.initFirestore() : null;
    if (db) {
      const snap = await db.collection('telephony_calls').doc(callSid).get();
      if (snap && snap.exists) {
        const d = snap.data() || {};
        if (d.callerPhone || d.contact_number) {
          return sanitizePhone(d.callerPhone || d.contact_number);
        }
      }
    }
  } catch (_) {}

  // 2. Fallback to Twilio Call resource
  try {
    const res = await fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls/${encodeURIComponent(callSid)}.json`,
      { method: 'GET', headers: { Authorization: authHeader } }
    );
    if (res.ok) {
      const callData = await res.json();
      if (callData?.from) return sanitizePhone(callData.from);
    }
  } catch (_) {}

  return 'Unknown_Phone';
}

async function uploadTwilioMp3ToDrive({
  driveClient,
  mp3Buffer,
  recordingSid,
  callSid,
  callerPhone,
  dateCreated,
  rootFolderId = TWILIO_DRIVE_FOLDER_ID
}) {
  if (!driveClient) {
    return { uploaded: false, error: 'Google Drive client not initialized' };
  }
  if (!mp3Buffer || mp3Buffer.length === 0) {
    return { uploaded: false, error: 'Downloaded MP3 buffer is empty' };
  }

  const safePhone = sanitizePhone(callerPhone);
  const safeCallSid = String(callSid || 'UNKNOWN_CALL').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeRecSid = String(recordingSid).replace(/[^a-zA-Z0-9_-]/g, '');
  const dateStamp = dateCreated
    ? new Date(dateCreated).toISOString().replace(/[:.]/g, '-')
    : new Date().toISOString().replace(/[:.]/g, '-');

  let parentFolderId = rootFolderId;
  try {
    const phoneFolder = await getOrCreatePhoneFolder(driveClient, safePhone, rootFolderId);
    if (phoneFolder?.id) parentFolderId = phoneFolder.id;
  } catch (_) {}

  const fileName = `Recording_${safePhone}_${safeCallSid}_${safeRecSid}_${dateStamp}.mp3`;
  const res = await driveClient.files.create({
    supportsAllDrives: true,
    requestBody: {
      name: fileName,
      parents: [parentFolderId],
      mimeType: 'audio/mpeg',
      appProperties: {
        recordingSid: safeRecSid,
        callSid: safeCallSid,
        callerPhone: safePhone,
        archivedBy: 'purge_twilio_recordings'
      }
    },
    media: {
      mimeType: 'audio/mpeg',
      body: Readable.from(mp3Buffer)
    },
    fields: 'id, name, webViewLink, size'
  });

  const file = res?.data || {};
  if (!file.id) {
    return { uploaded: false, error: 'Google Drive upload did not return a confirmed file.id' };
  }

  const recordingDriveUrl =
    file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`;

  return {
    uploaded: true,
    fileId: file.id,
    fileName: file.name || fileName,
    recordingDriveUrl,
    bytes: mp3Buffer.length
  };
}

/**
 * Core purge & archive engine (importable for deterministic unit testing).
 */
async function purgeTwilioRecordings({
  execute = false,
  limit = null,
  pageSize = 100,
  olderThanDays = null,
  env = process.env,
  fetchImpl = global.fetch,
  driveClient = null,
  firestore = null,
  rootFolderId = TWILIO_DRIVE_FOLDER_ID,
  logger = console
} = {}) {
  const { accountSid, authHeader } = buildTwilioCredentials(env);
  const activeDrive = driveClient || getOrInitDriveClient({ env });
  const activeFirestore = firestore || getDefaultFirestore();

  if (execute && !activeDrive) {
    throw new Error(
      'Cannot run --execute without an initialized Google Drive client. Drive backup verification is mandatory before deleting any Twilio recording.'
    );
  }

  const { recordings: allRecordings, pagesFetched } = await paginateTwilioRecordings({
    accountSid,
    authHeader,
    fetchImpl,
    pageSize,
    limit
  });

  const cutoffMs = olderThanDays ? Date.now() - olderThanDays * 24 * 60 * 60 * 1000 : null;
  const recordings = cutoffMs
    ? allRecordings.filter(r => {
        const createdMs = r.date_created ? new Date(r.date_created).getTime() : 0;
        return createdMs > 0 && createdMs <= cutoffMs;
      })
    : allRecordings;

  // Count recordings per callSid across ALL fetched recordings so multi-recording
  // calls NEVER use legacy callSid-only matching (prevents 2nd leg matching 1st leg).
  const callSidRecordingCounts = new Map();
  for (const r of allRecordings) {
    if (r && r.call_sid) {
      callSidRecordingCounts.set(r.call_sid, (callSidRecordingCounts.get(r.call_sid) || 0) + 1);
    }
  }

  let totalStoredSeconds = 0;
  let reclaimedSeconds = 0;
  let alreadyArchivedCount = 0;
  let archivedCount = 0;
  let deletedCount = 0;
  let wouldArchiveCount = 0;
  let wouldDeleteCount = 0;
  let failedBackupCount = 0;
  let failedDeleteCount = 0;
  const items = [];

  for (const rec of recordings) {
    const recSid = rec.sid;
    const callSid = rec.call_sid || '';
    const durationSec = Math.max(0, Number(rec.duration || 0));
    const allowLegacyCallSidMatch = Boolean(callSid && callSidRecordingCounts.get(callSid) === 1);
    totalStoredSeconds += durationSec;

    // Step 1: Verify whether already backed up in Google Drive
    let existingCheck = { found: false, file: null };
    if (activeDrive) {
      try {
        existingCheck = await findExistingDriveRecording({
          driveClient: activeDrive,
          recordingSid: recSid,
          callSid,
          allowLegacyCallSidMatch
        });
      } catch (driveCheckErr) {
        logger.warn(`[Purge] Drive check failed for ${recSid}: ${driveCheckErr.message}`);
        if (execute) {
          failedBackupCount += 1;
          items.push({
            recordingSid: recSid,
            callSid,
            durationSec,
            action: 'skipped_drive_check_error',
            deleted: false,
            error: driveCheckErr.message
          });
          continue;
        }
      }
    }

    let backupConfirmed = false;
    let driveFileId = null;
    let recordingDriveUrl = null;
    let backupSource = null;

    if (existingCheck.found && existingCheck.file?.id) {
      alreadyArchivedCount += 1;
      backupConfirmed = true;
      driveFileId = existingCheck.file.id;
      recordingDriveUrl =
        existingCheck.file.webViewLink || `https://drive.google.com/file/d/${existingCheck.file.id}/view`;
      backupSource = 'existing_drive';
    } else if (!execute) {
      // Dry-run mode: never upload or delete
      wouldArchiveCount += 1;
      wouldDeleteCount += 1;
      items.push({
        recordingSid: recSid,
        callSid,
        durationSec,
        action: 'dry_run_archive_and_delete',
        alreadyArchived: false,
        deleted: false
      });
      continue;
    } else {
      // Execute mode: download MP3 from Twilio -> upload to Drive -> confirm fileId
      try {
        const mp3Url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Recordings/${encodeURIComponent(recSid)}.mp3`;
        const audioRes = await fetchImpl(mp3Url, {
          method: 'GET',
          headers: { Authorization: authHeader }
        });

        if (!audioRes.ok) {
          throw new Error(`Twilio MP3 download failed (HTTP ${audioRes.status})`);
        }
        const arrayBuf = await audioRes.arrayBuffer();
        const mp3Buffer = Buffer.from(arrayBuf);
        if (mp3Buffer.length === 0) {
          throw new Error('Twilio MP3 response was 0 bytes');
        }

        const callerPhone = await resolveCallerPhone({
          callSid,
          accountSid,
          authHeader,
          fetchImpl,
          firestore: activeFirestore
        });

        const uploadRes = await uploadTwilioMp3ToDrive({
          driveClient: activeDrive,
          mp3Buffer,
          recordingSid: recSid,
          callSid,
          callerPhone,
          dateCreated: rec.date_created,
          rootFolderId
        });

        if (!uploadRes.uploaded || !uploadRes.fileId) {
          throw new Error(uploadRes.error || 'Unconfirmed Google Drive upload');
        }

        backupConfirmed = true;
        driveFileId = uploadRes.fileId;
        recordingDriveUrl = uploadRes.recordingDriveUrl;
        backupSource = 'uploaded_to_drive';
        archivedCount += 1;

        if (callSid) {
          await persistRecordingUrlToFirestore({
            firestore: activeFirestore,
            callSid,
            callerPhone,
            recordingDriveUrl,
            driveFileId,
            fileName: uploadRes.fileName,
            format: 'mp3',
            durationSec,
            source: 'twilio_archive_purge'
          });
        }
      } catch (backupErr) {
        // ZERO-DATA-LOSS GATE: Never DELETE from Twilio if Drive backup failed!
        failedBackupCount += 1;
        logger.error(
          `[Purge SAFETY SKIP] Backup failed for ${recSid} (call ${callSid}) — REFUSING to delete from Twilio: ${backupErr.message}`
        );
        items.push({
          recordingSid: recSid,
          callSid,
          durationSec,
          action: 'skipped_backup_failed',
          deleted: false,
          error: backupErr.message
        });
        continue;
      }
    }

    // Dry-run path for already-archived recordings
    if (!execute) {
      wouldDeleteCount += 1;
      items.push({
        recordingSid: recSid,
        callSid,
        durationSec,
        action: 'dry_run_delete_already_archived',
        alreadyArchived: true,
        driveFileId,
        recordingDriveUrl,
        deleted: false
      });
      continue;
    }

    // Step 2 (Execute ONLY, strictly AFTER confirmed Drive backup): DELETE from Twilio
    if (backupConfirmed && driveFileId) {
      try {
        const delUrl = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Recordings/${encodeURIComponent(recSid)}.json`;
        const delRes = await fetchImpl(delUrl, {
          method: 'DELETE',
          headers: { Authorization: authHeader }
        });

        if (!delRes.ok && delRes.status !== 204) {
          const errText = await delRes.text();
          throw new Error(`Twilio DELETE returned HTTP ${delRes.status}: ${errText.slice(0, 160)}`);
        }

        deletedCount += 1;
        reclaimedSeconds += durationSec;

        if (callSid && activeFirestore && typeof activeFirestore.safeUpsert === 'function') {
          await activeFirestore.safeUpsert('telephony_calls', callSid, {
            recordingDriveUrl,
            recordingDriveFileId: driveFileId,
            twilioRecordingPurgedAt: new Date().toISOString(),
            twilioRecordingSidPurged: recSid,
            twilioStorageFeeUsd: 0,
            isDeleted: false
          });
        }

        items.push({
          recordingSid: recSid,
          callSid,
          durationSec,
          action: backupSource === 'existing_drive' ? 'deleted_already_archived' : 'archived_and_deleted',
          backupSource,
          driveFileId,
          recordingDriveUrl,
          deleted: true
        });
      } catch (delErr) {
        failedDeleteCount += 1;
        logger.error(`[Purge DELETE Error] ${recSid}: ${delErr.message}`);
        items.push({
          recordingSid: recSid,
          callSid,
          durationSec,
          action: 'delete_failed_backup_safe',
          backupSource,
          driveFileId,
          recordingDriveUrl,
          deleted: false,
          error: delErr.message
        });
      }
    }
  }

  const totalStoredMinutes = Math.round((totalStoredSeconds / 60) * 100) / 100;
  const reclaimedMinutes = Math.round((reclaimedSeconds / 60) * 100) / 100;
  const estimatedMonthlyStorageCostUsd =
    Math.round(totalStoredMinutes * TWILIO_STORAGE_USD_PER_MIN_MONTH * 10000) / 10000;
  const estimatedMonthlySavingsUsd =
    Math.round(
      (execute ? reclaimedMinutes : totalStoredMinutes) *
        TWILIO_STORAGE_USD_PER_MIN_MONTH *
        10000
    ) / 10000;

  return {
    mode: execute ? 'execute' : 'dry-run',
    pagesFetched,
    totalScanned: recordings.length,
    totalStoredSeconds,
    totalStoredMinutes,
    estimatedMonthlyStorageCostUsd,
    alreadyArchivedCount,
    archivedCount,
    deletedCount,
    wouldArchiveCount,
    wouldDeleteCount,
    failedBackupCount,
    failedDeleteCount,
    reclaimedMinutes,
    estimatedMonthlySavingsUsd,
    items
  };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.jsonOutput) {
    console.log('========================================================================');
    console.log(`RHIVE ZERO-TAX TWILIO RECORDING PURGE (${cli.execute ? 'LIVE EXECUTE' : 'DRY-RUN MODE'})`);
    console.log('========================================================================');
    if (cli.dryRun) {
      console.log('[Mode] DRY-RUN (default). Zero Drive uploads and zero Twilio DELETE calls will run.');
      console.log('[Mode] Pass --execute to archive unbacked MP3s to Drive and delete from Twilio.');
    }
  }

  const report = await purgeTwilioRecordings({
    execute: cli.execute,
    limit: cli.limit,
    pageSize: cli.pageSize,
    olderThanDays: cli.olderThanDays
  });

  if (cli.jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nPages Fetched:            ${report.pagesFetched}`);
    console.log(`Recordings Scanned:       ${report.totalScanned}`);
    console.log(`Total Stored Audio:       ${report.totalStoredMinutes} min ($${report.estimatedMonthlyStorageCostUsd}/mo Twilio storage)`);
    console.log(`Already in Google Drive:  ${report.alreadyArchivedCount}`);
    if (cli.execute) {
      console.log(`Newly Archived to Drive:  ${report.archivedCount}`);
      console.log(`Purged from Twilio:       ${report.deletedCount}`);
      console.log(`Reclaimed Minutes:        ${report.reclaimedMinutes} min ($${report.estimatedMonthlySavingsUsd}/mo saved)`);
      console.log(`Backup Safety Skips:      ${report.failedBackupCount}`);
      console.log(`Delete Failures:          ${report.failedDeleteCount}`);
    } else {
      console.log(`Would Archive to Drive:   ${report.wouldArchiveCount}`);
      console.log(`Would Purge from Twilio:  ${report.wouldDeleteCount}`);
      console.log(`Projected Monthly Savings: $${report.estimatedMonthlySavingsUsd}/mo ($0.0000/mo post-purge)`);
    }
    console.log('========================================================================');
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[Purge Twilio Recordings Fatal]', err.message);
    process.exit(1);
  });
}

module.exports = {
  parseCliArgs,
  buildTwilioCredentials,
  paginateTwilioRecordings,
  findExistingDriveRecording,
  uploadTwilioMp3ToDrive,
  purgeTwilioRecordings,
  TWILIO_STORAGE_USD_PER_MIN_MONTH
};
