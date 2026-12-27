import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyTerminalKeyEvent,
  type TerminalKeyEventLike,
} from '../src/renderer/src/utils/terminalInput.ts';

function key(overrides: Partial<TerminalKeyEventLike>): TerminalKeyEventLike {
  return {
    type: 'keydown',
    key: '',
    code: '',
    keyCode: 0,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    getModifierState: () => false,
    ...overrides,
  };
}

test('terminal paste shortcuts work across Windows/Linux, macOS and EN/RU keyboard layouts', () => {
  // Windows/Linux Ctrl+V (EN and RU layouts)
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'v', code: 'KeyV', keyCode: 86 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'paste' },
  );
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'м', code: 'KeyV', keyCode: 86 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'paste' },
  );
  // Ctrl+Shift+V
  assert.deepEqual(
    classifyTerminalKeyEvent(
      key({ ctrlKey: true, shiftKey: true, key: 'V', code: 'KeyV', keyCode: 86 }),
      { isMac: false, hasSelection: false },
    ),
    { action: 'paste' },
  );
  // Shift+Insert
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ shiftKey: true, key: 'Insert', code: 'Insert', keyCode: 45 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'paste' },
  );
  // macOS Cmd+V (EN and RU)
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ metaKey: true, key: 'м', code: 'KeyV', keyCode: 86 }), {
      isMac: true,
      hasSelection: false,
    }),
    { action: 'paste' },
  );
  // Read-only spectator terminal does not paste
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'v', code: 'KeyV', keyCode: 86 }), {
      isMac: false,
      hasSelection: false,
      readOnly: true,
    }),
    { action: 'pass' },
  );
});

test('terminal copy copies when text is selected and preserves Ctrl+C SIGINT when nothing is selected', () => {
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'c', code: 'KeyC', keyCode: 67 }), {
      isMac: false,
      hasSelection: true,
    }),
    { action: 'copy' },
  );
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'с', code: 'KeyC', keyCode: 67 }), {
      isMac: false,
      hasSelection: true,
    }),
    { action: 'copy' },
  );
  // No selection -> let xterm send SIGINT (\x03)
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'c', code: 'KeyC', keyCode: 67 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'pass' },
  );
  // Read-only spectator terminal still allows copying selection
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ ctrlKey: true, key: 'c', code: 'KeyC', keyCode: 67 }), {
      isMac: false,
      hasSelection: true,
      readOnly: true,
    }),
    { action: 'copy' },
  );
});

test('terminal forwards # and third-level / layout-specific symbols without dropping them', () => {
  // Windows AltGr producing #
  assert.deepEqual(
    classifyTerminalKeyEvent(
      key({
        ctrlKey: true,
        altKey: true,
        key: '#',
        code: 'Digit3',
        keyCode: 51,
        getModifierState: (m) => m === 'AltGraph',
      }),
      { isMac: false, hasSelection: false },
    ),
    { action: 'input', data: '#' },
  );

  // Windows Ctrl+Alt producing # (without AltGraph flag)
  assert.deepEqual(
    classifyTerminalKeyEvent(
      key({ ctrlKey: true, altKey: true, key: '#', code: 'Digit3', keyCode: 51 }),
      { isMac: false, hasSelection: false },
    ),
    { action: 'input', data: '#' },
  );

  // Windows Ctrl+Alt+C on US layout should not emit literal 'c'
  assert.deepEqual(
    classifyTerminalKeyEvent(
      key({ ctrlKey: true, altKey: true, key: 'c', code: 'KeyC', keyCode: 67 }),
      { isMac: false, hasSelection: false },
    ),
    { action: 'pass' },
  );

  // macOS Option+3 producing # (UK/Russian Mac layouts)
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ altKey: true, key: '#', code: 'Digit3', keyCode: 51 }), {
      isMac: true,
      hasSelection: false,
    }),
    { action: 'input', data: '#' },
  );

  // Printable # with keyCode < 48 (which xterm skips in evaluateKeyboardEvent)
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ shiftKey: true, key: '#', code: 'Digit3', keyCode: 0 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'input', data: '#' },
  );

  // Standard Shift+3 (#) with keyCode 51 passes through to xterm normally
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ shiftKey: true, key: '#', code: 'Digit3', keyCode: 51 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'pass' },
  );

  // IME / dead keys / keyup pass through
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ key: 'Dead', keyCode: 229, isComposing: true }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'pass' },
  );
  assert.deepEqual(
    classifyTerminalKeyEvent(key({ type: 'keyup', ctrlKey: true, key: 'v', code: 'KeyV', keyCode: 86 }), {
      isMac: false,
      hasSelection: false,
    }),
    { action: 'pass' },
  );
});
