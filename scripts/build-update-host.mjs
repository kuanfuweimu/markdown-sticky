import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
mkdirSync('dist', { recursive: true });
execFileSync(compiler, [
  '/nologo', '/target:winexe', '/optimize+', '/out:' + path.resolve('dist', 'MulaNotes.Update.exe'), path.resolve('scripts', 'UpdateHost.cs')
], { windowsHide: true, stdio: 'inherit' });
