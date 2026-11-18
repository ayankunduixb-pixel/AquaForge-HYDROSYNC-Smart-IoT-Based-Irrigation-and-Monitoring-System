# Stage 4 architecture

1. ESP32 retains local Stage 2 control and Stage 3 SD logging.
2. ESP32 publishes telemetry and events to MQTT.
3. Node.js backend subscribes to the exact telemetry/events/status topics,
   validates payloads, rejects topic/device mismatches and writes SQLite.
4. The browser dashboard subscribes to the same MQTT topics over secure
   WebSocket for live data. It optionally reads SQLite history/events from the
   backend REST API when both are served from the same origin.
5. Browser only displays telemetry; it cannot publish pump commands.

Network outages must not disable local sensor reads, pump control or tank
interlock. The MQTT public broker is only for synthetic Wokwi demonstrations.

The dashboard uses only local browser assets: Chart.js and MQTT.js are vendored
under `backend/public/vendor/`, so no CDN is required. Because live data comes
directly from the broker, `backend/public/` can be deployed as a static site
(Vercel) without Node.js or SQLite. Retained telemetry is shown as the last
known sample and retained status drives the online/offline indicator. Chart
samples are deduplicated by device uptime, and REST history rows are
deduplicated by database ID or uptime.
