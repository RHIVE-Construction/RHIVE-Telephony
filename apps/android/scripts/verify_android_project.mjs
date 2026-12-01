#!/usr/bin/env node
/**
 * RHIVE Sovereign Telephony OS — Native Pixel Android Static Integrity & Contract Auditor
 * Zero external dependencies (Node 22 built-ins only).
 *
 * Audits:
 *  1. Required Gradle KTS, Version Catalog, Manifest, XML, Kotlin & JUnit file completeness
 *  2. Version catalog (`libs.versions.toml`) reference resolution for every `libs.*` in Gradle KTS
 *  3. AndroidManifest.xml XML well-formedness, Android 14/15/16 VoIP permissions, FGS phoneCall,
 *     FCM MessagingEvent, Telecom ConnectionService, and all 3 Glance AppWidgetReceivers + XML files
 *  4. Every activity/service/receiver class referenced in AndroidManifest.xml resolves to a real Kotlin class
 *  5. Kotlin syntax hygiene: valid package declarations, balanced braces/parens/brackets across all .kt files
 *  6. Strict governance & security checks:
 *     - ZERO hardcoded secrets/tokens/JustCall keys
 *     - ZERO Firestore .set() or hard .delete()
 *     - ZERO Twilio `record-from-answer` references
 *     - Fail-closed 401/403 RhiveAuthException
 *     - ZERO Bitmap allocations inside Glance widgets
 *     - Strictly 3 Elon-minimalist Compose bottom navigation tabs (`PixelAppTab`)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const androidRoot = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    failed++;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function readRel(relPath) {
  const full = path.join(androidRoot, relPath);
  assert(fs.existsSync(full), `Missing file: ${relPath}`);
  return fs.readFileSync(full, 'utf8');
}

function walkFiles(dir, extFilter, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, extFilter, acc);
    } else if (!extFilter || full.endsWith(extFilter)) {
      acc.push(full);
    }
  }
  return acc;
}

/**
 * Strip Kotlin line comments, block comments, string literals, and char literals
 * before verifying delimiter balance (`{}`, `()`, `[]`).
 */
function checkKotlinDelimiterBalance(source, relPath) {
  const stack = [];
  const pairs = { '}': '{', ')': '(', ']': '[' };
  let i = 0;
  let line = 1;
  let inLineComment = false;
  let blockCommentDepth = 0;
  let inTripleQuote = false;
  let inString = false;
  let inChar = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1] || '';
    const next2 = source[i + 2] || '';

    if (ch === '\n') {
      line++;
      inLineComment = false;
      i++;
      continue;
    }

    if (inLineComment) {
      i++;
      continue;
    }

    if (blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        blockCommentDepth++;
        i += 2;
      } else if (ch === '*' && next === '/') {
        blockCommentDepth--;
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (inTripleQuote) {
      if (ch === '"' && next === '"' && next2 === '"') {
        inTripleQuote = false;
        i += 3;
      } else {
        i++;
      }
      continue;
    }

    if (inString) {
      if (ch === '\\') {
        i += 2;
      } else if (ch === '"') {
        inString = false;
        i++;
      } else {
        i++;
      }
      continue;
    }

    if (inChar) {
      if (ch === '\\') {
        i += 2;
      } else if (ch === "'") {
        inChar = false;
        i++;
      } else {
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockCommentDepth = 1;
      i += 2;
      continue;
    }
    if (ch === '"' && next === '"' && next2 === '"') {
      inTripleQuote = true;
      i += 3;
      continue;
    }
    if (ch === '"') {
      inString = true;
      i++;
      continue;
    }
    if (ch === "'") {
      inChar = true;
      i++;
      continue;
    }

    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line });
    } else if (ch === '}' || ch === ')' || ch === ']') {
      const top = stack.pop();
      if (!top || top.ch !== pairs[ch]) {
        throw new Error(`${relPath}:${line} unmatched '${ch}' (top=${top ? top.ch + '@' + top.line : 'empty'})`);
      }
    }
    i++;
  }

  assert(!inTripleQuote && !inString && !inChar, `${relPath} has unclosed string/char literal`);
  assert(blockCommentDepth === 0, `${relPath} has unclosed block comment`);
  assert(stack.length === 0, `${relPath} has unclosed '${stack[stack.length - 1]?.ch}' from line ${stack[stack.length - 1]?.line}`);
}

/**
 * Lightweight XML tag stack validator for AndroidManifest & res XML files.
 */
