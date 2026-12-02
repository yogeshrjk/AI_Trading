// TradingView Gemini Chart Companion — Content Relay (ISOLATED world)
// Relays verified TradingView chart metadata, timeframes, and quotes from MAIN world to extension runtime.

(function () {
  if (typeof window === "undefined" || window.__tv_companion_relay_hooked__) return;
  window.__tv_companion_relay_hooked__ = true;

  window.addEventListener("message", function (event) {
    if (event.source !== window || !event.data || event.data.source !== "tradingview-live-feed") {
      return;
    }

    const quotes = Array.isArray(event.data.quotes) ? event.data.quotes : [];
    const activeInstrument = typeof event.data.activeInstrument === "string"
      ? event.data.activeInstrument.trim() : null;
    const activeExchange = typeof event.data.activeExchange === "string"
      ? event.data.activeExchange.trim() : null;
    const activeTimeframe = typeof event.data.activeTimeframe === "string"
      ? event.data.activeTimeframe.trim() : null;
    const currencyCode = typeof event.data.currencyCode === "string"
      ? event.data.currencyCode.trim() : null;
    const tvType = typeof event.data.tvType === "string"
      ? event.data.tvType.trim() : null;
    const tickSize = Number.isFinite(event.data.tickSize) ? event.data.tickSize : null;
    const ohlc = event.data.ohlc && typeof event.data.ohlc === "object" ? event.data.ohlc : null;
    const candleSeries = event.data.candleSeries &&
      typeof event.data.candleSeries === "object" &&
      Array.isArray(event.data.candleSeries.candles)
      ? event.data.candleSeries
      : null;
    const candleSeriesList = Array.isArray(event.data.candleSeriesList)
      ? event.data.candleSeriesList.filter((s) => s && typeof s === "object" && Array.isArray(s.candles) && s.candles.length > 0)
      : [];
    const visibleIndicators = Array.isArray(event.data.visibleIndicators)
      ? event.data.visibleIndicators.slice(0, 10) : [];
    const indicatorStates = Array.isArray(event.data.indicatorStates)
      ? event.data.indicatorStates.slice(0, 10) : [];
    const timeframeSource = typeof event.data.timeframeSource === "string"
      ? event.data.timeframeSource : null;

    const hasQuotes = quotes.length > 0;
    const hasCandles = Boolean((candleSeries && candleSeries.candles.length > 0) || candleSeriesList.length > 0);
    const hasInst = Boolean(activeInstrument && activeInstrument.length >= 1);
    const hasTf = Boolean(activeTimeframe && activeTimeframe.length >= 1);

    if (!hasQuotes && !hasCandles && !hasInst && !hasTf && visibleIndicators.length === 0 && indicatorStates.length === 0) return;

    try {
      chrome.runtime.sendMessage({
        type: "LIVE_CHART_UPDATE",
        quotes,
        candleSeries,
        candleSeriesList,
        activeInstrument: hasInst ? activeInstrument : null,
        activeExchange: activeExchange || null,
        activeTimeframe: hasTf ? activeTimeframe : null,
        timeframeSource,
        currencyCode,
        tvType,
        tickSize,
        ohlc,
        visibleIndicators,
        indicatorStates
      }).catch(() => {
        // Sidebar or offscreen may not be open yet
      });
    } catch (_) {}
  });

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "REQUEST_TV_SNAPSHOT") {
        try {
          window.postMessage({ source: "tradingview-live-feed-control", action: "SYNC" }, "*");
          sendResponse?.({ ok: true });
        } catch (_) {
          sendResponse?.({ ok: false });
        }
        return false;
      }
      return false;
    });
  }

  try {
    window.postMessage({ source: "tradingview-live-feed-control", action: "SYNC" }, "*");
  } catch (_) {}
})();
