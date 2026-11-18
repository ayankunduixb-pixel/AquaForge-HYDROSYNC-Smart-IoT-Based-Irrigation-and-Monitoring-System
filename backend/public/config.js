/*
 * HYDROSYNC dashboard configuration.
 *
 * The dashboard is a static site: it connects to the MQTT broker directly from
 * the browser over a secure WebSocket. No backend server is required for live
 * telemetry. Keep the topic root and device ID in sync with backend/.env and
 * firmware/AquaForge_HYDROSYNC_Stage4.ino.
 */
window.HYDROSYNC_CONFIG = {
  brokerUrl: "wss://broker.hivemq.com:8884/mqtt",
  topicRoot: "aquaforge/hydrosync/aqua5-479928426260819969",
  staleAfterSeconds: 20,
  historyLimit: 60,
  eventsLimit: 30,
  // "auto" probes /api only when the dashboard is served from localhost.
  // Set true when the Express backend serves this dashboard from another host.
  apiEnabled: "auto"
};
