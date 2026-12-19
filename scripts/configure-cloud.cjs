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
    const file = path.join(runtime, 'cloud-config.json');
    if (config.provider === 'github' || config.repo) {
      const repo = String(config.repo || '').trim();
      const branch = String(config.branch || 'main').trim() || 'main';
      if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo) || !config.token) throw Error('Incomplete GitHub configuration');
      const protectedValue = safeStorage.encryptString(JSON.stringify({ token: config.token })).toString('base64');
      fs.writeFileSync(file + '.tmp', JSON.stringify({
        provider: 'github',
        repo,
        branch,
        url: `https://github.com/${repo}`,
        protected: protectedValue,
        enabled: true,
      }));
      fs.renameSync(file + '.tmp', file);
      if (JSON.parse(safeStorage.decryptString(Buffer.from(protectedValue, 'base64'))).token !== config.token) throw Error('Credential verification failed');
      console.log(`GitHub auto-sync configured with Windows encryption (${repo}@${branch}).`);
      app.quit();
      return;
    }
    if (!/^https:\/\//.test(config.url) || !config.deviceKey) throw Error('Incomplete configuration');
    const protectedValue = safeStorage.encryptString(JSON.stringify({ serviceToken: config.serviceToken, deviceKey: config.deviceKey })).toString('base64');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ url: config.url, protected: protectedValue, enabled: true }));
    fs.renameSync(file + '.tmp', file);
    if (JSON.parse(safeStorage.decryptString(Buffer.from(protectedValue, 'base64'))).deviceKey !== config.deviceKey) throw Error('Credential verification failed');
    console.log('Cloud auto-sync configured with Windows encryption.');
    app.quit();
  } catch (error) { console.error(error.message); app.exit(1); }
});
