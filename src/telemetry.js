// We pass the wsUrl in so the backend IP isn't hardcoded
function TelemetryPlugin(wsUrl) {
    return function install(openmct) {
        // [6α] αντί για: const socket = new WebSocket(wsUrl); window.telemeterySocket = socket;
        const STALE_MS = 2000;      // χωρίς δεδομένα για τόσο = προειδοποίηση
        const RECONNECT_MS = 2000;  // κάθε πότε ξαναδοκιμάζει
        let lastDataAt = 0;         // πότε ήρθαν τελευταία δεδομένα

        const HISTORY_MS = 5 * 60 * 1000;  // [10α] πόσο ιστορικό κρατάμε ανά αισθητήρα (5 λεπτά)
        const history = {};                // [10α]
        const listeners = {};
        const pendingRequests = {};
        let isConnected = false;

        // [6β] αντί για τις 3 γραμμές socket.onopen / onclose / onerror
        const banner = document.createElement('div');
        banner.id = 'telemetry-warning';
        banner.style.cssText = 'position:fixed;top:40px;left:50%;transform:translateX(-50%);z-index:100000;' +
            'padding:8px 20px;border-radius:4px;background:#c00;color:#fff;font:bold 16px sans-serif;' +
            'pointer-events:none;display:none;';
        document.body.appendChild(banner);

        function updateBanner() {
            let text = '';
            if (!isConnected) text = 'NO BACKEND CONNECTION — values are not updating';
            else if (Date.now() - lastDataAt > STALE_MS) text = 'NO DATA RECEIVED — values may be stale';
            banner.textContent = text;
            banner.style.display = text ? 'block' : 'none';
        }
        setInterval(updateBanner, 500);
	// [11] Για άλλα plugins (π.χ. Board Health): true όταν υπάρχει σύνδεση ΚΑΙ έρχονται δεδομένα
        window.telemetryLive = () => isConnected && (Date.now() - lastDataAt <= STALE_MS);

        function connect() {
            const socket = new WebSocket(wsUrl);
            window.telemeterySocket = socket;
            socket.onopen = () => { isConnected = true; console.log("Backend Connected!"); updateBanner(); };
            socket.onclose = () => { isConnected = false; updateBanner(); setTimeout(connect, RECONNECT_MS); };
            socket.onmessage = onMessage;
        }
        // [6β] τέλος

        // [6γ] αντί για: socket.onmessage = function (event) {
        function onMessage(event) {
            try {
                const data = JSON.parse(event.data);

                if (Array.isArray(data)) {
                    if (data.length) lastDataAt = Date.now();   // [6δ] νέα γραμμή
                    data.forEach(sensorData => {

                        // 1. FIX THE NAME: Force the C string ("PT-M1") to lowercase ("pt-m1")
                        const sensorId = sensorData.name.toLowerCase();

                        // 2. FIX THE TIME: Convert Nanoseconds down to Milliseconds
                        let timeMs = sensorData.timestamp;
                        // If the number is absurdly huge (nanoseconds), divide it by 1,000,000
                        if (timeMs > 9999999999999) {
                            timeMs = Math.floor(timeMs / 1000000);
                        }

                        // 3. Route the fixed data to the Open MCT gauges!
                        // [10β] η τιμή φτιάχνεται μία φορά, για ιστορικό και γραφήματα
                        const datum = {
                            id: sensorId,
                            timestamp: timeMs,
                            utc: timeMs,
                            value: sensorData.value,
                            warning: sensorData.warning || 0,   // [7α]
			    seq: sensorData.seq,                // [11] αυξάνεται σε κάθε νέο frame του αισθητήρα
                            ageMs: sensorData.age_ms || 0,      // [11] πόσο παλιό ήταν το frame όταν το έστειλε το backend
                            receivedAt: Date.now(),             // [11] πότε το πήραμε εμείς
                            resetFlags: sensorData.reset_flags, // [11] μόνο για τα *-RESET
                            faultCode: sensorData.fault_code,
                            resetLabel: sensorData.reset_label,
                            faultLabel: sensorData.fault_label
                        };

                        // [10β] Κρατάμε ιστορικό: πετάμε ό,τι είναι πάνω από HISTORY_MS πιο παλιό από την τελευταία τιμή
                        if (!history[sensorId]) history[sensorId] = [];
                        const h = history[sensorId];
                        h.push(datum);
                        while (h.length && datum.receivedAt - h[0].receivedAt > HISTORY_MS) h.shift();  //[14] browser-time

                        if (listeners[sensorId]) {
                            listeners[sensorId].forEach(cb => cb(datum));
                        }
                    });
                }
            } catch (e) {
                console.error("Error parsing telemetry from C Backend:", e);
            }
        }   // [6γ] ήταν: };

        connect();   // [6γ] νέα γραμμή: ξεκινάει την πρώτη σύνδεση

        openmct.telemetry.addProvider({
            supportsSubscribe: (obj) => obj.identifier.namespace === 'rocket',
            subscribe: function (domainObject, callback) {
                const sensorId = domainObject.identifier.key;
                if (!listeners[sensorId]) listeners[sensorId] = [];
                listeners[sensorId].push(callback);
                return function unsubscribe() { listeners[sensorId] = listeners[sensorId].filter(cb => cb !== callback); };
            },
            supportsRequest: (obj) => obj.identifier.namespace === 'rocket',
            request: function (domainObject, options) {
                return new Promise((resolve, reject) => {
                    // [10γ] αντί για: resolve([]);
                    const h = history[domainObject.identifier.key] || [];
                    const start = (options && options.start !== undefined) ? options.start : -Infinity;
                    const end = (options && options.end !== undefined) ? options.end : Infinity;
                    resolve(h.filter(d => d.utc >= start && d.utc <= end));

                    /* --- WE WILL UNCOMMENT THIS LATER WHEN YOU ADD A DATABASE ---
                    const requestId = Math.random().toString(36).substring(2, 15);
                    pendingRequests[requestId] = { resolve, sensorId: domainObject.identifier.key };

                    if (socket.readyState === WebSocket.OPEN) {
                        socket.send(JSON.stringify({
                            type: 'request_history',
                            sensorId: domainObject.identifier.key,
                            requestId: requestId,
                            start: options.start,
                            end: options.end
                        }));
                    }
                    ------------------------------------------------------------ */
                });
            },
        });
    }
}
