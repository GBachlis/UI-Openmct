// Start / Stop / Restart buttons for the backend and go2rtc, in the Open MCT top bar.
// Talks to server.js (run with `node server.js` instead of `npx serve .`).
function ProcessControlPlugin() {
    const PROGRAMS = [
        { key: 'backend', label: 'Backend' },
        { key: 'cameras', label: 'Cameras' }
    ];
    const COLORS = { running: '#33cc66', stopped: '#888888', stopping: '#ffaa00', crashed: '#ff4d4d' };

    function duration(ms) {
        const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60);
        if (h) return `${h}h ${m % 60}m`;
        if (m) return `${m}m`;
        return `${s}s`;
    }

    return function install(openmct) {
        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex; gap:14px; align-items:center; font-size:12px; color:#ccc; white-space:nowrap;';

        const btnCss = 'padding:1px 8px; margin-left:4px; border:1px solid #555; border-radius:3px; ' +
                       'background:#2a2a2a; color:#ddd; cursor:pointer; font-size:11px;';

        const parts = {};
        PROGRAMS.forEach(p => {
            const box = document.createElement('span');
            box.innerHTML = `
                <span class="dot" style="display:inline-block; width:9px; height:9px; border-radius:50%; margin-right:5px;"></span>
                <b>${p.label}:</b> <span class="status">--</span>
                <button class="start" style="${btnCss}">Start</button>
                <button class="restart" style="${btnCss}">Restart</button>
                <button class="stop" style="${btnCss}">Stop</button>`;
            bar.appendChild(box);
            parts[p.key] = {
                dot: box.querySelector('.dot'), status: box.querySelector('.status'),
                start: box.querySelector('.start'), restart: box.querySelector('.restart'), stop: box.querySelector('.stop')
            };

            const send = (action) => fetch(`/api/procs/${p.key}/${action}`, { method: 'POST' }).then(refresh);
            parts[p.key].start.onclick = () => send('start');
            parts[p.key].restart.onclick = () => {
                if (confirm(`Restart ${p.label}?`)) send('restart');
            };
            parts[p.key].stop.onclick = () => {
                if (confirm(`Stop ${p.label}?`)) send('stop');
            };
        });

        function show(data) {
            PROGRAMS.forEach(p => {
                const ui = parts[p.key];
                if (!data) {                                   // server.js is not running
                    ui.dot.style.background = '#555';
                    ui.status.textContent = 'n/a';
                    ui.status.title = 'Start the UI with "node server.js" to control it from here';
                    [ui.start, ui.restart, ui.stop].forEach(b => b.style.display = 'none');
                    return;
                }
                const s = data.procs[p.key];
                const age = s.since ? duration(data.now - s.since) : '';
                let text = s.status.toUpperCase();
                if (s.status === 'running') text += ` (${age})`;
                if (s.status === 'crashed') text += ` (exit ${s.exitCode})`;
                ui.dot.style.background = COLORS[s.status] || '#555';
                ui.status.textContent = text;
                ui.status.title = '';

                const running = s.status === 'running', stopping = s.status === 'stopping';
                ui.start.style.display = running || stopping ? 'none' : '';
                ui.restart.style.display = running ? '' : 'none';
                ui.stop.style.display = running ? '' : 'none';
                [ui.start, ui.restart, ui.stop].forEach(b => {
                    b.disabled = !data.canControl;
                    b.style.opacity = data.canControl ? '1' : '0.4';
                    b.title = data.canControl ? '' : 'Only from the ground station laptop';
                });
            });
        }

        function refresh() {
            return fetch('/api/procs', { cache: 'no-store' })
                .then(r => r.ok ? r.json() : null)
                .then(show)
                .catch(() => show(null));
        }

        openmct.indicators.add({ key: 'process-control', element: bar, priority: openmct.priority.HIGH });
        refresh();
        setInterval(refresh, 1000);
    };
}
