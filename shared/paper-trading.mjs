// PaperTradingEngine — simulated positions, SL/TP monitoring and safety rails.
// Live broker execution is intentionally not implemented and always disabled.

export const PAPER_MODE = "PAPER";
export const LIVE_EXECUTION_ENABLED = false;

const dayKey = (ts) => new Date(ts).toISOString().slice(0, 10);
const r = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);

export class PaperTradingEngine {
  constructor({
    maxRiskPerTradePct = 1,
    maxDailyLossPct = 3,
    maxOpenTrades = 3,
    minRiskReward = 1.2,
    duplicateWindowMs = 60_000
  } = {}) {
    this.maxRiskPerTradePct = Number.isFinite(maxRiskPerTradePct) ? maxRiskPerTradePct : 1;
    this.maxDailyLossPct = Number.isFinite(maxDailyLossPct) ? maxDailyLossPct : 3;
    this.maxOpenTrades = Number.isFinite(maxOpenTrades) ? maxOpenTrades : 3;
    this.minRiskReward = Number.isFinite(minRiskReward) ? minRiskReward : 1.2;
    this.duplicateWindowMs = Number.isFinite(duplicateWindowMs) ? duplicateWindowMs : 60_000;
    this.trades = [];
    this.closed = [];
    this.log = [];
    this.halted = false;
    this.dailyRealizedPnl = new Map();
    this.duplicates = new Map();
  }

  canExecuteLiveOrders() {
    return LIVE_EXECUTION_ENABLED;
  }

