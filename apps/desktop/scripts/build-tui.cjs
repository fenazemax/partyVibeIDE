const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');

// Stage only the host binary, outside the ASAR, for both dev and native CI.
const crate = join(__dirname, '../../tui');
const output = join(__dirname, '../out/tui');
const release = process.argv.includes('--release');
const binary = process.platform === 'win32' ? 'partyvibe-tui.exe' : 'partyvibe-tui';
execFileSync('cargo', ['build', '--locked', '--target-dir', 'target', ...(release ? ['--release'] : [])], {
  cwd: crate, stdio: 'inherit',
});
mkdirSync(output, { recursive: true });
copyFileSync(join(crate, 'target', release ? 'release' : 'debug', binary), join(output, binary));
