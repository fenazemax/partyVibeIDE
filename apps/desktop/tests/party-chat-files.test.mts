import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_PARTY_CHAT_ATTACHMENTS,
  MAX_PARTY_CHAT_FILE_BYTES,
} from '@partyvibe/shared';
import {
  computeUploadPercent,
  isPartyChatAttachmentExpired,
  isPartyChatImageAttachment,
  selectPartyChatFiles,
  validatePartyChatFile,
} from '../src/renderer/src/utils/partyChatFiles.ts';

test('validatePartyChatFile rejects 10.1 MiB and empty files and accepts up to 10 MiB', () => {
  const empty = validatePartyChatFile({ name: 'empty.txt', size: 0, type: 'text/plain' });
  assert.equal(empty.ok, false);

  const exactMax = validatePartyChatFile({
    name: 'exact.zip',
    size: MAX_PARTY_CHAT_FILE_BYTES,
    type: 'application/zip',
  });
  assert.equal(exactMax.ok, true);

  const tooBig = validatePartyChatFile({
    name: 'video.zip',
    size: Math.ceil(10.1 * 1024 * 1024),
    type: 'application/zip',
  });
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) {
    assert.match(tooBig.error, /10 МБ/);
    assert.match(tooBig.error, /video\.zip/);
  }
});

test('selectPartyChatFiles enforces max 5 attachments per message and filters invalid files', () => {
  const incoming = [
    { name: 'a.png', size: 1024, type: 'image/png' },
    { name: 'too-big.bin', size: MAX_PARTY_CHAT_FILE_BYTES + 1, type: 'application/octet-stream' },
    { name: 'b.zip', size: 2048, type: 'application/zip' },
    { name: 'c.log', size: 512, type: 'text/plain' },
  ];

  const result = selectPartyChatFiles(MAX_PARTY_CHAT_ATTACHMENTS - 2, incoming);
  assert.deepEqual(
    result.accepted.map((f) => f.name),
    ['a.png', 'b.zip'],
  );
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0]!, /too-big\.bin/);
  assert.match(result.errors[1]!, /Максимум 5/);
});

test('isPartyChatImageAttachment allows only safe raster images and never SVG or HTML', () => {
  assert.equal(isPartyChatImageAttachment({ name: 'a.png', mimeType: 'image/png' }), true);
  assert.equal(isPartyChatImageAttachment({ name: 'b.jpg', mimeType: 'image/jpeg' }), true);
  assert.equal(isPartyChatImageAttachment({ name: 'c.gif', mimeType: 'image/gif' }), true);
  assert.equal(isPartyChatImageAttachment({ name: 'd.webp', mimeType: 'image/webp' }), true);
  assert.equal(
    isPartyChatImageAttachment({ name: 'e.png', mimeType: 'application/octet-stream' }),
    true,
  );

  // SVG, HTML, ZIP, code must never be treated as inline image thumbnails
  assert.equal(isPartyChatImageAttachment({ name: 'x.svg', mimeType: 'image/svg+xml' }), false);
  assert.equal(
    isPartyChatImageAttachment({ name: 'x.svg', mimeType: 'application/octet-stream' }),
    false,
  );
  assert.equal(isPartyChatImageAttachment({ name: 'index.html', mimeType: 'text/html' }), false);
  assert.equal(isPartyChatImageAttachment({ name: 'app.zip', mimeType: 'application/zip' }), false);
});

test('isPartyChatAttachmentExpired and computeUploadPercent behave accurately', () => {
  assert.equal(isPartyChatAttachmentExpired({ expired: true, expiresAt: Date.now() + 10_000 }), true);
  assert.equal(isPartyChatAttachmentExpired({ expired: false, expiresAt: 1000 }, 999), false);
  assert.equal(isPartyChatAttachmentExpired({ expired: false, expiresAt: 1000 }, 1000), true);

  assert.equal(computeUploadPercent(0, 1000), 0);
  assert.equal(computeUploadPercent(500, 1000), 50);
  assert.equal(computeUploadPercent(1200, 1000), 100);
  assert.equal(computeUploadPercent(10, 0), 0);
});
