// Board health status cards (Red / Green / Blue) — only for boards running the new firmware.
// Heartbeat = arrival of an uptime frame (even if the value is the same).
function BoardHealthPlugin() {
    const BOARDS = [
        { key: 'red',   title: 'RED BOARD',   color: '#ff4d4d' },
        { key: 'green', title: 'GREEN BOARD', color: '#33cc66' },
        { key: 'blue',  title: 'BLUE BOARD',  color: '#3399ff' }
    ];
    const STALE_MS = 1000;        // ~1 s without an uptime frame = stale
    const UPTIME_MAX = 65535;     // uptime saturates here (18 h 12 min 15 s)

    function formatUptime(s) {
        const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
        const text = `${h} h ${m} min ${sec} s`;
        return s >= UPTIME_MAX ? '≥ ' + text + ' (saturated)' : text;
    }

    // Age of the newest frame of a sensor = age reported by the backend + time since we received it
    function ageOf(datum) {
        return (datum.ageMs || 0) + (Date.now() - datum.receivedAt);
    }

    return function install(openmct) {
        openmct.types.addType('board-health', {
            name: 'Board Health',
            description: 'Uptime, boot count and last reset reason of the Red / Green / Blue boards',
            cssClass: 'icon-telemetry',
            creatable: true
        });

        openmct.objectViews.addProvider({
            key: 'board-health-view',
            name: 'Board Health',
            cssClass: 'icon-telemetry',
            canView: (domainObject) => domainObject.type === 'board-health',
            view: function () {
                const latest = {};            // 'red-uptime' -> last datum
                const unsubscribes = [];
                let timer;

                return {
                    show: function (container) {
                        container.innerHTML = `
                            <div style="display:flex; gap:12px; height:100%; padding:12px; box-sizing:border-box; font-family:sans-serif; color:#ddd;">
                                ${BOARDS.map(b => `
                                <div style="flex:1; background:#1a1a24; border:1px solid #444; border-top:4px solid ${b.color}; border-radius:6px; padding:12px; overflow:auto;">
                                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                                        <span style="font-weight:bold; letter-spacing:1px; font-size:20px;">${b.title}</span>
                                        <span id="status-${b.key}" style="padding:3px 10px; border-radius:3px; font-weight:bold; font-size:16px;"></span>
                                    </div>
                                    <div style="font-size:15px; color:#888;">Uptime</div>
                                    <div id="uptime-${b.key}" style="font-size:32px; margin-bottom:18px;">--</div>
                                    <div style="font-size:15px; color:#888;">Boot count</div>
                                    <div id="boot-${b.key}" style="font-size:32px; margin-bottom:18px;">--</div>
                                    <div style="font-size:15px; color:#888;">Last reset reason</div>
                                    <div id="reset-${b.key}" style="font-size:20px; margin-bottom:18px;">--</div>
                                    <div style="font-size:15px; color:#888;">Previous fault</div>
                                    <div id="fault-${b.key}" style="font-size:20px;">--</div>
                                </div>`).join('')}
                            </div>`;

                        const el = (id) => container.querySelector('#' + id);

                        function render() {
                            const live = window.telemetryLive ? window.telemetryLive() : true;
                            BOARDS.forEach(b => {
                                const up = latest[b.key + '-uptime'];
                                const boot = latest[b.key + '-boot'];
                                const reset = latest[b.key + '-reset'];

                                let status, bg;
                                if (!up) { status = 'NO DATA'; bg = '#555'; }               // never seen (old firmware?)
                                else if (!live) { status = 'UNKNOWN'; bg = '#555'; }        // backend/gateway link down
                                else if (ageOf(up) > STALE_MS) {
                                    status = `STALE ${(ageOf(up) / 1000).toFixed(1)} s`; bg = '#cc7700';
                                } else { status = 'OK'; bg = '#1f8f3a'; }
                                el('status-' + b.key).textContent = status;
                                el('status-' + b.key).style.background = bg;

                                el('uptime-' + b.key).textContent = up ? formatUptime(up.value) : '--';
                                el('boot-' + b.key).textContent = boot ? String(boot.value) : '--';
                                el('reset-' + b.key).textContent = reset ? reset.resetLabel : '--';
                                el('fault-' + b.key).textContent = reset
                                    ? `${reset.faultLabel} (code ${reset.faultCode})` : '--';
                            });
                        }

                        BOARDS.forEach(b => ['uptime', 'boot', 'reset'].forEach(signal => {
                            const key = `${b.key}-${signal}`;
                            openmct.objects.get({ namespace: 'rocket', key }).then(obj => {
                                unsubscribes.push(openmct.telemetry.subscribe(obj, datum => {
                                    latest[key] = datum;
                                }));
                            });
                        }));

                        render();
                        timer = setInterval(render, 250);
                    },
                    destroy: function () {
                        clearInterval(timer);
                        unsubscribes.forEach(u => u());
                    }
                };
            }
        });
    };
}
