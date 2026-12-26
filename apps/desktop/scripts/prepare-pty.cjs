const { chmodSync, existsSync, statSync } = require('node:fs');
const { dirname, join } = require('node:path');

// node-pty 1.1.0 ships Darwin helpers without the executable bit. Fix the
// prebuilds before launching Electron or copying them into a signed bundle.
if (process.platform === 'darwin') {
  const root = dirname(require.resolve('node-pty/package.json'));
  for (const arch of ['arm64', 'x64']) {
    const helper = join(root, 'prebuilds', `darwin-${arch}`, 'spawn-helper');
    if (existsSync(helper) && !(statSync(helper).mode & 0o100)) chmodSync(helper, 0o755);
  }
}
