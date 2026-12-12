# Flexbar API Quota Bars

AI API quota bars for the ENIAC Flexbar, drawn on a wide home-page key. Refreshes every 60 seconds.

Rows:
- **MM 5h** — MiniMax coding-plan 5-hour window, % remaining + reset countdown (live from api.minimax.io; key read at runtime from `~/.hermes/.env`, never stored in this repo). Pulses red under 20% remaining.
- **Gemini** — Google Gemini API prepaid balance + GCP credits (pushed value in data.json, not live)
- **Nous 7d** — Nous Portal free-tier tokens, last 7 days, elgo+zero total pushed by the collector in data.json (falls back to local Hermes state.db when the pushed value is >48h old)
- **DeepSeek** — DeepSeek balance USD (pushed value in data.json)

Bars shift green → amber → red as quota depletes. Amber dot = snapshot figure (Gemini/DeepSeek) is over 7 days old. Plain text labels on black.

## Install
Copy this folder to `~/Library/Application Support/FlexDesigner/data/plugins/com.jun.apiquota/` (canvas dependency required in node_modules), create your own data.json with deepseek_usd / gemini fields, restart FlexDesigner, drag the "API Quota Bars" key onto your bar and upload.

macOS only. Built for a personal Hermes setup; paths and providers are opinionated.
