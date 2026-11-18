# Vendored browser assets

## Chart.js

- File: `chart.umd.min.js`
- Version: 4.4.8
- Source: <https://cdn.jsdelivr.net/npm/chart.js@4.4.8/dist/chart.umd.min.js>
- License: MIT (see `../../../THIRD_PARTY_LICENSES/chart.js/LICENSE.md`)
- SHA-384: `4FFE0A8125AE6443E8CE93F3EEB9E7A7FE650D29E963554F242A237F54BCD6E4C74B5137F2A80B7CC815B00791096738`

The file is served from this folder so the dashboard does not depend on a
public CDN. The previous CDN `<script>` tag also had an incorrect `integrity`
hash, which caused the browser to block Chart.js.

## MQTT.js

- File: `mqtt.min.js`
- Version: 5.16.1
- Source: <https://www.npmjs.com/package/mqtt/v/5.16.1> (`dist/mqtt.min.js`)
- License: MIT (see `../../../THIRD_PARTY_LICENSES/mqtt/LICENSE.md`)
- SHA-384: `8A545883FCE6D97A9469F2EF068195938D147CD467BD4918332F9EFC93E8E1882C151E97F50DE360492A1505EAB97E2B`

The browser bundle lets the static dashboard subscribe to the broker directly
over secure WebSocket, without a server-side MQTT connection.
