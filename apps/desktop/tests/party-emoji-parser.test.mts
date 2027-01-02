import test from 'node:test';
import assert from 'node:assert/strict';
import { PARTY_EMOJI_MAX_SOURCE_BYTES, type PartyEmoji } from '@partyvibe/shared';
import {
  extractEmojiAutocompleteQuery,
  isJumboEmojiMessage,
  parsePartyEmojiText,
  sanitizeEmojiNameFromFile,
  validateEmojiBytesClient,
} from '../src/renderer/src/utils/partyEmojiParser.ts';

const SAMPLE_EMOJIS: PartyEmoji[] = [
  {
    id: 'emj_0123456789abcdef0123',
    spaceId: 'spc_1',
    name: 'party_parrot',
    mimeType: 'image/webp',
    animated: true,
    width: 128,
    height: 128,
    sizeBytes: 12345,
    createdById: 'usr_1',
    createdByHandle: 'max#1234',
    createdAt: 1_700_000_000_000,
  },
  {
    id: 'emj_fedcba9876543210fedc',
    spaceId: 'spc_1',
    name: 'ShipIt',
    mimeType: 'image/webp',
    animated: false,
    width: 64,
    height: 64,
    sizeBytes: 2048,
    createdById: 'usr_2',
    createdByHandle: 'alex#5678',
    createdAt: 1_700_000_000_100,
  },
];

test('parsePartyEmojiText replaces known shortcodes and keeps unknown or deleted names as text', () => {
  const segs = parsePartyEmojiText('Привет :party_parrot: и :unknown_one: и :shipit:!', SAMPLE_EMOJIS);
  assert.deepEqual(
    segs.map((s) => (s.type === 'emoji' ? `emoji:${s.emoji.name}` : `text:${s.text}`)),
    [
      'text:Привет ',
      'emoji:party_parrot',
      'text: и :unknown_one: и ',
      'emoji:ShipIt',
      'text:!',
    ],
  );
});

test('isJumboEmojiMessage detects 1-3 emojis only (custom and standard) and rejects 4+ or mixed text', () => {
  assert.equal(isJumboEmojiMessage(':party_parrot:', SAMPLE_EMOJIS), true);
  assert.equal(isJumboEmojiMessage(':party_parrot: :ShipIt: :party_parrot:', SAMPLE_EMOJIS), true);
  assert.equal(
    isJumboEmojiMessage(':party_parrot: :ShipIt: :party_parrot: :ShipIt:', SAMPLE_EMOJIS),
    false,
  );
  assert.equal(isJumboEmojiMessage('hello :party_parrot:', SAMPLE_EMOJIS), false);
  assert.equal(isJumboEmojiMessage(':deleted_emoji:', SAMPLE_EMOJIS), false);

  const fire = String.fromCodePoint(0x1f525);
  assert.equal(isJumboEmojiMessage(`${fire} ${fire}`, SAMPLE_EMOJIS), true);
  assert.equal(isJumboEmojiMessage(`${fire} :party_parrot:`, SAMPLE_EMOJIS), true);
  assert.equal(isJumboEmojiMessage(`${fire}${fire}${fire}${fire}`, SAMPLE_EMOJIS), false);
});

test('extractEmojiAutocompleteQuery matches :query at start or after whitespace', () => {
  assert.deepEqual(extractEmojiAutocompleteQuery(':par', 4), {
    start: 0,
    end: 4,
    query: 'par',
  });
  assert.deepEqual(extractEmojiAutocompleteQuery('go :sh', 6), {
    start: 3,
    end: 6,
    query: 'sh',
  });
  assert.equal(extractEmojiAutocompleteQuery('http://localhost:3000', 21), null);
  assert.equal(extractEmojiAutocompleteQuery(':', 1), null);
});

test('sanitizeEmojiNameFromFile and validateEmojiBytesClient handle valid and invalid inputs', () => {
  assert.equal(sanitizeEmojiNameFromFile('My Party-Parrot (1).gif'), 'My_Party_Parrot_1');

  const gifHeader = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0]);
  assert.equal(validateEmojiBytesClient(gifHeader, 'parrot.gif', gifHeader.length), null);

  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const svgErr = validateEmojiBytesClient(svgBytes, 'icon.svg', svgBytes.length);
  assert.ok(svgErr && /SVG/i.test(svgErr));

  const bigErr = validateEmojiBytesClient(
    gifHeader,
    'huge.gif',
    PARTY_EMOJI_MAX_SOURCE_BYTES + 1,
  );
  assert.ok(bigErr && /1 МБ/.test(bigErr));

  const badBytes = new TextEncoder().encode('plain text');
  assert.ok(validateEmojiBytesClient(badBytes, 'fake.png', badBytes.length));
});
