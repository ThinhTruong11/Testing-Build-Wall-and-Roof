// Turns a DXF into an AutoCAD 2018 DWG with the AutoCAD on this computer. A browser cannot write DWG by itself,
// so the app sends the lines here, to its own small server, which runs AutoCAD without its window.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MOST = 64 * 1024 * 1024;
const TIME = 90_000;

/** The newest AutoCAD that can write the 2018 format, or null. */
function findAutoCad() {
  const home = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Autodesk');
  if (process.platform !== 'win32' || !existsSync(home)) return null;
  return readdirSync(home)
    .map((name) => ({ year: Number(/^AutoCAD (?:LT )?(20\d\d)$/.exec(name)?.[1]), exe: join(home, name, 'accoreconsole.exe') }))
    .filter((a) => a.year >= 2018 && existsSync(a.exe))
    .sort((a, b) => b.year - a.year)[0]?.exe ?? null;
}

async function toDwg(exe, dxf) {
  const folder = await mkdtemp(join(tmpdir(), 'wall-and-roof-'));
  try {
    const [from, script, to] = ['in.dxf', 'run.scr', 'out.dwg'].map((f) => join(folder, f));
    await writeFile(from, dxf);
    // units in mm, zoom to everything, save as 2018
    await writeFile(script, ['_.INSUNITS', '4', '_.ZOOM', '_E', '_.SAVEAS', '2018', `"${to}"`, '_.QUIT', '_Y', ''].join('\r\n'));
    await new Promise((done, fail) => {
      const run = spawn(exe, ['/i', from, '/s', script, '/l', 'en-US'], { cwd: folder, windowsHide: true, stdio: 'ignore', timeout: TIME });
      run.on('error', fail);
      run.on('exit', done);
    });
    return await readFile(to);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

async function body(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MOST) throw new Error('too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Only the app itself, open on this computer, may use this. */
function fromApp(req) {
  const host = req.headers.host ?? '';
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return false;
  return req.method === 'GET' || (req.headers.origin === `http://${host}` && req.headers['content-type'] === 'application/dxf');
}

async function answer(req, res) {
  const say = (code, type, data) => {
    res.statusCode = code;
    res.setHeader('Content-Type', type);
    res.end(data);
  };
  if (!fromApp(req)) return say(403, 'text/plain', 'Not allowed');
  const exe = findAutoCad();
  if (req.method === 'GET') return say(200, 'application/json', JSON.stringify({ dwg: !!exe }));
  if (req.method !== 'POST' || !exe) return say(404, 'text/plain', 'AutoCAD 2018 or later was not found');
  try {
    say(200, 'application/acad', await toDwg(exe, await body(req)));
  } catch (e) {
    console.error('DWG export:', e);
    say(500, 'text/plain', 'AutoCAD did not write the file');
  }
}

export default function dwg() {
  const add = (server) => void server.middlewares.use('/api/dwg', answer);
  return { name: 'dwg', configureServer: add, configurePreviewServer: add };
}
