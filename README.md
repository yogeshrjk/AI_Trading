# TradingView Gemini Chart Companion

Chrome 116+ Manifest V3 extension for continuous multi-timeframe TradingView chart analysis, web-grounded market news context, BUY/SELL/WAIT trade plans (Entry, Stop Loss, Take Profit, Risk/Reward), and asset-aware position-size risk management in a Chrome Side Panel. It never executes trades or modifies TradingView traffic.

## Supported Markets & Timeframes

- **Markets**: Forex pairs (e.g. `AUD/JPY`), Indian equities & indices (`NSE:RELIANCE`, `BSE:TCS`, `NIFTY`), global stocks (`NASDAQ:AAPL`), commodities (`XAUUSD`, `USOIL`), and cryptocurrencies (`BINANCE:BTCUSDT`).
- **Timeframes**: Automatically respects whatever timeframe is selected on TradingView (`1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1D`, `1W`, `1MO`, etc.).

## Install and Use

1. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select this extension folder containing `manifest.json`.
2. Open the sidebar, click **Settings**, enter your Gemini API key, and click **Save key**.
3. Open a TradingView chart tab and click **Share tab** in the sidebar. Choose **Chrome Tab**, select your TradingView tab, and confirm **Share**.
4. The companion detects the active symbol, exchange, selected timeframe, live price, and visible indicators. With **AI Chart ON**, it explores relevant timeframes (switching, zooming, and restoring the working chart) and captures OHLCV candles. Multi-factor technical analysis (`gemini-3.8-live`) and current web-grounded market news (`gemini-3.5-flash-lite` with `gemini-3.1-flash-lite` fallback) then produce a disciplined **BUY**, **SELL**, or **WAIT** signal with entry, stop-loss, and take-profit levels shown in the sidebar. The extension creates no chart drawings and never executes trades.
5. Use the **Risk Management** card to enter your **Account Balance**, currency (`INR`, `USD`, `EUR`, `GBP`, `JPY`, `AUD`, `CAD`), and **Risk per Trade (%)** (`0.5%`, `1%`, `2%`, or custom). Account balance is strictly local for risk calculation and is not TradingView or broker account data.

## Development & Verification

No build step is needed. Run:

```bash
npm test
npm run check
```
