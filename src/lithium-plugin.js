// Lithium batteries 1-3: pack & SYS voltage (V) on one plot, battery current (A) with a zero line.
// Readings are flagged stale by their age, because a failed acquisition can omit a frame.
function LithiumBatteryPlugin() {
    const BATTERIES = [1, 2, 3];
    const WINDOW_MS = 60 * 1000;   // the plots show the last 60 s
    const STALE_MS = 250;          // frames come every 50 ms -> older than 250 ms = stale
    const PACK_COLOR = '#00e5ff', SYS_COLOR = '#ffcc00', CURRENT_COLOR = '#66ff99';

    function sampleTime(d) { return d.receivedAt - (d.ageMs || 0); }
    function ageOf(d) { return (d.ageMs || 0) + (Date.now() - d.receivedAt); }

    // Draws one or more traces against time. opts.zeroLine draws a line at 0.
    function drawChart(canvas, series, opts) {
        canvas.width = canvas.clientWidth;
        canvas.height = canvas.clientHeight;
        const ctx = canvas.getContext('2d');
        const W = canvas.width, H = canvas.height;
        const padL = 48, padR = 10, padT = 22, padB = 18;
        const plotW = W - padL - padR, plotH = H - padT - padB;
        ctx.clearRect(0, 0, W, H);
        if (plotW <= 0 || plotH <= 0) return;

        const now = Date.now();
        const values = series.flatMap(s => s.points.map(p => p.v));
        let min = values.length ? Math.min(...values) : 0;
        let max = values.length ? Math.max(...values) : 1;
        if (opts.zeroLine) { min = Math.min(min, 0); max = Math.max(max, 0); }
        if (min === max) { min -= 1; max += 1; }
        const pad = (max - min) * 0.1; min -= pad; max += pad;

        const xOf = t => padL + plotW * (1 - (now - t) / WINDOW_MS);
        const yOf = v => padT + plotH * (1 - (v - min) / (max - min));

        // grid + labels
        ctx.font = '11px sans-serif';
        ctx.strokeStyle = '#2d2b3b'; ctx.fillStyle = '#7a7a92'; ctx.lineWidth = 1;
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
            const v = max - (max - min) * i / 4, y = yOf(v);
            ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
            ctx.fillText(v.toFixed(2), padL - 5, y);
        }
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        for (let i = 0; i <= 4; i++) {
            const x = padL + plotW * i / 4;
            ctx.fillText(i === 4 ? 'now' : `-${(WINDOW_MS / 1000) * (4 - i) / 4} s`, x, H - padB + 3);
        }

        if (opts.zeroLine) {
            ctx.strokeStyle = '#aaaaaa'; ctx.setLineDash([4, 4]);
            ctx.beginPath(); ctx.moveTo(padL, yOf(0)); ctx.lineTo(W - padR, yOf(0)); ctx.stroke();
            ctx.setLineDash([]);
        }

        // traces
        ctx.save();
        ctx.beginPath(); ctx.rect(padL, padT, plotW, plotH); ctx.clip();
        series.forEach(s => {
            ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.beginPath();
            s.points.forEach((p, i) => {
                // a gap (missing frames) breaks the line instead of drawing a straight line over it
                const gap = i && p.t - s.points[i - 1].t > STALE_MS;
                if (i === 0 || gap) ctx.moveTo(xOf(p.t), yOf(p.v)); else ctx.lineTo(xOf(p.t), yOf(p.v));
            });
            ctx.stroke();
        });
        ctx.restore();

        // title / legend
        ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = 'bold 12px sans-serif';
        let x = padL;
        series.forEach(s => {
            ctx.fillStyle = s.color; ctx.fillText('■ ' + s.label, x, 3);
            x += ctx.measureText('■ ' + s.label).width + 16;
        });
    }

    return function install(openmct) {
        openmct.types.addType('lithium-batteries', {
            name: 'Lithium Batteries',
            description: 'Pack / SYS voltage and battery current of Lithium 1-3',
            cssClass: 'icon-plot-resource',
            creatable: true
        });

        openmct.objectViews.addProvider({
            key: 'lithium-batteries-view',
            name: 'Lithium Batteries',
            cssClass: 'icon-plot-resource',
            canView: (domainObject) => domainObject.type === 'lithium-batteries',
            view: function () {
                const points = {};     // 'li1-vpack' -> [{t, v}]
                const latest = {};     // 'li1-vpack' -> last datum
                const lastSeq = {};    // ignore repeated copies of the same frame
                const unsubscribes = [];
                let timer;

                function add(key, d) {
                    if (d.seq !== undefined && d.seq === lastSeq[key]) return;   // same frame again
                    lastSeq[key] = d.seq;
                    latest[key] = d;
                    const arr = points[key] || (points[key] = []);
                    arr.push({ t: sampleTime(d), v: d.value });
                    while (arr.length && Date.now() - arr[0].t > WINDOW_MS) arr.shift();
                }

                return {
                    show: function (container) {
                        container.innerHTML = `
                            <div style="display:flex; flex-direction:column; gap:10px; height:100%; padding:10px; box-sizing:border-box; font-family:sans-serif; color:#ddd; overflow:auto;">
                                ${BATTERIES.map(n => `
                                <div style="flex:1; min-height:180px; display:flex; flex-direction:column; background:#1a1a24; border:1px solid #444; border-radius:6px; padding:8px;">
                                    <div style="display:flex; gap:18px; align-items:baseline; margin-bottom:6px;">
                                        <span style="font-weight:bold; letter-spacing:1px;">LITHIUM ${n}</span>
                                        <span id="li${n}-vpack-val"></span>
                                        <span id="li${n}-vsys-val"></span>
                                        <span id="li${n}-ibat-val"></span>
                                    </div>
                                    <div style="flex:1; display:flex; gap:8px; min-height:0;">
                                        <canvas id="li${n}-vchart" style="flex:1; min-width:0; height:100%;"></canvas>
                                        <canvas id="li${n}-ichart" style="flex:1; min-width:0; height:100%;"></canvas>
                                    </div>
                                </div>`).join('')}
                            </div>`;

                        const el = (id) => container.querySelector('#' + id);

                        function valueText(key, label, unit) {
                            const d = latest[key];
                            if (!d) return { text: `${label}: --`, color: '#777' };
                            const age = ageOf(d);
                            let text = `${label}: ${d.value.toFixed(3)} ${unit}`;
                            if (key.endsWith('ibat')) text += d.value > 0 ? ' (charging)' : d.value < 0 ? ' (discharging)' : '';
                            if (age > STALE_MS) return { text: `${text}  STALE ${(age / 1000).toFixed(1)} s`, color: '#ffaa00' };
                            return { text, color: '#ddd' };
                        }

                        function render() {
                            BATTERIES.forEach(n => {
                                [['vpack', 'Pack', 'V'], ['vsys', 'SYS', 'V'], ['ibat', 'Current', 'A']].forEach(([sig, label, unit]) => {
                                    const r = valueText(`li${n}-${sig}`, label, unit);
                                    const e = el(`li${n}-${sig}-val`);
                                    e.textContent = r.text; e.style.color = r.color;
                                });
                                drawChart(el(`li${n}-vchart`), [
                                    { label: 'Pack (V)', color: PACK_COLOR, points: points[`li${n}-vpack`] || [] },
                                    { label: 'SYS (V)', color: SYS_COLOR, points: points[`li${n}-vsys`] || [] }
                                ], {});
                                drawChart(el(`li${n}-ichart`), [
                                    { label: 'Current (A)', color: CURRENT_COLOR, points: points[`li${n}-ibat`] || [] }
                                ], { zeroLine: true });
                            });
                        }

                        BATTERIES.forEach(n => ['vpack', 'ibat', 'vsys'].forEach(sig => {
                            const key = `li${n}-${sig}`;
                            openmct.objects.get({ namespace: 'rocket', key }).then(obj => {
                                // first the history (so the plot is not empty), then live data
                                openmct.telemetry.request(obj, { start: 0, end: Number.MAX_SAFE_INTEGER }).then(past => {
                                    past.forEach(d => add(key, d));
                                    unsubscribes.push(openmct.telemetry.subscribe(obj, d => add(key, d)));
                                });
                            });
                        }));

                        render();
                        timer = setInterval(render, 200);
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
