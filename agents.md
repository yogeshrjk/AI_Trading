# AGENTS.md — Developer & AI Agent Guide for TradingView Gemini Chart Companion

## 1. Project Overview

**TradingView Gemini Chart Companion** is a Chrome (Manifest V3) extension providing real-time, multi-timeframe TradingView chart analysis, web-grounded market news checks, structured trading signals (`BUY` / `SELL` / `WAIT` with Entry, Stop Loss, Take Profit, and Risk/Reward), and asset-aware position-size risk management inside a Chrome Side Panel.

### Critical Operational Boundary
- **NO TRADE EXECUTION**: The extension never clicks trading buttons, never executes orders, and never modifies outgoing WebSocket frames.
- **PASSIVE OBSERVATION ONLY**: It passively reads the shared TradingView tab via `getDisplayMedia`, extracts active symbol/exchange/timeframe/legend/WebSocket metadata from TradingView, and displays non-intrusive analysis and risk calculations.
- **NO FABRICATED DATA**: Never invent prices, indicator values, Stop Loss / Take Profit levels, exchange conversion rates, or news headlines. If required data is unavailable or setup quality is weak, return `WAIT`.

## 2. Directory Map

- `manifest.json`: MV3 permissions, CSP (`generativelanguage.googleapis.com`), TradingView content scripts.
- `background/service-worker.js`: Offscreen document lifecycle, storage security, TradingView tab script injection.
- `content/page-hook.js`: MAIN-world passive TradingView DOM legend/toolbar + `~m~...~m~` WebSocket observer.
- `content/content-relay.js`: ISOLATED-world relay sending `LIVE_CHART_UPDATE` messages to extension runtime.
- `shared/quote-decoder.mjs`: TradingView `~m~...~m~` packet decoder, symbol parser, exchange isolation, asset profile inference.
- `shared/core.mjs`: Timeframe normalization, market news prompt/parser, `validateTradePlan`, 7-factor `evaluateTradingViewConfluence`, `calculateRiskAndPositionSize`, `validateObservation`, `checkTradingViewSignalInvalidation`, `analyzeTradePatterns`.
- `shared/multi-timeframe.mjs`: `MultiTimeframeManager` — per-symbol/exchange/timeframe candle + analysis storage, availability coverage and HTF/LTF confirmation.
- `shared/market-structure.mjs`: `MarketStructureAnalyzer` — swing pivots, HH/HL/LH/LL, BOS/CHoCH, equal highs/lows, liquidity, FVG, order blocks and candlestick patterns.
- `shared/technical-analysis.mjs`: `TechnicalAnalysisEngine` — local EMA 20/50/100/200, RSI, MACD, ATR, Bollinger Bands, VWAP, volume and price-action evidence (explicitly labelled `local_ohlcv`, never a chart study).
- `shared/indicator-verification.mjs`: Six-state indicator verification (`NOT_REQUESTED`/`LOADING`/`APPLIED`/`VERIFIED`/`FAILED`/`UNAVAILABLE`) from multiple independent chart signals.
- `shared/signal-engine.mjs` / `shared/paper-trading.mjs`: Evidence-based BUY/SELL/WAIT planning and paper-only position/SL/TP monitoring with risk, duplicate and emergency-stop safeguards. Live execution is always disabled.
- `shared/tv-automation-plan.mjs` / `content/tv-automation.js`: Validated multi-timeframe exploration (timeframe switching, zoom, historical scroll) with visible cursor/ripple/HUD feedback and premium fallbacks. Chart drawing actions are disabled; AI predictions use structured sidebar levels.
- `offscreen/offscreen.js`: `gemini-3.8-live` WebSocket visual chart analyst + `gemini-3.5-flash-lite` (fallback `gemini-3.1-flash-lite`) Google Search news researcher.
- `sidepanel/`: Sidebar HTML, CSS, Lucide SVG icons (`icons.js`), tab capture (`capture.mjs`), and UI/risk controller (`panel.js`).
- `tests/`: Automated Node test suite (`npm test`).

## 3. Strict Invariants

1. **ZERO EMOJIS POLICY**: Zero unicode emojis anywhere in HTML, CSS, JS, logs, or UI strings. Use Lucide SVGs from `sidepanel/icons.js`.
2. **MODEL INTEGRITY**: Use Gemini 3 models only (`gemini-3.8-live`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`).
3. **MANIFEST V3 & CSP**: Only connect to `https://generativelanguage.googleapis.com`, `wss://generativelanguage.googleapis.com`, `https://news.google.com`, and `https://nfs.faireconomy.media` (public read-only news RSS and economic calendar feeds).
4. **STORAGE SECURITY**: Store `geminiKey` in `chrome.storage.local` with `accessLevel: "TRUSTED_CONTEXTS"`. Never log keys.
5. **PRICE & SYMBOL ISOLATION**: Never leak prices or signals across different TradingView symbols, exchanges, or timeframes.
6. **TIMEFRAME RESPECT**: Never hardcode 1-minute or 15-minute assumptions. The working timeframe is the active TradingView timeframe; exploration may visit other timeframes but must restore the working chart and report unavailable timeframes honestly.
7. **VERIFICATION HONESTY**: Locally calculated indicators are labelled `local_ohlcv` and are never reported as chart-applied indicators. Navigation actions are reported as verified only when a chart or event signal confirms them. The extension never creates chart drawings.

## 4. Verification

```bash
npm test
npm run check
```