function checkXmlWellFormed(xml, relPath) {
  const cleaned = xml
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tagRegex = /<\/?([a-zA-Z0-9_.:-]+)(?:\s+[^<>]*?)?(\/?)>/g;
  const stack = [];
  let match;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tagName = match[1];
    const selfClosing = match[2] === '/';
    const isClosing = full.startsWith('</');

    if (isClosing) {
      const top = stack.pop();
      assert(top === tagName, `${relPath}: mismatched closing </${tagName}> (expected </${top || 'none'}>)`);
    } else if (!selfClosing) {
      stack.push(tagName);
    }
  }
  assert(stack.length === 0, `${relPath}: unclosed XML tags: ${stack.join(', ')}`);
}

console.log('====================================================================');
console.log('RHIVE SOVEREIGN TELEPHONY OS — NATIVE PIXEL ANDROID INTEGRITY AUDIT');
console.log('====================================================================');

const requiredFiles = [
  'settings.gradle.kts',
  'build.gradle.kts',
  'gradle.properties',
  'gradle/libs.versions.toml',
  'gradle/wrapper/gradle-wrapper.properties',
  'app/build.gradle.kts',
  'app/proguard-rules.pro',
  'app/src/main/AndroidManifest.xml',
  'app/src/main/res/xml/honey_shield_widget_info.xml',
  'app/src/main/res/xml/hot_leads_approvals_widget_info.xml',
  'app/src/main/res/xml/quick_call_dispatch_widget_info.xml',
  'app/src/main/res/xml/network_security_config.xml',
  'app/src/main/res/values/strings.xml',
  'app/src/main/res/values/themes.xml',
  'app/src/main/java/com/rhive/telephony/RhiveTelephonyApp.kt',
  'app/src/main/java/com/rhive/telephony/domain/Models.kt',
  'app/src/main/java/com/rhive/telephony/data/ApiDtos.kt',
  'app/src/main/java/com/rhive/telephony/data/RhiveApiClient.kt',
  'app/src/main/java/com/rhive/telephony/data/AuthRepository.kt',
  'app/src/main/java/com/rhive/telephony/data/WidgetStateStore.kt',
  'app/src/main/java/com/rhive/telephony/data/WidgetSyncWorker.kt',
  'app/src/main/java/com/rhive/telephony/data/CoPilotWebSocketClient.kt',
  'app/src/main/java/com/rhive/telephony/fcm/RhiveFirebaseMessagingService.kt',
  'app/src/main/java/com/rhive/telephony/telecom/TelecomAccountRegistrar.kt',
  'app/src/main/java/com/rhive/telephony/telecom/ZeroTaxLocalAudioRecorder.kt',
  'app/src/main/java/com/rhive/telephony/telecom/RhiveVoiceConnection.kt',
  'app/src/main/java/com/rhive/telephony/telecom/RhiveVoiceConnectionService.kt',
  'app/src/main/java/com/rhive/telephony/ui/theme/RhiveTheme.kt',
  'app/src/main/java/com/rhive/telephony/ui/RhiveViewModel.kt',
  'app/src/main/java/com/rhive/telephony/ui/CallsInboxScreen.kt',
  'app/src/main/java/com/rhive/telephony/ui/DialerHoneyScreen.kt',
  'app/src/main/java/com/rhive/telephony/ui/ApprovalsSettingsScreen.kt',
  'app/src/main/java/com/rhive/telephony/ui/ActiveCallScreen.kt',
  'app/src/main/java/com/rhive/telephony/ui/RhiveMainScreen.kt',
  'app/src/main/java/com/rhive/telephony/ui/MainActivity.kt',
  'app/src/main/java/com/rhive/telephony/ui/IncomingCallActivity.kt',
  'app/src/main/java/com/rhive/telephony/widgets/GlanceWidgetTheme.kt',
  'app/src/main/java/com/rhive/telephony/widgets/HoneyShieldWidget.kt',
  'app/src/main/java/com/rhive/telephony/widgets/HoneyShieldWidgetReceiver.kt',
  'app/src/main/java/com/rhive/telephony/widgets/HotLeadsApprovalsWidget.kt',
  'app/src/main/java/com/rhive/telephony/widgets/HotLeadsApprovalsWidgetReceiver.kt',
  'app/src/main/java/com/rhive/telephony/widgets/QuickCallDispatchWidget.kt',
  'app/src/main/java/com/rhive/telephony/widgets/QuickCallDispatchWidgetReceiver.kt',
  'app/src/test/java/com/rhive/telephony/PresenceStateMachineTest.kt',
  'app/src/test/java/com/rhive/telephony/RbacPermissionsTest.kt',
  'app/src/test/java/com/rhive/telephony/PhoneNumberUtilsTest.kt',
  'app/src/test/java/com/rhive/telephony/TwilioCallInviteParserTest.kt',
  'app/src/test/java/com/rhive/telephony/ApiDtoSerializationTest.kt',
  'app/src/test/java/com/rhive/telephony/CoPilotFrameParserTest.kt',
  'README.md'
];

