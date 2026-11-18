/*
 * HYDROSYNC dashboard.
 *
 * Primary data path: MQTT over secure WebSocket. This makes the dashboard work
 * as a static site (for example on Vercel) without a long-running server,
 * SQLite, or Socket.IO. If the optional Express backend is present, its REST
 * history endpoints are used to seed the charts; live data never depends on it.
 */
(() => {
  "use strict";

  const config = Object.assign({
    brokerUrl: "wss://broker.hivemq.com:8884/mqtt",
    topicRoot: "aquaforge/hydrosync/aqua5-479928426260819969",
    staleAfterSeconds: 20,
    historyLimit: 60,
    eventsLimit: 30
  }, window.HYDROSYNC_CONFIG || {});

  const root = String(config.topicRoot || "").trim().replace(/\/+$/, "");
  const expectedDevice = root.split("/").pop();
  const topics = {
    telemetry: `${root}/telemetry`,
    events: `${root}/events`,
    status: `${root}/status`
  };
  const MAX_PAYLOAD_BYTES = 4096;
  const MAX_SAMPLES = Math.max(1, Number(config.historyLimit) || 60);
  const MAX_EVENTS = Math.max(1, Number(config.eventsLimit) || 30);

  const $ = id => document.getElementById(id);

  const sampleRows = [];
  const seenSamples = new Set();
  const eventRows = [];
  const seenEvents = new Set();

  let staleAfterSeconds = Number(config.staleAfterSeconds) || 20;
  let latestAt = 0;
  let latestWasRetained = false;
  let lastUpdateText = "Waiting for device…";
  let brokerConnected = false;
  let brokerError = "";
  let deviceStatus = null; // "online" | "offline" | null
  let everReceivedTelemetry = false;
  let lastTelemetrySignature = "";
  let mqttClient = null;
  let backendHistoryStarted = false;

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value;
  }

  function setHealth(id, text, ok) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    // SQLite stores booleans as 1/0, so a strict `ok === true` check would show
    // a healthy sensor as amber. Treat only null/undefined as unknown.
    el.style.color = ok === null || ok === undefined
      ? "var(--amber)"
      : ok ? "var(--teal)" : "var(--red)";
  }

  function setMeter(id, value) {
    const el = $(id);
    if (!el) return;
    el.style.width = `${Math.max(0, Math.min(100, Number(value) || 0))}%`;
  }

  function fmt(v, digits = 1) {
    return Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : "—";
  }

  function staleAfterMs() {
    return Math.max(1, Number(staleAfterSeconds) || 20) * 1000;
  }

  function receivedAtMs(row) {
    const parsed = Date.parse(row && row.received_at);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function formatTime(row) {
    const parsed = receivedAtMs(row);
    return parsed ? new Date(parsed).toLocaleTimeString() : "—";
  }

  function flagValue(value) {
    return value === true || value === 1 ? 1 : 0;
  }

  function telemetrySignature(x) {
    return [
      x.device, x.uptime_ms, x.soil_pct, x.tank_pct, x.temp_c, x.humidity_pct,
      flagValue(x.dht_ok), x.mode, flagValue(x.manual_request), x.pump,
      flagValue(x.tank_lockout), flagValue(x.sd_ok)
    ].join("|");
  }

  function sampleKey(row) {
    // Prefer the device uptime and values so the retained MQTT sample and the
    // same row fetched from backend history are treated as one sample. SQLite
    // stores booleans as 1/0, so normalize them before comparing.
    if (row.uptime_ms !== null && row.uptime_ms !== undefined) {
      return `u:${telemetrySignature(row)}`;
    }
    if (row.id !== null && row.id !== undefined) return `id:${row.id}`;
    return `row:${row.received_at || ""}|${row.soil_pct}|${row.tank_pct}`;
  }

  function compareSamples(a, b) {
    const ta = receivedAtMs(a);
    const tb = receivedAtMs(b);
    if (ta !== tb) return ta - tb;
    return (Number(a.id) || 0) - (Number(b.id) || 0);
  }

  function updateLastUpdateDisplay() {
    if (!latestAt) {
      setText("lastUpdate", "Waiting for device…");
      return;
    }
    const stale = Date.now() - latestAt >= staleAfterMs();
    let prefix = "";
    if (deviceStatus === "offline") prefix = "LAST KNOWN · ";
    else if (stale) prefix = "STALE · ";
    else if (latestWasRetained) prefix = "RETAINED · ";
    setText("lastUpdate", prefix + lastUpdateText);
  }

  function refreshConnectionDisplay() {
    const fresh = latestAt > 0 && (Date.now() - latestAt < staleAfterMs());
    const pill = $("connectionPill");
    if (!pill) return;

    let text;
    let className;
    let networkText;
    let networkOk;

    if (!brokerConnected) {
      text = brokerError ? "BROKER ERROR" : "BROKER OFFLINE";
      className = "offline";
      networkText = brokerError
        ? `MQTT ERROR · ${String(brokerError).slice(0, 60)}`
        : "MQTT DISCONNECTED";
      networkOk = false;
    } else if (deviceStatus === "offline") {
      text = "DEVICE OFFLINE";
      className = "offline";
      networkText = "BROKER CONNECTED · DEVICE OFFLINE";
      networkOk = false;
    } else if (deviceStatus === "online") {
      if (fresh) {
        text = "DEVICE ONLINE";
        className = "online";
        networkText = "DEVICE + BROKER ONLINE";
        networkOk = true;
      } else if (!everReceivedTelemetry) {
        text = "WAITING FOR DATA";
        className = "neutral";
        networkText = "BROKER + DEVICE ONLINE · WAITING FOR TELEMETRY";
        networkOk = null;
      } else {
        text = "DEVICE STALE";
        className = "offline";
        networkText = "BROKER CONNECTED · NO FRESH DATA";
        // Amber: the broker is healthy, but telemetry is not fresh.
        networkOk = null;
      }
    } else if (fresh && !latestWasRetained) {
      text = "DEVICE ONLINE";
      className = "online";
      networkText = "DEVICE + BROKER ONLINE";
      networkOk = true;
    } else if (fresh) {
      text = "LAST KNOWN";
      className = "neutral";
      networkText = "RETAINED SAMPLE · DEVICE NOT PUBLISHING";
      networkOk = null;
    } else if (everReceivedTelemetry) {
      text = "DEVICE STALE";
      className = "offline";
      networkText = "BROKER CONNECTED · NO FRESH DATA";
      networkOk = null;
    } else {
      text = "WAITING FOR DEVICE";
      className = "neutral";
      networkText = "BROKER CONNECTED · WAITING";
      networkOk = null;
    }

    pill.textContent = text;
    pill.className = `pill ${className}`;
    setHealth("networkStatus", networkText, networkOk);
    updateLastUpdateDisplay();
  }

  function pushSample(row, redraw = true) {
    const key = sampleKey(row);
    if (seenSamples.has(key)) return false;
    seenSamples.add(key);

    const parsed = receivedAtMs(row);
    sampleRows.push({
      key,
      id: row.id === null || row.id === undefined ? row.uptime_ms : row.id,
      received_at: row.received_at,
      label: parsed ? new Date(parsed).toLocaleTimeString() : "—",
      soil: Number(row.soil_pct),
      tank: Number(row.tank_pct),
      temp: row.temp_c == null ? null : Number(row.temp_c),
      humidity: row.humidity_pct == null ? null : Number(row.humidity_pct)
    });
    sampleRows.sort(compareSamples);

    if (sampleRows.length > MAX_SAMPLES) {
      const removed = sampleRows.splice(0, sampleRows.length - MAX_SAMPLES);
      for (const item of removed) seenSamples.delete(item.key);
    }
    if (redraw) updateCharts();
    return true;
  }

  function renderReading(r, options = {}) {
    if (!r) return;

    const retained = !!options.retained;
    const live = options.live !== false && !retained;

    const parsed = receivedAtMs(r);
    // Freshness is based on when the browser received the sample. Stored
    // timestamps are used when the sample comes from backend history.
    latestAt = options.useStoredTime ? (parsed || Date.now()) : Date.now();
    latestWasRetained = retained;
    lastUpdateText = parsed ? new Date(parsed).toLocaleTimeString() : new Date().toLocaleTimeString();
    everReceivedTelemetry = true;
    if (live) deviceStatus = "online";

    setText("soilValue", fmt(r.soil_pct));
    setMeter("soilBar", r.soil_pct);
    setText("tankValue", fmt(r.tank_pct));
    setMeter("tankBar", r.tank_pct);
    setText("tempValue", r.temp_c == null ? "—" : fmt(r.temp_c));
    setText("humidityValue", r.humidity_pct == null ? "—" : fmt(r.humidity_pct));
    setText("soilHint", r.soil_pct <= 30
      ? "Dry · automatic demand threshold"
      : r.soil_pct >= 45
        ? "Moist · automatic stop threshold"
        : "Within hysteresis band");
    setText("tankHint", r.tank_lockout
      ? "LOW LEVEL · SAFETY LOCKOUT"
      : "Water level sufficient");
    setText("dhtHint", r.dht_ok ? "DHT22 readings valid" : "DHT22 unavailable");
    setText("pumpState", r.pump === "ON" ? "Pump running" : "Pump stopped");
    setText("modeText", `Mode: ${r.mode}`);
    if (r.device) setText("deviceLabel", `DEVICE · ${String(r.device).split("-")[0].toUpperCase()}`);

    $("pumpBadge").textContent = r.pump;
    $("pumpBadge").className = `pill ${r.pump === "ON" ? "good" : "neutral"}`;
    $("pumpOrb").classList.toggle("on", r.pump === "ON");

    setHealth("tankSafety", r.tank_lockout ? "LOCKOUT" : "NORMAL", !r.tank_lockout);
    setHealth("sdStatus", r.sd_ok ? "AVAILABLE" : "UNAVAILABLE", r.sd_ok);
    setHealth("dhtStatus", r.dht_ok ? "HEALTHY" : "FAULT", r.dht_ok);

    pushSample(r);
    refreshConnectionDisplay();
  }

  let waterChart;
  let climateChart;

  function initCharts() {
    if (!window.Chart) {
      console.error("Chart.js failed to load; charts are unavailable.");
      return;
    }
    const common = {
      responsive: true,
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: "#b7cacc", usePointStyle: true } } },
      scales: {
        x: { ticks: { color: "#78959a", maxTicksLimit: 7 }, grid: { color: "#203a42" } },
        y: { min: 0, max: 100, ticks: { color: "#78959a" }, grid: { color: "#203a42" } }
      }
    };

    waterChart = new Chart($("waterChart"), {
      type: "line",
      data: {
        labels: [],
        datasets: [
          { label: "Soil %", data: [], borderColor: "#5ed6c2", backgroundColor: "#5ed6c222", tension: 0.3 },
          { label: "Tank %", data: [], borderColor: "#58b8e8", backgroundColor: "#58b8e822", tension: 0.3 }
        ]
      },
      options: common
    });

    climateChart = new Chart($("climateChart"), {
      type: "line",
      data: {
        labels: [],
        datasets: [
          { label: "Temperature °C", data: [], borderColor: "#f3bd67", tension: 0.3, yAxisID: "y" },
          { label: "Humidity %", data: [], borderColor: "#9b91ed", tension: 0.3, yAxisID: "y1" }
        ]
      },
      options: {
        ...common,
        scales: {
          ...common.scales,
          y: { ...common.scales.y, min: -10, max: 100 },
          y1: {
            position: "right",
            min: 0,
            max: 100,
            grid: { drawOnChartArea: false },
            ticks: { color: "#78959a" }
          }
        }
      }
    });
  }

  function updateCharts() {
    if (!waterChart || !climateChart) return;
    const labels = sampleRows.map(item => item.label);
    waterChart.data.labels = labels;
    waterChart.data.datasets[0].data = sampleRows.map(item => item.soil);
    waterChart.data.datasets[1].data = sampleRows.map(item => item.tank);
    waterChart.update("none");

    climateChart.data.labels = labels;
    climateChart.data.datasets[0].data = sampleRows.map(item => item.temp);
    climateChart.data.datasets[1].data = sampleRows.map(item => item.humidity);
    climateChart.update("none");
  }

  function eventKey(item) {
    if (item.uptime_ms !== null && item.uptime_ms !== undefined) {
      return `u:${item.device || expectedDevice}|${item.uptime_ms}|${item.event || ""}|${item.detail || ""}`;
    }
    if (item.id !== null && item.id !== undefined) return `id:${item.id}`;
    return `e:${item.received_at || ""}|${item.event || ""}|${item.detail || ""}`;
  }

  function compareEventsDesc(a, b) {
    const ta = receivedAtMs(a);
    const tb = receivedAtMs(b);
    if (ta !== tb) return tb - ta;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  }

  function renderEvents() {
    const host = $("events");
    if (!host) return;
    host.replaceChildren();
    setText("eventCount", `${eventRows.length} event${eventRows.length === 1 ? "" : "s"}`);

    if (!eventRows.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No events received yet.";
      host.append(empty);
      return;
    }

    for (const item of eventRows) {
      const row = document.createElement("div");
      row.className = "event";
      const label = document.createElement("span");
      label.textContent = `${item.event || "EVENT"} · ${item.detail || ""}`;
      const time = document.createElement("small");
      time.textContent = formatTime(item);
      row.append(label, time);
      host.append(row);
    }
  }

  function addEvent(item) {
    if (!item) return;
    const key = eventKey(item);
    if (seenEvents.has(key)) return;
    seenEvents.add(key);

    eventRows.push(item);
    eventRows.sort(compareEventsDesc);
    if (eventRows.length > MAX_EVENTS) {
      const removed = eventRows.splice(MAX_EVENTS);
      for (const old of removed) seenEvents.delete(eventKey(old));
    }
    renderEvents();
  }

  function finiteRange(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
  }

  function validTelemetry(x) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return false;
    if (x.device !== expectedDevice) return false;
    if (!Number.isInteger(x.uptime_ms) || x.uptime_ms < 0) return false;
    if (!finiteRange(x.soil_pct, 0, 100) || !finiteRange(x.tank_pct, 0, 100)) return false;
    if (!(x.temp_c === null || finiteRange(x.temp_c, -40, 80))) return false;
    if (!(x.humidity_pct === null || finiteRange(x.humidity_pct, 0, 100))) return false;
    if (typeof x.dht_ok !== "boolean") return false;
    if (!["AUTO", "MANUAL"].includes(x.mode)) return false;
    if (typeof x.manual_request !== "boolean") return false;
    if (!["ON", "OFF"].includes(x.pump)) return false;
    if (typeof x.tank_lockout !== "boolean" || typeof x.sd_ok !== "boolean") return false;
    if (x.dht_ok && (x.temp_c === null || x.humidity_pct === null)) return false;
    return true;
  }

  function validEvent(x) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return false;
    if (x.device !== expectedDevice) return false;
    if (!Number.isInteger(x.uptime_ms) || x.uptime_ms < 0) return false;
    if (typeof x.event !== "string" || x.event.length === 0 || x.event.length > 40) return false;
    if (typeof x.detail !== "string" || x.detail.length > 120) return false;
    return true;
  }

  function payloadBytes(payload) {
    if (!payload) return 0;
    if (typeof payload.byteLength === "number") return payload.byteLength;
    if (typeof payload.length === "number") return payload.length;
    return 0;
  }

  function handleMessage(topic, payload, packet) {
    if (!payload || payloadBytes(payload) > MAX_PAYLOAD_BYTES) return;
    const retained = !!(packet && packet.retain);

    let text;
    try {
      text = new TextDecoder().decode(payload);
    } catch {
      return;
    }

    if (topic === topics.status) {
      const status = text.trim();
      if (status !== "online" && status !== "offline") return;
      deviceStatus = status;
      refreshConnectionDisplay();
      return;
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }

    if (topic === topics.telemetry) {
      if (!validTelemetry(data)) return;
      const signature = telemetrySignature(data);
      if (signature === lastTelemetrySignature) return;
      lastTelemetrySignature = signature;
      renderReading(
        { ...data, received_at: new Date().toISOString() },
        { retained, live: !retained }
      );
      return;
    }

    if (topic === topics.events) {
      if (!validEvent(data)) return;
      addEvent({ ...data, received_at: new Date().toISOString() });
    }
  }

  function connectBroker() {
    if (!root || !expectedDevice) {
      brokerError = "Invalid topic root";
      refreshConnectionDisplay();
      return;
    }
    if (!window.mqtt || typeof window.mqtt.connect !== "function") {
      brokerError = "MQTT library failed to load";
      refreshConnectionDisplay();
      return;
    }

    try {
      mqttClient = window.mqtt.connect(config.brokerUrl, {
        clientId: `hydrosync-web-${Math.random().toString(16).slice(2, 10)}`,
        clean: true,
        connectTimeout: 8000,
        reconnectPeriod: 3000,
        keepalive: 30
      });
    } catch (err) {
      brokerError = err && err.message ? err.message : "Connection failed";
      refreshConnectionDisplay();
      return;
    }

    mqttClient.on("connect", () => {
      brokerConnected = true;
      brokerError = "";
      mqttClient.subscribe(
        [topics.telemetry, topics.events, topics.status],
        { qos: 0 },
        err => {
          if (err) console.warn("MQTT subscribe failed:", err.message);
        }
      );
      refreshConnectionDisplay();
    });
    mqttClient.on("reconnect", () => {
      brokerConnected = false;
      refreshConnectionDisplay();
    });
    mqttClient.on("offline", () => {
      brokerConnected = false;
      refreshConnectionDisplay();
    });
    mqttClient.on("close", () => {
      brokerConnected = false;
      refreshConnectionDisplay();
    });
    mqttClient.on("error", err => {
      brokerConnected = false;
      brokerError = err && err.message ? err.message : "Connection failed";
      refreshConnectionDisplay();
    });
    mqttClient.on("message", handleMessage);
  }

  async function fetchJson(url, timeoutMs = 3500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function backendApiEnabled() {
    if (config.apiEnabled === true) return true;
    if (config.apiEnabled === false) return false;
    return ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
  }

  async function loadBackendHistory() {
    if (!backendApiEnabled()) return;
    if (backendHistoryStarted) return;
    backendHistoryStarted = true;

    try {
      const health = await fetchJson("/api/health", 6000);
      if (!health || health.ok !== true) return;

      const [historyData, latestData, eventData] = await Promise.all([
        fetchJson(`/api/history?limit=${MAX_SAMPLES}`),
        fetchJson("/api/latest"),
        fetchJson(`/api/events?limit=${MAX_EVENTS}`)
      ]);

      if (Number.isFinite(Number(latestData.stale_after_seconds))) {
        staleAfterSeconds = Number(latestData.stale_after_seconds);
      }
      if (latestData.status && ["online", "offline"].includes(latestData.status.status)) {
        deviceStatus = latestData.status.status;
      }
      if (!everReceivedTelemetry && latestData.reading) {
        const age = Date.now() - receivedAtMs(latestData.reading);
        const fresh = age >= 0 && age < staleAfterMs();
        renderReading(latestData.reading, {
          retained: !fresh,
          live: false,
          useStoredTime: true
        });
      }
      if (Array.isArray(historyData)) {
        historyData.slice().reverse().forEach(row => pushSample(row, false));
      }
      if (Array.isArray(eventData)) eventData.forEach(addEvent);
      updateCharts();
      refreshConnectionDisplay();
    } catch {
      // Static deployments such as Vercel have no /api endpoints. Live MQTT
      // telemetry above is unaffected.
    }
  }

  initCharts();
  connectBroker();
  loadBackendHistory();
  setInterval(refreshConnectionDisplay, 2000);
})();
