# Ground Station UI — ASAT

Ground station software for the static fire tests and test campaigns of the **ASAT (Aristotle Space & Aeronautics Team)** rocket. It collects telemetry from the rocket's boards, processes it, logs it to CSV and displays it live in a web interface built on NASA's **[Open MCT](https://github.com/nasa/openmct)**, together with the test site cameras.

> **Step-by-step startup guide (Linux and WSL):** [Ground Station UI — Startup guide (PDF)](https://github.com/user-attachments/files/35346808/Ground.Station.UI.-1.pdf)

---

## Contents

1. [Architecture](#1-architecture)
2. [Repository layout](#2-repository-layout)
3. [Quick start](#3-quick-start)
4. [Backend (`ground_station`)](#4-backend-ground_station)
5. [Sensor table and CAN IDs](#5-sensor-table-and-can-ids)
6. [Board health and lithium batteries](#6-board-health-and-lithium-batteries)
7. [Frontend (Open MCT)](#7-frontend-open-mct)
8. [Plugins](#8-plugins)
9. [Cameras (go2rtc)](#9-cameras-go2rtc)
10. [Adding a new sensor](#10-adding-a-new-sensor)
11. [Troubleshooting](#11-troubleshooting)
12. [Known limitations](#12-known-limitations)

---

## 1. Architecture

```mermaid
flowchart LR
    subgraph Rocket["Rocket / test stand"]
        B1["Sensor boards<br/>(Red / Green / Blue)"]
        B2["Lithium 0–2"]
    end
    B1 -- CAN --> GW
    B2 -- CAN --> GW
    GW["Gateway<br/>CAN → WebSocket<br/>:8080"]

    subgraph Laptop["Ground station laptop"]
        BE["Backend ground_station (C)<br/>processing · CSV · offsets"]
        WEB["Static server<br/>(npx serve)"]
        G2R["go2rtc<br/>:1984 WebRTC · :8554 RTSP"]
    end

    GW -- "WebSocket<br/>ID / VALUE (hex)" --> BE
    BE -- "WebSocket :8081<br/>JSON" --> UI
    UI -- "SET / RESET" --> BE
    WEB -- "HTML / JS" --> UI
    CAM["Tapo cameras ×6<br/>(RTSP)"] --> G2R
    G2R -- "WebRTC (iframes)" --> UI
    UI["Browser<br/>Open MCT UI"]
```

**Data flow**

1. The boards publish measurements on the **CAN bus**. Every signal has its own CAN ID.
2. The **gateway** converts CAN frames into `ID#VALUE` text messages (hexadecimal) and forwards them over WebSocket (port `8080`).
3. The **backend** (`backend/`, C) connects to the gateway, converts each value to physical units (bar, °C, kg, V, A), evaluates warning thresholds, logs everything to CSV and pushes the state of all sensors to the browsers as JSON (port `8081`).
4. The **UI** (Open MCT) receives the JSON, distributes it to the widgets and sends calibration commands (SET/RESET) back to the backend.
5. The **cameras** go through **go2rtc**, which serves them to the browser over WebRTC and restreams them over RTSP for recording.

### Ports

| Port | Service | Direction |
|---|---|---|
| `8080` | Gateway (CAN → WebSocket) | backend → gateway |
| `8081` | Backend WebSocket for the UI | browser → backend |
| `1984` | go2rtc camera pages (WebRTC) | browser → laptop |
| `8554` | go2rtc RTSP restream (recording) | ffmpeg/VLC → laptop |
| `3000` | Static server for the UI (`npx serve` default) | browser → laptop |

> The UI derives the backend address from the page URL (`window.location.hostname`). When the laptop's IP changes, other users only need the new link.

---

## 2. Repository layout

```
.
├── index.html               # Loads Open MCT and all plugins
├── app.js                   # Open MCT configuration, plugin installation, dashboard loading
├── dashboards.json          # Prebuilt dashboards (Open MCT export)
├── go2rtc.yaml              # Camera configuration for go2rtc
├── go2rtc_linux_amd64       # go2rtc executable
├── package.json             # Dependency: openmct ^4.2.0
├── src/                     # Frontend plugins (see §8)
│   ├── telemetry.js         # Backend connection (WebSocket) + telemetry provider
│   ├── dictionary.js        # Sensor list: names, units, ranges
│   ├── dashboards.js        # Loads dashboards.json into Open MCT
│   ├── pid-background.svg   # Background of the interactive P&ID
│   └── *-plugin.js          # Widgets (plots, gauges, cameras, …)
└── backend/
    ├── Makefile
    ├── include/ui-wrapper/  # config.h (IPs/ports), remote_ws.h, …
    ├── src/main.c           # Event loop (epoll), gateway reconnection
    ├── src/ui-wrapper/
    │   ├── remote_ws.c      # Gateway connection, CAN ID table, conversions, CSV, board health
    │   ├── frontend_ws.c    # WebSocket server for the UI, JSON broadcast, SET/RESET
    │   └── common_ws.c      # Shared structures (clients, epoll)
    ├── src/simple_ws/       # WebSocket implementation (handshake, frames)
    └── third_party/cJSON/   # JSON library
```

---

## 3. Quick start

Detailed instructions are in the [startup guide (PDF)](https://github.com/user-attachments/files/35346808/Ground.Station.UI.-1.pdf). In short:

**Prerequisites:** `gcc`, `make`, the `libavformat`, `libavcodec`, `libavutil`, `libswscale` and `openssl` development libraries, and `Node.js` (for `npx`).

```bash
# 1. Install Open MCT (once)
npm install

# 2. Backend
cd backend
make
./ground_station          # connects to the gateway and opens port 8081

# 3. Cameras (separate terminal, repository root)
./go2rtc_linux_amd64 -config go2rtc.yaml

# 4. UI (separate terminal, repository root)
npx serve .
```

Then open the address printed by `npx serve`. From other machines on the network, use the laptop's IP instead of `localhost`.

> **After making changes:** changes to `.c`/`.h` files need `make` and a backend restart. For `.js` files, **Ctrl+Shift+R** in the browser is enough. To check JavaScript syntax: `node --check src/file.js`.

---

## 4. Backend (`ground_station`)

The backend is written in C. Telemetry is handled by a single `epoll` event loop that serves the gateway connection, the browsers and a 1 s timer, with no extra threads.

### 4.1 Gateway connection

Addresses are defined in `backend/include/ui-wrapper/config.h`:

```c
#define REMOTE_WS_IP           "192.168.88.14"   // primary gateway
#define REMOTE_WS_SECONDARY_IP "192.168.88.54 "  // secondary (see §12)
#define REMOTE_WS_PORT         8080
#define FRONTEND_PORT          8081
```

- **Startup:** tries the primary and then the secondary gateway until one connects.
- **Keep-alive:** after **3 s** without activity the backend sends a ping. After **5 s** it considers the connection dead and reconnects.

### 4.2 Gateway message format

Each message is a text frame:

```
<timestamp_ns>|<ID>#<VALUE>|<ID>#<VALUE>|...
```

- `ID` and `VALUE` are **hexadecimal**. `VALUE` is the raw 16-bit word (little-endian on CAN, already decoded by the gateway).
- **Example:** `309#310` means ID `0x309` with value `0x0310`.
- Frames whose ID is **not** in `sensor_id_map` are silently ignored.

### 4.3 Processing pipeline (`remote_ws.c` → `parse_id_value_data`)

1. **Lookup:** finds the ID in `sensor_id_map` to get the sensor's index.
2. **Conversion:** turns the raw value into physical units in `apply_sensor_calculations`, including the calibration offset (§4.5).
3. **Warning level:** set by `set_sensor_warning`. `0` = nominal, `1` = near limit, `2` = over limit.
4. **State update:** writes `latest_sensor_state[]` with the value, timestamp, receive time (`rx_ms`) and frame counter (`seq`).
5. **Board health:** restart detection for board signals (§6).
6. **Logging:** writes the frame to the CSV log.
7. **Broadcast:** sends to all browsers, **at most once every 100 ms**.

### 4.4 Messages to the UI (port 8081)

Each broadcast is an **array with the latest value of every sensor** received at least once:

```json
[
  { "name": "PT-P", "value": 182.35, "timestamp": 1.79e18, "warning": 0, "seq": 5121, "age_ms": 12 },
  { "name": "GREEN-RESET", "value": 784, "timestamp": 1.79e18, "warning": 0, "seq": 40, "age_ms": 230,
    "reset_flags": 16, "fault_code": 3, "reset_label": "Software reset", "fault_label": "HardFault" }
]
```

| Field | Description |
|---|---|
| `name` | Sensor name. The UI lower-cases it to find the matching key (`PT-P` → `pt-p`). |
| `value` | Value in physical units, rounded to 2 decimals |
| `timestamp` | Gateway/board timestamp (ns). **Not necessarily wall-clock time.** |
| `warning` | `0` / `1` / `2` |
| `seq` | Incremented on every **new** frame of that sensor. The same `seq` means the same value was re-sent. |
| `age_ms` | Milliseconds since the last frame arrived, measured at send time. Used for stale indicators. |
| `reset_*`, `fault_*` | Only for `*-RESET` signals (§6) |

> The backend re-sends the latest value of every sensor on **every** broadcast, even if no new frame arrived. Use `seq` or `age_ms` to tell new data from repeats.

### 4.5 Calibration (SET / RESET)

The UI sends text commands to port `8081`, with the CAN ID in **decimal**:

| Command | Effect |
|---|---|
| `272#SET` | `offset = default_value − current_value`, so the sensor reads its default value (e.g. 1.0 bar for PTs, CJ-1 for TCs) |
| `272#RESET` | `offset = 0` |

- **Storage:** offsets are kept in `sensor_offset_map[ID]` (size `0x7FF`). Commands with ID ≥ `0x7FF` are rejected.
- **Lifetime:** offsets are **lost** when the backend restarts.
- **Scope:** offsets apply only to **TCs, PTs and load cells**. SET/RESET has no effect on RTDs.

### 4.6 Log files

Written to the directory the backend is started from:

| File | Contents |
|---|---|
| `sensor_log_YYYYMMDD_HHMMSS.csv` | **Every** recognised frame: `sys_time, mcu_timestamp, sensor_name, raw_value, corrected_value, warning`. `raw_value` holds the **converted** value at full precision. |
| `board_restarts.csv` | One row per board restart: receipt time, board, reset word, flags, fault, boot count, uptime |

The CSV contains every frame, including those the UI skips because of the 100 ms broadcast limit.

---

## 5. Sensor table and CAN IDs

> **The source of truth is `sensor_id_map` in `backend/src/ui-wrapper/remote_ws.c`.** IDs change when sensors are moved between boards. Keep this table in sync with the code.

**Notation:** `raw` is the 16-bit value from CAN, `V = 3.3·raw / 65536` is the ADC voltage, `off` is the calibration offset (§4.5).

### Temperatures

| Name | CAN ID | Conversion | Unit |
|---|---|---|---|
| CJ-1 | `0x600` | `(V − 0.5) / 0.01` | °C |
| CJ-2 | `0x602` | `100·(V − 0.5) − 3` (unused) | °C |
| TC-1 … TC-4 | `0x408`, `0x410`, `0x418`, `0x420` | `−10⁶·(V − 1.235) / 900 + CJ-1 + off` | °C |
| TC-5 … TC-8 | `0x40A`, `0x412`, `0x41A`, `0x422` | same as TC-1 … TC-4 | °C |
| RTD-VENT, RTD-MIDDLE, RTD-TOP, RTD-BOTTOM, RTD-5 | `0x509`, `0x511`, `0x519`, `0x521`, `0x529` | `(14961935 − 510·raw) / (0.385·raw + 46282.39)` | °C |

### Pressure transducers

`PT = V · (FS / 5) · (23.3 / 13.3) + off`, where FS is the sensor's full-scale range.

| Name | Description | CAN ID | FS | Warning 1 / 2 |
|---|---|---|---|---|
| PT-M1 | Manifold 1 | `0x118` | 100 bar | ≥ 35 / ≥ 40 bar |
| PT-M2 | Manifold 2 | `0x000` ¹ | 100 bar | ≥ 35 / ≥ 40 bar |
| PT-C | Combustion | `0x119` | 100 bar | ≥ 41 / ≥ 45 bar |
| PT-N2 | Nitrogen Filling | `0x11A` | 400 bar | ≥ 75 / ≥ 85 bar |
| PT-ED | Ethanol Down | `0x108` | 100 bar | — |
| PT-P | Pressurant | `0x110` | 400 bar | ≥ 200 / ≥ 220 bar |
| PT-LD | LOx Down | `0x111` | 100 bar | — |
| PT-LU | LOx Up | `0x112` | 100 bar | ≥ 75 / ≥ 85 bar |
| PT-FS | Fire Suppression | `0x000` ¹ | 100 bar | — |

¹ No CAN ID assigned yet. The UI blocks SET/RESET for these sensors.

### Load cells

| Name | Description | CAN ID | Conversion | Unit |
|---|---|---|---|---|
| LC-T | Thrust | `0x20A` | `60·1000·(V − 1.235) / 380 + off` | kgf |
| LC-L | LOx Weight | `0x209` | same | kg |
| LC-E | Ethanol Weight | `0x210` | same | kg |

### Valves and other signals

| Name | CAN ID | Conversion |
|---|---|---|
| F-LFBV, R-LMBV, R-PVBV, R-PMBV, R-EMBV, R-LVBV, F-LVBV, R-EVBV | `0x70C`, `0x709`, `0x711`, `0x701`, `0x70A`, `0x712`, `0x70B`, `0x702` | `raw` (R-LMBV: `1.5·raw`) |
| PYRO | `0x001` | `raw / 10` |
| OXYGEN | `0x002` | `raw / 10` (%) |

### Board health and lithium

See [§6](#6-board-health-and-lithium-batteries): `0x300`–`0x302`, `0x308`–`0x30A`, `0x360`–`0x362`, `0x3C0`–`0x3CA`.

---

## 6. Board health and lithium batteries

Only boards running the **new firmware** send these IDs. Boards on older firmware show up as `NO DATA`.

### 6.1 Board health (Red = 0, Green = 1, Blue = 2)

| Signal | Red | Green | Blue | Encoding | Interval |
|---|---|---|---|---|---|
| Uptime | `0x300` | `0x301` | `0x302` | uint16, seconds since boot (saturates at 65535 = 18 h 12 min 15 s) | 200 ms |
| Reset status | `0x308` | `0x309` | `0x30A` | low byte = reset flags, high byte = previous firmware fault code | 1 s |
| Boot count | `0x360` | `0x361` | `0x362` | uint16. Returns to 1 after a power reset or a lost record. | 1 s |

**Reset flags** (several can be set at the same time):

| Bit | Meaning | Bit | Meaning |
|---|---|---|---|
| `0x02` | Option-byte loader | `0x20` | Independent watchdog |
| `0x04` | Reset-pin flag | `0x40` | Window watchdog |
| `0x08` | Brownout / power-on | `0x80` | Low-power reset |
| `0x10` | Software reset | | |

**Fault codes:** `0` No retained fault · `1` Error_Handler · `2` NMI · `3` HardFault · `4` MemManage · `5` BusFault · `6` UsageFault · `7` Unexpected interrupt · `8` Watchdog startup · `9` CAN startup · `10` PWM startup.

**Example:** `309#310` means Green, flags `0x10` (software reset) and fault `3` (HardFault).

**Status shown in the UI** (*Board Health* card):

| Status | Condition |
|---|---|
| `NO DATA` | No uptime frame ever received (probably old firmware) |
| `UNKNOWN` | Connection to the backend or gateway is lost |
| `STALE x s` | More than **1 s** without a **new** uptime frame, even if the value is unchanged (heartbeat) |
| `OK` | Any other case |

**Restart detection (backend):** each board's first sample sets the baseline. A restart is detected when **uptime decreases** or **boot count changes**. Indications within 3 s of each other count as one restart. The restart is logged **once**, when the next (refreshed) reset status arrives, both to the terminal and to `board_restarts.csv`.

> A missed cold restart can be invisible if the board was already at boot count 1 and comes back with the same uptime and flags.

### 6.2 Lithium batteries

| Signal | Lithium 0 | Lithium 1 | Lithium 2 | Encoding | Interval |
|---|---|---|---|---|---|
| Pack voltage | `0x3C0` | `0x3C4` | `0x3C8` | uint16 mV → V | 50 ms |
| Battery current | `0x3C1` | `0x3C5` | `0x3C9` | **int16** mA → A (positive = charging, negative = discharging) | 50 ms |
| SYS voltage | `0x3C2` | `0x3C6` | `0x3CA` | uint16 mV → V (measured at VSYS) | 50 ms |

In the backend these signals are named `LI1-*`, `LI2-*` and `LI3-*`, which correspond to Lithium 0, 1 and 2.

**In the UI** (*Lithium Batteries*): each battery shows pack and SYS voltage on one plot (V) and battery current on a separate plot (A) with a zero line, over the last 60 s. A reading older than **250 ms** is flagged `STALE`, and the trace breaks where frames are missing.

---

## 7. Frontend (Open MCT)

The UI is a static page (`index.html`) that loads Open MCT from `node_modules` and the plugins from `src/`. No build step is needed.

### 7.1 `app.js`

- **Open MCT plugins:** LocalStorage, MyItems, UTC time system, Espresso theme, clock, Summary Widget, Display Layout.
- **Time conductor:** realtime mode (−15 min / +30 s).
- **Team plugins:** all of them are installed (§8), starting with `TelemetryPlugin('ws://<host>:8081/')`.
- **Dashboards:** loads `dashboards.json`, then starts Open MCT.

### 7.2 Telemetry (`src/telemetry.js`)

This is the **telemetry provider** for every object in the `rocket` namespace:

- **Connection:** opens a WebSocket to the backend and **reconnects automatically every 2 s** if it drops.
- **Red banner at the top of the screen:** `NO BACKEND CONNECTION` when there is no connection, `NO DATA RECEIVED` when connected but no data has arrived for more than 2 s.
- **Distribution:** builds a datum for each value (`value`, `utc`, `warning`, `seq`, `ageMs`, `receivedAt`, `reset*`/`fault*`) and passes it to the subscribed widgets.
- **History:** keeps the **last 5 minutes** of every sensor in browser memory, based on browser receive time, and serves it to `request` calls. Plots therefore stay filled when you switch dashboards. History is lost on page reload.
- **`window.telemetryLive()`:** returns `true` when connected and data is flowing. Used by other plugins.

### 7.3 Sensor dictionary (`src/dictionary.js`)

Defines every sensor as an Open MCT object: `key`, name, type (`rocket.pressure`, `rocket.temp`, `rocket.weight`, `rocket.servo`, `rocket.state`, `rocket.health`, `rocket.battery`), unit and range. All of them appear in the sensors folder in the left-hand tree.

> The `key` must be **the backend name in lower case** (`GREEN-UPTIME` → `green-uptime`), otherwise values never reach the widget.

### 7.4 Dashboards (`dashboards.json`, `src/dashboards.js`)

The prebuilt dashboards (Thermocouple, Pressure, RTDs, Load Cells, Smart Dashboard, P&ID, cameras) are an Open MCT **export**. `dashboards.js` loads them into the `custom-dashboards` namespace and shows them under *My Items*.

- **Updating:** design the dashboard in the UI, export it as JSON and update `dashboards.json`.
- **Objects created with CREATE** are stored **only in that browser** (LocalStorage). To share them with the team, add them to `dashboards.json`.

---

## 8. Plugins

| File | Object type | Purpose |
|---|---|---|
| `plot-plugin.js` | `custom-grid-plot` (also a view for every `rocket.*` object) | Live plot of the last 60 values with auto-scale, the sensor's unit and warning colours (cyan / orange / red). Prefilled from history when opened. |
| `gauge-plugin.js` | `custom-gauge-type` | Circular gauge, 0–200 |
| `thermometer-plugin.js` | `custom.thermometer` | Thermometer with configurable min/max |
| `bar-plugin.js` | `custom.horizontalbar` | Horizontal bar with configurable min/max |
| `rate-plugin.js` | `sensor-rate-widget` | Rate of change (units/min) over a 5 s window. Shows an ▲/▼ arrow beyond ±1/min. |
| `set-reset-plugin.js` | `sensor-offset-button` | SET/RESET buttons. Sends `ID#SET`/`ID#RESET` to the backend (§4.5). The sensor → CAN ID table inside this file must match the backend. |
| `smart-dashboard-plugin.js` | `smart-dashboard` | Sensor list. Clicking a sensor adds a tile with a plot and a widget (thermometer, gauge or bar). PT-P, PT-LD, PT-ED and PT-N2 also show the rate of change (`RATE_SENSORS`). |
| `interactive-pid-plugin.js` | `asteria.interactive.pid` | P&ID diagram (`pid-background.svg`) with live values on each sensor. Clicking a value opens the matching dashboard and highlights the widget. |
| `tapo-plugin.js` | `tapo.hexacamera` | 3×2 grid of the 6 cameras, using go2rtc's WebRTC pages (`:1984`) |
| `board-health-plugin.js` | `board-health` | Status cards for the Red / Green / Blue boards (§6.1) |
| `lithium-plugin.js` | `lithium-batteries` | Voltage and current plots for the lithium batteries (§6.2) |
| `rocket-rotation-plugin.js` | view for `rocket.servo` | 3D rotation simulation (Three.js) |

**Common pattern.** Each plugin registers an object type (`openmct.types.addType`) and a view (`openmct.objectViews.addProvider`) with `show(container)` and `destroy()`.

- `destroy()` must cancel subscriptions and timers.
- `destroy()` must **not use the `container` argument**, because Open MCT calls it without arguments. Store the container in a variable inside `show()`.
- An exception thrown in `destroy()` blocks dashboard navigation.

---

## 9. Cameras (go2rtc)

`go2rtc.yaml` defines the 6 Tapo cameras (`cam1` … `cam6`) as RTSP sources:

```yaml
streams:
  cam1: rtsp://<user>:<password>@192.168.88.25:554/stream1
  # ...
```

> ⚠️ **Do not commit the real camera credentials.** Keep them local only.

go2rtc serves the cameras in two ways:

- **`:1984`:** WebRTC pages, which the UI embeds.
- **`:8554`:** RTSP restream. Use this for recording, so nobody needs to connect to the cameras directly or know their passwords.

### Recording

Use `ffmpeg` from any machine on the network. The command records from the moment you run it until you press **Ctrl+C**. It copies the stream without re-encoding (`-c copy`) into `.mkv`, which stays playable even if the recording stops abruptly.

**Linux / WSL**

```bash
# one camera
ffmpeg -rtsp_transport tcp -i rtsp://<LAPTOP_IP>:8554/cam1 -c copy cam1.mkv

# all cameras (Ctrl+C stops all of them)
for i in 1 2 3 4 5 6; do
  ffmpeg -loglevel error -rtsp_transport tcp -i rtsp://<LAPTOP_IP>:8554/cam$i -c copy cam${i}_$(date +%H%M%S).mkv &
done
wait
```

**Windows (PowerShell)**

```powershell
winget install Gyan.FFmpeg      # once, then reopen PowerShell

ffmpeg -rtsp_transport tcp -i rtsp://<LAPTOP_IP>:8554/cam1 -c copy cam1.mkv
```

> go2rtc accepts RTSP **over TCP only**, so `-rtsp_transport tcp` is required. On the go2rtc laptop itself, use `127.0.0.1` as the IP. If go2rtc runs inside **WSL**, port 8554 is not reachable from the rest of the network without additional WSL network configuration.

---

## 10. Adding a new sensor

1. **Backend ID table:** in `remote_ws.c`, add `{0xID, default_value, "NAME"}` at the **end** of `sensor_id_map`, so the indices of existing sensors do not change.
2. **Backend conversion:** if needed, add the conversion to `apply_sensor_calculations`. Prefer a check on the **CAN ID** (as for the lithium signals) over a new `case index`.
3. **Backend thresholds:** for warnings, add the limits to `set_sensor_warning`.
4. **Build:** run `cd backend && make` and restart the backend.
5. **Frontend dictionary:** in `src/dictionary.js`, add `{ key: 'lower-case-name', name, type, unit, range }`.
6. **SET/RESET (optional):** if the sensor needs calibration, add its CAN ID, in decimal, to `set-reset-plugin.js`.
7. **Dashboard:** place the sensor on a dashboard and update `dashboards.json` (§7.4).

---

## 11. Troubleshooting

| Symptom | Likely cause / what to check |
|---|---|
| Red banner `NO BACKEND CONNECTION` | The backend is not running, or port `8081` is blocked by a firewall. |
| Red banner `NO DATA RECEIVED` | The backend is running but receives nothing from the gateway. Check the backend terminal for reconnection messages. |
| A sensor shows `---` | No frames arrive with its CAN ID. Count its rows in the CSV (`grep -c ",TC-1," sensor_log_*.csv`). If the count is 0, the board sends with a different ID or does not send at all. |
| You need to see which IDs arrive but are not recognised | Temporarily add a `printf` for IDs not found in `sensor_id_map` inside `parse_id_value_data`, then filter the output: `stdbuf -oL ./ground_station \| grep --line-buffered "0x3C"` |
| Switching dashboards hangs until reload | An exception in a plugin's `destroy()`. Open the console (F12) and see §8. |
| JS changes do not show up | Press **Ctrl+Shift+R** to clear the cache. |
| Other machines cannot reach the cameras or RTSP | Firewall on the laptop (`sudo ufw allow 1984/tcp`, `sudo ufw allow 8554/tcp`), or go2rtc running inside WSL (§9). |

---

## 12. Known limitations

- **Secondary gateway:** `REMOTE_WS_SECONDARY_IP` in `config.h` contains a trailing space (`"192.168.88.54 "`), so connecting to the secondary gateway always fails.
- **CSV `corrected_value`:** uses `sensor_offset_map[i]` (list index) instead of `sensor_offset_map[sensor_id_map[i].id]` (CAN ID), so in practice it equals `raw_value`.
- **UI precision:** values are rounded to 2 decimals before being sent to the UI (10 mV / 10 mA for lithium). The CSV keeps full precision.
- **UI update rate:** the UI updates at most 10 times per second. The CSV contains every frame.
- **Plot time axis:** `plot-plugin` shows the last 60 **values**, but its time axis assumes one value per second.
- **Timestamps:** `timestamp` comes from the gateway/boards and is not necessarily wall-clock time. History and stale indicators rely on receive time instead.
- **Offsets:** lost on backend restart, and not applied to RTDs.
- **3D rotation:** `rocket-rotation-plugin.js` uses Three.js, which `index.html` does not load.
- **Build artefacts in git:** the `.o` files and `ground_station` are tracked, so they show as modified after every `make`. Stage source files only.
- **Unused code:** the backend video modules (`rtsp2ws_video.c`, `video_ws.c`) are not started. Cameras are served by go2rtc.