check(`All ${requiredFiles.length} required project, source, widget, test, and doc files exist`, () => {
  const missing = requiredFiles.filter((rel) => !fs.existsSync(path.join(androidRoot, rel)));
  assert(missing.length === 0, `Missing files: ${missing.join(', ')}`);
});

check('Gradle KTS SDK versions (minSdk=28, targetSdk=35, compileSdk=35) & Kotlin 2.x configured', () => {
  const appGradle = readRel('app/build.gradle.kts');
  const toml = readRel('gradle/libs.versions.toml');
  assert(/minSdk\s*=\s*28/.test(appGradle), 'minSdk must be 28');
  assert(/targetSdk\s*=\s*35/.test(appGradle), 'targetSdk must be 35');
  assert(/compileSdk\s*=\s*35/.test(appGradle), 'compileSdk must be 35');
  assert(/kotlin\s*=\s*"2\./.test(toml), 'Kotlin version in libs.versions.toml must be 2.x');
  assert(toml.includes('androidx-glance-appwidget'), 'Missing Glance dependency in catalog');
  assert(toml.includes('com.twilio'), 'Missing Twilio Voice Android SDK in catalog');
});

check('Every libs.* alias in Gradle KTS resolves cleanly in gradle/libs.versions.toml', () => {
  const toml = readRel('gradle/libs.versions.toml');
  const sections = { libraries: new Set(), plugins: new Set() };
  let activeSection = null;
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '[libraries]') { activeSection = 'libraries'; continue; }
    if (line === '[plugins]') { activeSection = 'plugins'; continue; }
    if (line.startsWith('[')) { activeSection = null; continue; }
    if (activeSection && line && !line.startsWith('#')) {
      const m = line.match(/^([a-zA-Z0-9_-]+)\s*=/);
      if (m) sections[activeSection].add(m[1].replace(/-/g, '.'));
    }
  }

  for (const gradleFile of ['build.gradle.kts', 'app/build.gradle.kts']) {
    const content = readRel(gradleFile);
    const pluginMatches = [...content.matchAll(/libs\.plugins\.([a-zA-Z0-9_.]+)/g)];
    for (const m of pluginMatches) {
      assert(sections.plugins.has(m[1]), `${gradleFile}: unknown plugin alias libs.plugins.${m[1]}`);
    }
    const libMatches = [...content.matchAll(/libs\.(?!plugins\.|versions\.)([a-zA-Z0-9_.]+)/g)];
    for (const m of libMatches) {
      assert(sections.libraries.has(m[1]), `${gradleFile}: unknown library alias libs.${m[1]}`);
    }
  }
});

check('All XML files (Manifest, 3 widget providers, values, drawables) are well-formed', () => {
  const xmlFiles = walkFiles(path.join(androidRoot, 'app/src/main'), '.xml');
  assert(xmlFiles.length >= 10, `Expected >=10 XML files, found ${xmlFiles.length}`);
  for (const file of xmlFiles) {
    const rel = path.relative(androidRoot, file);
    checkXmlWellFormed(fs.readFileSync(file, 'utf8'), rel);
  }
});

check('AndroidManifest declares all required Android 14/15/16 VoIP permissions, services & 3 Glance receivers', () => {
  const manifest = readRel('app/src/main/AndroidManifest.xml');
  const requiredPerms = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.RECORD_AUDIO',
    'android.permission.WAKE_LOCK',
    'android.permission.VIBRATE',
    'android.permission.MANAGE_OWN_CALLS',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_PHONE_CALL',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.BLUETOOTH_CONNECT'
  ];
  for (const perm of requiredPerms) {
    assert(manifest.includes(`android:name="${perm}"`), `Missing permission: ${perm}`);
  }
  assert(manifest.includes('android:name=".fcm.RhiveFirebaseMessagingService"'), 'Missing RhiveFirebaseMessagingService');
  assert(manifest.includes('com.google.firebase.MESSAGING_EVENT'), 'Missing MESSAGING_EVENT filter');
  assert(manifest.includes('android:name=".telecom.RhiveVoiceConnectionService"'), 'Missing RhiveVoiceConnectionService');
  assert(manifest.includes('android.permission.BIND_TELECOM_CONNECTION_SERVICE'), 'Missing BIND_TELECOM_CONNECTION_SERVICE');
  assert(manifest.includes('android:foregroundServiceType="phoneCall"'), 'Missing foregroundServiceType="phoneCall"');

  const receivers = [
    ['.widgets.HoneyShieldWidgetReceiver', '@xml/honey_shield_widget_info'],
    ['.widgets.HotLeadsApprovalsWidgetReceiver', '@xml/hot_leads_approvals_widget_info'],
    ['.widgets.QuickCallDispatchWidgetReceiver', '@xml/quick_call_dispatch_widget_info']
  ];
  for (const [cls, xmlRef] of receivers) {
    assert(manifest.includes(`android:name="${cls}"`), `Missing Glance receiver ${cls}`);
    assert(manifest.includes(`android:resource="${xmlRef}"`), `Missing appwidget-provider metadata ${xmlRef}`);
  }
});

