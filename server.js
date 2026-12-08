// Ground Station launcher
// - Serves the UI (replaces `npx serve .`)
// - Starts / stops the backend (ground_station) and go2rtc on request from the UI
//
// Run from the repository root:   node server.js        (optional: PORT=3000)
// Ctrl+C stops the server together with everything it started.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const STOP_TIMEOUT_MS = 4000;   // after this, a process that ignores Ctrl+C is killed

// The programs the UI can control
const PROCS = {
    backend: { cmd: './ground_station', args: [], cwd: path.join(ROOT, 'backend') },
    cameras: { cmd: './go2rtc_linux_amd64', args: ['-config', 'go2rtc.yaml'], cwd: ROOT }
};

// Runtime state of each program
const state = {};
for (const name of Object.keys(PROCS)) {
    state[name] = { child: null, status: 'stopped', since: null, exitCode: null };
}

function start(name) {
    const s = state[name];
    if (s.child) return;                          // already running
    const p = PROCS[name];
    console.log(`[server] starting ${name}: ${p.cmd} ${p.args.join(' ')}`);
    const child = spawn(p.cmd, p.args, { cwd: p.cwd, stdio: 'inherit' });   // output goes to this terminal
    s.child = child;
    s.status = 'running';
    s.since = Date.now();
    s.exitCode = null;

    child.on('error', (err) => {                  // e.g. file not found / not executable
        console.error(`[server] ${name}: ${err.message}`);
        s.child = null;
        s.status = 'crashed';
        s.exitCode = err.code;
        s.since = Date.now();
    });

    child.on('exit', (code, signal) => {
        console.log(`[server] ${name} exited (code ${code}, signal ${signal})`);
        const wasStopping = s.status === 'stopping';
        s.child = null;
        s.status = wasStopping || code === 0 ? 'stopped' : 'crashed';
        s.exitCode = signal || code;
        s.since = Date.now();
        if (s.onExit) { const cb = s.onExit; s.onExit = null; cb(); }
    });
}

function stop(name, callback) {
    const s = state[name];
    if (!s.child) { if (callback) callback(); return; }
    s.status = 'stopping';
    s.onExit = callback || null;
    s.child.kill('SIGINT');                       // same as Ctrl+C: lets it close files cleanly
    const child = s.child;
    setTimeout(() => { if (s.child === child) child.kill('SIGKILL'); }, STOP_TIMEOUT_MS);
}

function restart(name) {
    stop(name, () => start(name));
}

const ALLOW_REMOTE_CONTROL = true;   // true = τα κουμπιά δουλεύουν από κάθε υπολογιστή του δικτύου
// Only the ground station laptop itself may press the buttons without the line above
function isLocal(req) {
    if (ALLOW_REMOTE_CONTROL) return true;
    const addr = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (addr === '127.0.0.1' || addr === '::1') return true;
    const own = Object.values(os.networkInterfaces()).flat().map(i => i.address);
    return own.includes(addr);
}

function sendJson(res, code, body) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json'
};

function serveFile(req, res) {
    let urlPath = decodeURIComponent(req.url.split('?')[0]);
    if (urlPath.endsWith('/')) urlPath += 'index.html';
    const file = path.normalize(path.join(ROOT, urlPath));
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }

    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, {
            'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'Cache-Control': 'no-cache'
        });
        res.end(data);
    });
}

const server = http.createServer((req, res) => {
    // GET /api/procs -> status of every program
    if (req.url === '/api/procs' && req.method === 'GET') {
        const out = {};
        for (const [name, s] of Object.entries(state)) {
            out[name] = { status: s.status, since: s.since, exitCode: s.exitCode };
        }
        return sendJson(res, 200, { procs: out, canControl: isLocal(req), now: Date.now() });
    }

    // POST /api/procs/<name>/<start|stop|restart>
    const m = req.url.match(/^\/api\/procs\/(\w+)\/(start|stop|restart)$/);
    if (m && req.method === 'POST') {
        const [, name, action] = m;
        if (!PROCS[name]) return sendJson(res, 404, { error: 'unknown program' });
        if (!isLocal(req)) return sendJson(res, 403, { error: 'only from the ground station laptop' });
        console.log(`[server] ${action} ${name} (requested from the UI)`);
        if (action === 'start') start(name);
        if (action === 'stop') stop(name);
        if (action === 'restart') restart(name);
        return sendJson(res, 200, { ok: true });
    }

    serveFile(req, res);
});

server.listen(PORT, () => {
    console.log(`[server] UI on http://localhost:${PORT}  (other machines: http://<laptop IP>:${PORT})`);
});

// Ctrl+C: stop everything we started, then exit
let shuttingDown = false;
function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[server] shutting down...');
    const names = Object.keys(state).filter(n => state[n].child);
    let pending = names.length;
    if (!pending) process.exit(0);
    names.forEach(n => stop(n, () => { if (--pending === 0) process.exit(0); }));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
