export const SCALPING_CONTEXT_REFRESH_MS = 60_000;
export const INTRADAY_CONTEXT_REFRESH_MS = 180_000;

export const TRADING_MODES = {
  SCALPING: {
    bias: "15m",
    context: "5m",
    entry: "1m",
    primary: "5m",
    required: ["15m", "5m", "1m"],
    refreshMs: SCALPING_CONTEXT_REFRESH_MS,
    staleAfterMs: { "15m": 120_000, "5m": 90_000, "1m": 60_000 }
  },
  INTRADAY: {
    bias: "1h",
    context: "15m",
    entry: "5m",
    primary: "5m",
    required: ["1h", "15m", "5m"],
    refreshMs: INTRADAY_CONTEXT_REFRESH_MS,
    staleAfterMs: { "1h": 300_000, "15m": 180_000, "5m": 90_000 }
  }
};

export function getTradingModeTimeframes(mode) {
  return TRADING_MODES[mode === "SCALPING" ? "SCALPING" : "INTRADAY"];
}
