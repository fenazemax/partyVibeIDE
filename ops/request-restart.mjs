// Install a reviewed, root-owned copy beside the updater, outside the repository checkout.
// Exit 0 prints the relay PID and request ID for one immediate stop.
// Exit 75 means deferred. Any other result is a failure.
import { createConnection } from 'node:net';

const revision = process.argv[2] ?? '';
if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected one full release revision');
const requestId = process.argv[3];
if (requestId !== undefined && !/^[a-f0-9-]{36}$/.test(requestId)) throw new Error('Invalid restart ID');
const path = process.env.PARTYVIBE_UPDATE_SOCKET || '/run/partyvibe/update.sock';
const socket = createConnection({ path });
process.exitCode = 1;
let response = '';
socket.setTimeout(requestId ? 3000 : 65_000, () => socket.destroy(new Error('Relay vote timed out')));
socket.on('connect', () => socket.write(requestId ? `stop ${revision} ${requestId}\n` : `${revision}\n`));
socket.on('data', (chunk) => {
  response += chunk.toString('utf8');
  if (response.length > 80) socket.destroy(new Error('Invalid relay response'));
});
socket.on('error', () => {
  console.error('Unable to obtain relay restart approval');
  process.exitCode = 1;
});
socket.on('end', () => {
  if (requestId) {
    if (response === 'stopping\n') process.exitCode = 0;
    else console.error('Restart approval expired or rejected');
    return;
  }
  const grant = /^approved ([1-9]\d{0,9}) (\d{13}) ([a-f0-9-]{36})\n$/.exec(response);
  const remaining = Number(grant?.[2]) - Date.now();
  if (grant && remaining >= 2000 && remaining <= 10_000) {
    console.log(`${grant[1]} ${grant[3]}`);
    process.exitCode = 0;
  } else if (response === 'deferred\n') process.exitCode = 75;
  else console.error('Invalid relay response');
});
