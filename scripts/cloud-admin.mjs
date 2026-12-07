import { spawn } from 'node:child_process';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
// Keep credentials out of argv, environment, source and terminal echo.
if (!process.stdin.isTTY || !process.stdin.setRawMode) throw Error('A private TTY input is required');
process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
console.log('Ready for cloud JSON on stdin (input is hidden).');
let data = '';
process.stdin.on('data', async function receive(chunk) {
  if (chunk.includes('\u0003')) process.exit(130);
  data += chunk;
  if (!/[\r\n]/.test(data)) return;
  process.stdin.removeListener('data', receive); process.stdin.setRawMode(false); process.stdin.pause();
  try {
    const config = JSON.parse(data.trim()); data = '';
    if (config.action === 'smoke') {
      const { run } = await import('./live-cloud-check.mjs'); const result = await run(config); console.log(JSON.stringify(result));
    } else if (config.action === 'configure') {
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
      const pipeName = '\\\\.\\pipe\\markdown-sticky-setup-' + randomUUID();
      const channel = net.createServer(socket => { channel.close(); socket.end(JSON.stringify(config)); });
      await new Promise((resolve, reject) => { channel.once('error', reject); channel.listen(pipeName, resolve); });
      const child = spawn(path.resolve('node_modules/electron/dist/electron.exe'), [path.resolve('scripts/configure-cloud.cjs'), config.root, pipeName], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr); child.on('exit', () => channel.close());
      await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(Error('Cloud setup failed'))); });
    } else throw Error('Unknown action');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
});
