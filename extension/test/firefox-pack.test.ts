import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packExtension, resolveSigningConfig } from '../firefox-pack.mjs';

function listZipEntries(zipPath: string): string[] {
  const buf = readFileSync(zipPath);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'expected ZIP end-of-central-directory header');
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const total = buf.readUInt16LE(eocd + 10);
  const names: string[] = [];
  let pos = cdOffset;
  for (let i = 0; i < total; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    names.push(buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'));
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

test('resolveSigningConfig validates AMO credentials from env', () => {
  assert.throws(() => resolveSigningConfig({}), /WEB_EXT_API_KEY/);
  assert.throws(() => resolveSigningConfig({ WEB_EXT_API_KEY: 'user:123', WEB_EXT_API_SECRET: '  ' }), /WEB_EXT_API_SECRET/);
  assert.deepEqual(resolveSigningConfig({ WEB_EXT_API_KEY: ' user:123 ', WEB_EXT_API_SECRET: ' sec ' }), {
    apiKey: 'user:123',
    apiSecret: 'sec',
  });
});

test('packExtension builds a zip from dist with manifest.json at archive root and overwrites cleanly', async () => {
  const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8')) as {
    content_scripts: { matches: string[] }[];
  };
  const allMatches = manifest.content_scripts.flatMap((cs) => cs.matches);
  assert.ok(!allMatches.some((m) => m.includes('.amazon.')), `unexpected amazon match in: ${allMatches.join(', ')}`);

  const artifactsDir = mkdtempSync(join(tmpdir(), 'subfix-pack-'));
  try {
    await packExtension({ sourceDir: 'dist', artifactsDir });
    const result = await packExtension({ sourceDir: 'dist', artifactsDir });
    const entries = listZipEntries(result.extensionPath);
    assert.ok(entries.includes('manifest.json'), `expected manifest.json at zip root, got: ${entries.join(', ')}`);
    assert.ok(entries.includes('background.js'));
    assert.ok(entries.includes('content.js'));
  } finally {
    rmSync(artifactsDir, { recursive: true, force: true });
  }
});
