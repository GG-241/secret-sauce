// Guards the settings that stop other programs from running code inside the Mac app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { build } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const entitlements = readFileSync(join(root, build.mac.entitlements), 'utf8');

test('Electron developer entry points are switched off and the app code is verified', () => {
  assert.deepEqual(build.electronFuses, {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    grantFileProtocolExtraPrivileges: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    resetAdHocDarwinSignature: true,
  });
  assert.equal(build.asar, true);
  assert.notEqual(build.disableAsarIntegrity, true);
});

test('the hardened runtime allows only just-in-time compilation', () => {
  assert.equal(build.mac.hardenedRuntime, true);
  assert.equal(build.mac.entitlementsInherit, build.mac.entitlements);
  const keys = [...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]);
  assert.deepEqual(keys, ['com.apple.security.cs.allow-jit']);
});
