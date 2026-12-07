// Run with Electron, without creating a window. Windows GUI processes use a one-shot named pipe.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const runtime = path.resolve(process.argv[2], 'runtime');
fs.mkdirSync(runtime, { recursive: true }); app.setPath('userData', runtime);
const channel = net.connect(process.argv[3]);
let input = ''; channel.setEncoding('utf8'); channel.on('data', b => input += b);
channel.on('error', () => { console.error('Private setup channel failed'); app.exit(1); });
channel.on('end', async () => {
  try {
    const config = JSON.parse(input); input = '';
    await app.whenReady();
    if (!safeStorage.isEncryptionAvailable()) throw Error('Windows encryption unavailable');
    if (!/^https:\/\//.test(config.url) || !config.serviceToken || !config.deviceKey) throw Error('Incomplete configuration');
    const protectedValue = safeStorage.encryptString(JSON.stringify({ serviceToken: config.serviceToken, deviceKey: config.deviceKey })).toString('base64');
    const file = path.join(runtime, 'cloud-config.json');
    if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ url: config.url, protected: protectedValue, enabled: false }));
    fs.renameSync(file + '.tmp', file);
    // Verify DPAPI round-trip without printing any secret.
    if (JSON.parse(safeStorage.decryptString(Buffer.from(protectedValue, 'base64'))).deviceKey !== config.deviceKey) throw Error('Credential verification failed');
    console.log('Cloud connection saved with Windows encryption. Sync is disabled until enabled in the app.'); app.quit();
  } catch (error) { console.error(error.message); app.exit(1); }
});
