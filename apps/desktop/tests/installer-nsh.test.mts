import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const INSTALLER_NSH = path.join(ROOT, 'apps', 'desktop', 'resources', 'installer.nsh');

const ALLOWED_NSIS_VARS = new Set([
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  'R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9',
  'INSTDIR', 'OUTDIR', 'EXEDIR', 'EXEFILE', 'EXEPATH',
  'PROGRAMFILES', 'PROGRAMFILES32', 'PROGRAMFILES64',
  'COMMONFILES', 'DESKTOP', 'STARTMENU', 'SMPROGRAMS',
  'LOCALAPPDATA', 'APPDATA', 'TEMP', 'WINDIR', 'SYSDIR',
  'CMDLINE', 'LANGUAGE',
]);

test('apps/desktop/resources/installer.nsh has no unescaped non-NSIS variables that break makensis -WX', () => {
  const source = readFileSync(INSTALLER_NSH, 'utf8');
  const lines = source.split(/\r?\n/);
  const badVars: Array<{ line: number; token: string }> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    // Strip escaped literal $$ sequences and NSIS escape sequences ($\r, $\n, $\t, $\")
    const stripped = line.replace(/\$\$/g, '').replace(/\$\\[rnt"']/g, '');
    for (const match of stripped.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*|[0-9])/g)) {
      const name = match[1]!;
      if (!ALLOWED_NSIS_VARS.has(name)) {
        badVars.push({ line: i + 1, token: `$${name}` });
      }
    }
  }

  assert.deepEqual(
    badVars,
    [],
    `Found unescaped non-NSIS variables in installer.nsh (escape PowerShell variables as $$var): ${JSON.stringify(badVars)}`,
  );
});
