// [17] Γράφημα με πραγματικό άξονα χρόνου. Το παράθυρο χρόνου ορίζεται στο CREATE.
// Το παλιό γράφημα (plot-plugin.js, "Custom Grid Plot") μένει όπως ήταν.
function TimePlotPlugin() {
    return function install(openmct) {
        
        openmct.types.addType('custom-time-plot', {
            name: 'Time Plot (adjustable window)',
            description: 'Γράφημα με πραγματικό άξονα χρόνου και ρυθμιζόμενο παράθυρο.',
            creatable: true,
            cssClass: 'icon-plot-resource',
            form: [
                {
                    key: 'windowSec',
                    name: 'Time window (seconds)',
                    control: 'numberfield',
                    cssClass: 'l-input-sm l-numeric',
                    required: true,
                    property: ['configuration', 'windowSec']
                },
                {
                    key: 'yMinSpanPct',
                    name: 'Min Y-axis span (% of sensor range)',
                    control: 'numberfield',
                    cssClass: 'l-input-sm l-numeric',
                    required: true,
                    property: ['configuration', 'yMinSpanPct']
                }
            ],
            initialize: function (domainObject) {
                domainObject.composition = [];
                domainObject.configuration = { windowSec: 60, yMinSpanPct: 10 };
            }
        });

        openmct.objectViews.addProvider({
            key: 'custom-time-plot-view',
            name: 'Time Plot',
            cssClass: 'icon-plot-resource',
            canView: function (domainObject) {
                return domainObject.type === 'custom-time-plot';
            },
            view: function (domainObject) {
                let unsubscribe;
                let unit = '';
                let warning = 0;
                function warnColor() {
                    if (warning === 2) return '#ff3333';
                    if (warning === 1) return '#ffaa00';
                    return '#00e5ff';
                }
                let dataHistory = [];              // [16] σημεία { t: ώρα λήψης (ms), v: τιμή }
                const config = domainObject.configuration || {};
                const WINDOW_MS = (Number(config.windowSec) || 60) * 1000;   // [17] από το CREATE (προεπιλογή 60 s)
                const Y_MIN_SPAN = (Number(config.yMinSpanPct) || 0) / 100;  // [17] από το CREATE (προεπιλογή 10%)
                let sensorSpan = 0;                // [16] max - min του αισθητήρα (από το dictionary)

                return {
                    show: function (container) {
                        container.innerHTML = `
                            <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; width: 100%; background: #1a1a24; padding: 10px; box-sizing: border-box;">
                                <div id="plot-title" style="color: #e0e0e0; font-size: 15px; font-weight: bold; margin-bottom: 5px; letter-spacing: 1.5px; text-align: center; width: 100%;">
                                    ${domainObject.name.toUpperCase()}
                                </div>
                                <div style="flex-grow: 1; width: 100%; position: relative;" id="canvas-container">
                                    <canvas style="position: absolute; top: 0; left: 0; width: 100%; height: 100%;"></canvas>
                                </div>
                            </div>
                        `;
                        
                        const canvasContainer = container.querySelector('#canvas-container');
                        const canvas = container.querySelector('canvas');
                        const ctx = canvas.getContext('2d');
                        const titleEl = container.querySelector('#plot-title');
                        
                        function resizeCanvas() {
                            canvas.width = canvasContainer.clientWidth;
                            canvas.height = canvasContainer.clientHeight;
                            drawPlot();
                        }
                        window.addEventListener('resize', resizeCanvas);
                        setTimeout(resizeCanvas, 0); 

                        function drawPlot() {
                            if (canvas.width === 0 || canvas.height === 0) return;
                            const width = canvas.width;
                            const height = canvas.height;

                            ctx.clearRect(0, 0, width, height);

                            const padLeft = 40;   
                            const padBottom = 20; 
                            const padTop = 25;    
                            const padRight = 10;

                            const plotW = width - padLeft - padRight;
                            const plotH = height - padTop - padBottom;

                            // --- AUTO-SCALING ΛΟΓΙΚΗ ΓΙΑ ΤΟΝ ΑΞΟΝΑ Y ---
                            let minVal = 0;
                            let maxVal = 100; // Αρχικές τιμές αν δεν υπάρχουν δεδομένα
                            
                            if (dataHistory.length > 0) {
                                const values = dataHistory.map(p => p.v);   // [16]
                                let trueMin = Math.min(...values);
                                let trueMax = Math.max(...values);
                                
                                if (trueMin === trueMax) {
                                    minVal = trueMin - 5;
                                    maxVal = trueMax + 5;
                                } else {
                                    // Δίνουμε ένα 15% περιθώριο πάνω-κάτω για να φαίνεται ωραία η γραμμή
                                    const padding = (trueMax - trueMin) * 0.15;
                                    minVal = trueMin - padding;
                                    maxVal = trueMax + padding;
                                }
                                // [16] όχι υπερβολικό ζουμ: ο άξονας y δείχνει τουλάχιστον Y_MIN_SPAN του εύρους
                                const minSpan = sensorSpan * Y_MIN_SPAN;
                                if (maxVal - minVal < minSpan) {
                                    const mid = (maxVal + minVal) / 2;
                                    minVal = mid - minSpan / 2;
                                    maxVal = mid + minSpan / 2;
                                }
                            }

                            ctx.strokeStyle = '#2d2b3b'; 
                            ctx.lineWidth = 1;
                            ctx.fillStyle = '#7a7a92'; 
                            ctx.font = '12px sans-serif';

                            const gridRows = 4; 
                            const gridCols = 4; 

                            // --- ΣΧΕΔΙΑΣΗ ΑΞΟΝΑ Y (ΔΥΝΑΜΙΚΕΣ ΤΙΜΕΣ) ---
                            ctx.textAlign = 'right';
                            ctx.textBaseline = 'middle';
                            for(let i = 0; i <= gridRows; i++) { 
                                let y = padTop + (plotH / gridRows) * i;
                                let val = maxVal - ((maxVal - minVal) / gridRows) * i; 
                                
                                ctx.beginPath();
                                ctx.moveTo(padLeft, y);
                                ctx.lineTo(width - padRight, y);
                                ctx.stroke();

                                // Τυπώνει με 1 δεκαδικό αν είναι μικρές τιμές, αλλιώς ακέραιο
                                let label = (maxVal - minVal < 10) ? val.toFixed(1) : Math.round(val);
                                ctx.fillText(label, padLeft - 5, y);
                            }

                            // --- ΣΧΕΔΙΑΣΗ ΑΞΟΝΑ X (UTC ΩΡΑ) ---
                            ctx.textAlign = 'center';
                            ctx.textBaseline = 'top';
                            
                            const now = Date.now();
                            const timeSpan = WINDOW_MS;   // [16]
                            const startTime = now - timeSpan;

                            for(let i = 0; i <= gridCols; i++) { 
                                let x = padLeft + (plotW / gridCols) * i;
                                let timeAtX = startTime + (timeSpan / gridCols) * i;
                                
                                let utcString = new Date(timeAtX).toISOString().substr(11, 8);
                                
                                ctx.beginPath();
                                ctx.moveTo(x, padTop);
                                ctx.lineTo(x, height - padBottom);
                                ctx.stroke();

                                ctx.fillText(utcString, x, height - padBottom + 5);
                            }

                            if (dataHistory.length < 1) return;

                            // --- ΖΩΓΡΑΦΙΣΜΑ ΓΡΑΜΜΗΣ ΔΕΔΟΜΕΝΩΝ ---
                            ctx.save();
                            ctx.beginPath();
                            ctx.rect(padLeft, padTop, plotW, plotH);
                            ctx.clip(); 

                            ctx.beginPath();
                            ctx.strokeStyle = warnColor(); 
                            ctx.lineWidth = 3;
                            ctx.lineJoin = 'round';

                            for (let i = 0; i < dataHistory.length; i++) {
                                const val = dataHistory[i].v;                                  // [16]
                                const x = padLeft + plotW * (1 - (now - dataHistory[i].t) / WINDOW_MS);   // [16] θέση με βάση την ώρα
                                const y = padTop + plotH - ((val - minVal) / (maxVal - minVal)) * plotH;

                                if (i === 0) ctx.moveTo(x, y);
                                else ctx.lineTo(x, y);
                            }
                            ctx.stroke();
                            ctx.restore();
                            
                            const currentVal = dataHistory[dataHistory.length - 1].v;   // [16]
                            ctx.fillStyle = warnColor();
                            ctx.font = 'bold 16px "Lucida Console", Monaco, monospace';
                            ctx.textAlign = 'left';
                            ctx.textBaseline = 'top';
                            ctx.fillText(currentVal.toFixed(1) + ' ' + unit, padLeft, 2); 
                        }

                        function setupTelemetry(telemetryObject) {
                            titleEl.innerText = telemetryObject.name.toUpperCase();
                            dataHistory = []; 
                            
                            const meta = openmct.telemetry.getMetadata(telemetryObject);
                            const vMeta = meta ? meta.valuesForHints(['range'])[0] : null;
                            const valueKey = vMeta ? vMeta.key : 'value'; 
                            unit = (vMeta && vMeta.unit) || '';
                            sensorSpan = (vMeta && vMeta.max !== undefined && vMeta.min !== undefined) ? (vMeta.max - vMeta.min) : 0;   // [16]
                            
                            openmct.telemetry.request(telemetryObject, { start: 0, end: Number.MAX_SAFE_INTEGER }).then(past => {   // [14] όλο το ιστορικό
                                const oldPoints = past.map(d => ({ t: d.receivedAt || Date.now(), v: d[valueKey] }));   // [16]
                                // ιστορικό + ό,τι ήρθε στο μεταξύ, με σειρά χρόνου και χωρίς διπλά σημεία
                                const merged = oldPoints.concat(dataHistory).sort((a, b) => a.t - b.t);
                                dataHistory = merged
                                    .filter((p, i) => i === 0 || p.t !== merged[i - 1].t)
                                    .filter(p => Date.now() - p.t <= WINDOW_MS);
                                drawPlot();
                            });

                            unsubscribe = openmct.telemetry.subscribe(telemetryObject, (datum) => {
                                if (datum && datum[valueKey] !== undefined) {
                                    dataHistory.push({ t: datum.receivedAt || Date.now(), v: datum[valueKey] });   // [16]
                                    warning = datum.warning || 0;
                                    while (dataHistory.length && Date.now() - dataHistory[0].t > WINDOW_MS) {   // [16] πετάμε ό,τι βγήκε από το παράθυρο
                                        dataHistory.shift();
                                    }
                                    drawPlot();
                                }
                            });
                            
                            setInterval(drawPlot, 1000);
                        }

                        if (domainObject.type === 'custom-time-plot') {
                            drawPlot(); 
                            let composition = openmct.composition.get(domainObject);
                            if (composition) {
                                composition.load().then(children => {
                                    if (children.length > 0) setupTelemetry(children[0]);
                                });
                                composition.on('add', (child) => {
                                    if (unsubscribe) unsubscribe();
                                    setupTelemetry(child);
                                });
                            }
                        } else {
                            setupTelemetry(domainObject);
                        }
                    },
                    destroy: function () {
                        window.removeEventListener('resize', resizeCanvas);
                        if (unsubscribe) unsubscribe();
                    }
                };
            }
        });
    };
}