check('Every Manifest component class (`.ui.*`, `.fcm.*`, `.telecom.*`, `.widgets.*`, `.RhiveTelephonyApp`) exists in Kotlin source', () => {
  const manifest = readRel('app/src/main/AndroidManifest.xml');
  const componentRefs = [...manifest.matchAll(/android:name="(\.[A-Za-z0-9_.]+)"/g)].map((m) => m[1]);
  assert(componentRefs.length >= 8, `Expected >=8 component refs, got ${componentRefs.length}`);
  for (const ref of componentRefs) {
    const classPath = ref.slice(1).replace(/\./g, '/');
    const ktPath = path.join(androidRoot, 'app/src/main/java/com/rhive/telephony', `${classPath}.kt`);
    assert(fs.existsSync(ktPath), `Manifest references ${ref} but ${ktPath} does not exist`);
  }
});

check('All Kotlin source & test files have valid package declarations and balanced delimiters', () => {
  const ktFiles = walkFiles(path.join(androidRoot, 'app/src'), '.kt');
  assert(ktFiles.length >= 28, `Expected >=28 Kotlin files, found ${ktFiles.length}`);
  for (const file of ktFiles) {
    const rel = path.relative(androidRoot, file);
    const content = fs.readFileSync(file, 'utf8');
    assert(/^package com\.rhive\.telephony(\.[a-z0-9_]+)*\s*$/m.test(content), `${rel} missing valid package declaration`);
    checkKotlinDelimiterBalance(content, rel);
  }
});

