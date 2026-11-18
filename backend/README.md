# HYDROSYNC backend

Node.js 20+ (tested with Node.js 24), Express, MQTT, SQLite via
`better-sqlite3`, and a locally vendored Chart.js/MQTT.js dashboard.

```text
copy .env.example .env
npm install
npm test
npm start
```

Open `http://localhost:3000`. The server binds to `0.0.0.0` by default; set
`HOST=127.0.0.1` in `.env` to restrict it to this machine.

`public/` is also a standalone static dashboard. It connects to the broker
directly over `wss://` and can be deployed without this server. On Vercel,
`vercel.json` forces a static build from `public/`; the SQLite-backed REST
history is only available when the Express server is running locally or on a
long-running host. Configure the browser broker URL and topic root in
`public/config.js`.

See `../documentation/INSTALLATION.md` for the full setup and
`../documentation/TEST_PLAN.md` for acceptance tests.
