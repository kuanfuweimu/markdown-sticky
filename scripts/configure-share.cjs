// Run with Electron without opening a window. Receives share config over a one-shot named pipe and encrypts via DPAPI.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const runtime = path.resolve(process.argv[2], 'runtime');
fs.mkdirSync(runtime, { recursive: true });
app.setPath('userData', runtime);

const channel = net.connect(process.argv[3]);
let input = '';
channel.setEncoding('utf8');
channel.on('data', chunk => { input += chunk; });
channel.on('error', () => { console.error('Private share setup channel failed'); app.exit(1); });
channel.on('end', async () => {
  try {
    const config = JSON.parse(input);
    input = '';
    await app.whenReady();
    if (!safeStorage.isEncryptionAvailable()) throw Error('Windows encryption unavailable');
    const url = String(config.url || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\//.test(url) || !config.adminKey) throw Error('Incomplete share configuration');
    const protectedValue = safeStorage.encryptString(JSON.stringify({ adminKey: config.adminKey })).toString('base64');
    const file = path.join(runtime, 'share-config.json');
    if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ url, protected: protectedValue }));
    fs.renameSync(file + '.tmp', file);
    if (JSON.parse(safeStorage.decryptString(Buffer.from(protectedValue, 'base64'))).adminKey !== config.adminKey) {
      throw Error('Credential verification failed');
    }
    console.log('Share server saved with Windows encryption:', url);
    app.quit();
  } catch (error) {
    console.error(error.message);
    app.exit(1);
  }
});