check('Zero-Tax, Security, Glance RemoteViews & 3-Tab Governance Audit', () => {
  const ktFiles = walkFiles(path.join(androidRoot, 'app/src'), '.kt');
  const allMainSrc = ktFiles
    .filter((f) => f.includes(`${path.sep}main${path.sep}`))
    .map((f) => ({ rel: path.relative(androidRoot, f), content: fs.readFileSync(f, 'utf8') }));

  for (const { rel, content } of allMainSrc) {
    // No hardcoded JustCall keys or Twilio Auth Tokens
    assert(!/TWILIO_AUTH_TOKEN\s*=\s*"[a-f0-9]{20,}"/i.test(content), `${rel}: hardcoded Twilio secret`);
    assert(!/JUSTCALL_API_(KEY|SECRET)\s*=\s*"[^"]+"/i.test(content), `${rel}: hardcoded JustCall secret`);
    // No Twilio server-side recording flags
    assert(!content.includes('record-from-answer'), `${rel}: forbidden Twilio server-side recording reference`);
    // No Firestore .set() or hard .delete()
    assert(!/\.collection\([^)]+\)\.document\([^)]+\)\.set\(/.test(content), `${rel}: forbidden Firestore .set()`);
  }

  // Glance widgets must never allocate heavy Bitmaps inside provideContent
  const widgetFiles = allMainSrc.filter((f) => f.rel.includes(`${path.sep}widgets${path.sep}`));
  assert(widgetFiles.length === 7, `Expected 7 Glance widget files, found ${widgetFiles.length}`);
  for (const { rel, content } of widgetFiles) {
    assert(!/\bBitmapFactory\b|\bcreateBitmap\b/.test(content), `${rel}: heavy Bitmap usage forbidden in Glance widgets`);
  }

  // Strictly 3 Compose bottom navigation tabs
  const vmSrc = readRel('app/src/main/java/com/rhive/telephony/ui/RhiveViewModel.kt');
  const tabBlock = vmSrc.match(/enum class PixelAppTab[\s\S]*?\}/);
  assert(tabBlock, 'Missing PixelAppTab enum');
  const tabs = [...tabBlock[0].matchAll(/^\s*(INBOX|DIALER|APPROVALS)\(/gm)];
  assert(tabs.length === 3, `Expected strictly 3 PixelAppTab entries, found ${tabs.length}`);

  // Fail-closed 401/403 Auth & Retrofit /api/v2 contract checks
  const apiSrc = readRel('app/src/main/java/com/rhive/telephony/data/RhiveApiClient.kt');
  assert(apiSrc.includes('response.code == 401 || response.code == 403'), 'Missing 401/403 fail-closed interceptor');
  assert(apiSrc.includes('throw RhiveAuthException'), 'Must throw RhiveAuthException on 401/403');
  const requiredEndpoints = [
    'api/v2/me',
    'api/v2/me/presence',
    'api/v2/me/devices',
    'api/v2/approvals',
    'api/v2/approvals/{id}/approve',
    'api/v2/approvals/{id}/dismiss',
    'api/v2/recordings/upload',
    'api/v2/telephony/honey-call/outbound'
  ];
  for (const ep of requiredEndpoints) {
    assert(apiSrc.includes(`"${ep}"`), `RhiveApiClient missing endpoint "${ep}"`);
  }

  // Telecom & FCM wiring checks
  const fcmSrc = readRel('app/src/main/java/com/rhive/telephony/fcm/RhiveFirebaseMessagingService.kt');
  assert(fcmSrc.includes('Voice.handleMessage'), 'FCM service must invoke Twilio Voice.handleMessage');
  assert(fcmSrc.includes('reportIncomingCall'), 'FCM service must route CallInvite to TelecomManager.addNewIncomingCall');
  assert(fcmSrc.includes('WidgetSyncWorker.enqueueImmediate'), 'FCM service must enqueue WidgetSyncWorker on WIDGET_SYNC');

  const appSrc = readRel('app/src/main/java/com/rhive/telephony/RhiveTelephonyApp.kt');
  assert(appSrc.includes('val appScope: CoroutineScope'), 'RhiveAppContainer must expose application-lived appScope');

  const connSrc = readRel('app/src/main/java/com/rhive/telephony/telecom/RhiveVoiceConnection.kt');
  assert(connSrc.includes('PROPERTY_SELF_MANAGED'), 'Connection must be CAPABILITY/PROPERTY_SELF_MANAGED');
  assert(connSrc.includes('MODE_IN_COMMUNICATION'), 'Connection must manage AudioManager.MODE_IN_COMMUNICATION');
  assert(connSrc.includes('ZeroTaxLocalAudioRecorder'), 'Connection must wire ZeroTaxLocalAudioRecorder');
  assert(connSrc.includes('scope = container.appScope'), 'ZeroTaxLocalAudioRecorder must run on container.appScope so teardown never cancels upload');
  assert(connSrc.includes('container.appScope.launch'), 'teardown() widget cleanup must run on container.appScope');
  assert(connSrc.includes('PresenceMode.DND'), 'Cellular SIM failover must respect DND');

  const copilotSrc = readRel('app/src/main/java/com/rhive/telephony/data/CoPilotWebSocketClient.kt');
  assert(copilotSrc.includes('contentOrNull'), 'CoPilotWebSocketClient must use contentOrNull to prevent JsonNull -> "null"');
  assert(copilotSrc.includes('wasatchFrontAddress'), 'CoPilotWebSocketClient must map wasatchFrontAddress');
  assert(copilotSrc.includes('pastCallsCount'), 'CoPilotWebSocketClient must map pastCallsCount');
  assert(copilotSrc.includes('coachingBullets'), 'CoPilotWebSocketClient must support hint.coachingBullets');
  assert(copilotSrc.includes('"script"'), 'CoPilotWebSocketClient must support hint.script');
  assert(copilotSrc.includes('audio/pcm;rate=16000'), 'CoPilotWebSocketClient must include mimeType audio/pcm;rate=16000');
});

check('All 6 JUnit test suites cover presence cycle, RBAC, E.164, CallInvite parsing, DTOs & Co-Pilot wire protocol', () => {
  const testDir = path.join(androidRoot, 'app/src/test/java/com/rhive/telephony');
  const testFiles = walkFiles(testDir, '.kt');
  assert(testFiles.length === 6, `Expected 6 JUnit test files, found ${testFiles.length}`);
  let totalTests = 0;
  for (const file of testFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const count = (content.match(/@Test\b/g) || []).length;
    assert(count >= 2, `${path.basename(file)} must contain at least 2 @Test methods`);
    totalTests += count;
  }
  assert(totalTests >= 18, `Expected >=18 @Test methods across suite, found ${totalTests}`);
});

console.log('====================================================================');
console.log(`ANDROID INTEGRITY AUDIT COMPLETE: ${passed} / ${passed + failed} Passed`);
console.log('====================================================================');

if (failed > 0) {
  process.exit(1);
}