  #record(type, detail, timestamp) {
    const entry = { type, detail, mode: PAPER_MODE, liveExecutionEnabled: LIVE_EXECUTION_ENABLED, timestamp };
    this.log.push(entry);
    if (this.log.length > 120) this.log.shift();
    return entry;
  }

  #pnl(trade, amount) {
    const key = dayKey(trade.closedAt || Date.now());
    this.dailyRealizedPnl.set(key, (this.dailyRealizedPnl.get(key) || 0) + amount);
  }

  openTrade({ signal = {}, accountBalance = null, riskPercent = 1, timestamp = Date.now() } = {}) {
    const reject = (reason) => {
      this.#record("REJECTED", reason, timestamp);
      return { accepted: false, reason };
    };
    if (this.halted) return reject("Emergency stop active; new paper trades are disabled.");
    if (signal.action !== "BUY" && signal.action !== "SELL") return reject("Only BUY/SELL signals can open a paper trade.");
    const balance = Number(accountBalance);
    if (!Number.isFinite(balance) || balance <= 0) return reject("Account balance is required for position sizing.");
    const entry = Number(signal.entry?.price);
    const stopLoss = Number(signal.stopLoss);
    const tp1 = Number(signal.takeProfit1);
    if (![entry, stopLoss, tp1].every((n) => Number.isFinite(n) && n > 0)) return reject("Entry, stop loss and TP1 must be valid prices.");
    const riskPct = Number(riskPercent);
    if (!Number.isFinite(riskPct) || riskPct <= 0 || riskPct > this.maxRiskPerTradePct) {
      return reject(`Risk per trade ${riskPct}% exceeds the ${this.maxRiskPerTradePct}% limit.`);
    }
    const riskReward = Number(signal.riskReward);
    if (!Number.isFinite(riskReward) || riskReward < this.minRiskReward) {
      return reject(`Risk/reward ${riskReward} below minimum ${this.minRiskReward}.`);
    }
    if (this.trades.length >= this.maxOpenTrades) return reject(`Maximum ${this.maxOpenTrades} open paper trades reached.`);
    const dayLoss = this.dailyRealizedPnl.get(dayKey(timestamp)) || 0;
    if (dayLoss <= -(balance * this.maxDailyLossPct) / 100) {
      return reject(`Daily loss limit ${this.maxDailyLossPct}% reached.`);
    }
    const key = `${signal.instrument || ""}|${signal.timeframe || ""}|${signal.action}|${Math.round(entry * 1e4)}`;
    const lastAt = this.duplicates.get(key) || 0;
    if (lastAt > 0 && timestamp - lastAt <= this.duplicateWindowMs) return reject("Duplicate paper order blocked.");

    const stopDistance = Math.abs(entry - stopLoss);
    const riskAmount = (balance * riskPct) / 100;
    const unitsByRisk = riskAmount / stopDistance;
    const units = Math.min(unitsByRisk, balance / entry);
    const trade = {
      id: `paper_${timestamp}_${this.trades.length + this.closed.length + 1}`,
      mode: PAPER_MODE,
      liveExecutionEnabled: LIVE_EXECUTION_ENABLED,
      instrument: signal.instrument || "",
      exchange: signal.exchange || "",
      timeframe: signal.timeframe || "",
      direction: signal.action,
      entry: r(entry),
      stopLoss: r(stopLoss),
      takeProfit1: r(tp1),
      takeProfit2: signal.takeProfit2 != null && Number.isFinite(Number(signal.takeProfit2))
        ? r(Number(signal.takeProfit2))
        : null,
      units: r(units),
      riskPercent: r(riskPct),
      riskAmount: r(riskAmount),
      notional: r(units * entry),
      instrumentSpecAvailable: false,
      status: "OPEN",
      tp1Hit: false,
      openedAt: timestamp,
      duplicateKey: key
    };
    this.trades.push(trade);
    this.duplicates.set(key, timestamp);
    this.#record("OPENED", `${trade.id} ${trade.direction} ${trade.instrument} ${trade.entry}`, timestamp);
    return { accepted: true, trade };
  }

  monitor({ instrument = "", currentPrice = null, timestamp = Date.now() } = {}) {
    const price = Number(currentPrice);
    if (!Number.isFinite(price) || price <= 0) return [];
    const events = [];
    const remaining = [];
    for (const trade of this.trades) {
      if (instrument && trade.instrument !== instrument) { remaining.push(trade); continue; }
      const isBuy = trade.direction === "BUY";
      const hitSl = isBuy ? price <= trade.stopLoss : price >= trade.stopLoss;
      const hitTp2 = isBuy ? price >= trade.takeProfit2 : price <= trade.takeProfit2;
      const hitTp1 = isBuy ? price >= trade.takeProfit1 : price <= trade.takeProfit1;
      if (hitSl) {
        const outcome = { event: "STOP_LOSS", tradeId: trade.id, outcome: "LOSS", pnl: -trade.riskAmount, price: r(price), timestamp };
        trade.status = "HIT_SL";
        trade.closedAt = timestamp;
        this.#pnl(trade, outcome.pnl);
        this.closed.push(trade);
        this.#record("STOP_LOSS", `${trade.id} closed at ${price}`, timestamp);
        events.push(outcome);
        continue;
      }
      if (Number.isFinite(trade.takeProfit2) && hitTp2) {
        const pnl = trade.riskAmount * Math.abs(trade.takeProfit2 - trade.entry) / Math.abs(trade.entry - trade.stopLoss);
        const outcome = { event: "TAKE_PROFIT_2", tradeId: trade.id, outcome: "WIN", pnl: r(pnl), price: r(price), timestamp };
        trade.status = "HIT_TP2";
        trade.closedAt = timestamp;
        this.#pnl(trade, outcome.pnl);
        this.closed.push(trade);
        this.#record("TAKE_PROFIT_2", `${trade.id} closed at ${price}`, timestamp);
        events.push(outcome);
        continue;
      }
      if (hitTp1 && !trade.tp1Hit) {
        trade.tp1Hit = true;
        const pnl = trade.riskAmount * Math.abs(trade.takeProfit1 - trade.entry) / Math.abs(trade.entry - trade.stopLoss) * 0.5;
        this.#pnl(trade, pnl);
        this.#record("TAKE_PROFIT_1", `${trade.id} partial at ${price}`, timestamp);
        events.push({ event: "TAKE_PROFIT_1", tradeId: trade.id, outcome: "PARTIAL", pnl: r(pnl), price: r(price), timestamp });
      }
      remaining.push(trade);
    }
    this.trades = remaining;
    return events;
  }

  emergencyStop({ reason = "Emergency stop", currentPrice = null, timestamp = Date.now() } = {}) {
    this.halted = true;
    const price = Number(currentPrice);
    const closedIds = [];
    for (const trade of this.trades) {
      trade.status = "CLOSED_EMERGENCY";
      trade.closedAt = timestamp;
      if (Number.isFinite(price) && price > 0) {
        const pnl = (price - trade.entry) * trade.units * (trade.direction === "BUY" ? 1 : -1);
        this.#pnl(trade, pnl);
        trade.realizedPnl = r(pnl);
      }
      closedIds.push(trade.id);
      this.closed.push(trade);
    }
    this.trades = [];
    this.#record("EMERGENCY_STOP", `${reason}; closed ${closedIds.length} paper trade(s)`, timestamp);
    return { halted: true, reason, closedIds };
  }

  resume() {
    this.halted = false;
    this.#record("RESUMED", "Paper trading resumed", Date.now());
    return true;
  }

  getState() {
    const totalPnl = Array.from(this.dailyRealizedPnl.values()).reduce((a, b) => a + b, 0);
    return {
      mode: PAPER_MODE,
      liveExecutionEnabled: LIVE_EXECUTION_ENABLED,
      halted: this.halted,
      openTrades: this.trades.map((t) => ({ ...t })),
      closedTrades: this.closed.map((t) => ({ ...t })),
      totalRealizedPnl: r(totalPnl),
      dailyRealizedPnl: Object.fromEntries(this.dailyRealizedPnl),
      log: this.log.slice(-40)
    };
  }
}
