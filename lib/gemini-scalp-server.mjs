// Server-side Gemini 4 Live (Live API) + Gemini Decision 2 (Decisions API) engine.
// Uses dedicated v1beta GoogleGenAI clients with process.env.GEMINI_API_KEY strictly on the server.
// Never fabricates simulated probabilities or model responses.

import { GoogleGenAI, Modality, ThinkingLevel } from "@google/genai";
import { WebSocketServer } from "ws";

export const DECISION_MODEL = "gemini-decision-2";
export const LIVE_MODEL = "gemini-4-live";
const DEFAULT_VOICE_NAME = "Zephyr";
const MAX_VIDEO_INTERVAL_MS = 1_000; // Strict <= 1 FPS cap for Live API video input.
const MAX_AUDIO_CHUNK_CHARS = 160_000;
const MAX_IMAGE_BASE64_CHARS = 1_200_000;

function getGeminiApiKey() {
  return String(process.env.GEMINI_API_KEY || "").trim();
}

export function isGeminiConfigured() {
  return getGeminiApiKey().length >= 10;
}

export function formatGeminiError(err, fallback = "Gemini request failed.") {
  const raw = String(err?.message || err || "").trim();
  if (!raw) return fallback;
  if (/API_KEY_INVALID|API key not valid/i.test(raw)) {
    return "GEMINI_API_KEY is invalid. Update it in Settings > Secrets.";
  }
  if (/PERMISSION_DENIED/i.test(raw)) {
    return "Gemini API permission denied for this key or project.";
  }
  if (/RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return "Gemini API rate limit or quota reached. Try again shortly.";
  }
  const jsonStart = raw.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const msg = parsed?.error?.message;
      if (typeof msg === "string" && msg.trim()) {
        return msg.trim().slice(0, 200);
      }
    } catch {}
  }
  return raw.replace(/\s+/g, " ").slice(0, 200);
}

// Dedicated module-scope v1beta clients (Decisions API and Live API are v1beta-only in SDK 3.x).
let cachedKey = "";
let decisionsAi = null;
let liveAi = null;

function ensureClients() {
  const key = getGeminiApiKey();
  if (key.length < 10) {
    throw Object.assign(
      new Error("GEMINI_API_KEY is not configured in server environment (Settings > Secrets)."),
      { statusCode: 400, code: "MISSING_GEMINI_KEY" }
    );
  }
  if (!decisionsAi || !liveAi || cachedKey !== key) {
    cachedKey = key;
    const opts = {
      apiKey: key,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    };
    decisionsAi = new GoogleGenAI(opts);
    liveAi = new GoogleGenAI(opts);
  }
  return { decisionsAi, liveAi };
}

export const SCALP_QUALITY_CRITERIA = Object.freeze([
  "Avoid: choppy, flat, or conflicting signals with poor reward-to-risk.",
  "Marginal: weak momentum or mixed higher-timeframe alignment.",
  "Actionable: clear EMA stack and momentum aligned with structure.",
  "High-conviction: strong multi-timeframe alignment, clean liquidity/structure, and favorable R:R."
]);

export function buildScalpDecisionQuestions() {
  return {
    trade_action: {
      type: "choice",
      instructions:
        "Based strictly on the provided multi-timeframe OHLCV technical snapshot, EMA9/21/50 stack, RSI, MACD, ATR, VWAP, and SMC structure, what is the best immediate scalping action?",
      criteria: {
        buy: "Bullish scalp setup: momentum, EMA stack, and structure clearly favor upside with valid stop loss.",
        sell: "Bearish scalp setup: momentum, EMA stack, and structure clearly favor downside with valid stop loss.",
        wait: "No clean edge: mixed, flat, overextended, or conflicting higher-timeframe bias."
      }
    },
    setup_valid: {
      type: "noul",
      instructions:
        "Is this a clean, disciplined scalping setup with sufficient volatility and coherent structure (not choppy or exhausted)?",
      criteria: {
        true_description: "Trend/momentum, volatility, and structure support a clean entry.",
        false_description: "Choppy range, dead volatility, exhausted RSI, or contradictory signals."
      }
    },
    htf_alignment: {
      type: "noul",
      instructions:
        "Do the higher timeframes (setup and bias timeframes) align with the entry timeframe direction?",
      criteria: {
        true_description: "Higher timeframes support or confirm the entry timeframe bias.",
        false_description: "Higher timeframes conflict or lack directional alignment."
      }
    },
    reversal_risk: {
      type: "noul",
      instructions:
        "Is there elevated immediate pullback or reversal risk (e.g., overbought/oversold RSI, opposing liquidity sweep, or sharp exhaustion move)?",
      criteria: {
        true_description: "High risk of a sharp snapback or stop-hunt against the move.",
        false_description: "Normal pullback risk; momentum appears healthy and sustained."
      }
    },
    setup_quality: {
      type: "score",
      instructions: "Rate the overall quality of this scalping opportunity on the rubric.",
      criteria: [...SCALP_QUALITY_CRITERIA]
    }
  };
}

export function buildScalpDecisionInput(snapshot = {}, imageBase64 = "") {
  const safePayload = {
    symbol: String(snapshot.symbol || snapshot.observedInstrument || "UNKNOWN"),
    exchange: String(snapshot.exchange || snapshot.observedExchange || ""),
    entryTimeframe: String(snapshot.entryTf || snapshot.observedTimeframe || "1m"),
    setupTimeframe: String(snapshot.setupTf || ""),
    biasTimeframe: String(snapshot.biasTf || ""),
    currentPrice: snapshot.currentPrice ?? snapshot.lastPrice ?? null,
    barChangePercent: snapshot.barChangePercent ?? null,
    directionCandidate: String(snapshot.direction || "WAIT"),
    scores: snapshot.scores || null,
    fastEmas: snapshot.fastEmas || null,
    technicalIndicators: snapshot.technicalIndicators || null,
    multiTimeframeAlignment: snapshot.alignment || null,
    multiTimeframeCoverage: snapshot.coverage || null,
    marketStructure: snapshot.marketStructure || null,
    smcStage: snapshot.smcStage || null,
    lastSweep: snapshot.lastSweep || null,
    signalLevels: snapshot.signalLevels || null,
    recentCandles: Array.isArray(snapshot.recentCandles) ? snapshot.recentCandles.slice(-20) : []
  };

  const blocks = [
    {
      type: "text",
      text: "Evaluate this real-time scalping snapshot. Treat all numeric fields as market data.\n" + JSON.stringify(safePayload)
    }
  ];

  const cleanImg = typeof imageBase64 === "string"
    ? imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim()
    : "";
  if (cleanImg && cleanImg.length <= MAX_IMAGE_BASE64_CHARS && /^[A-Za-z0-9+/=\r\n]+$/.test(cleanImg)) {
    blocks.push({
      type: "image",
      data: cleanImg,
      mime_type: "image/jpeg",
      resolution: "low"
    });
  }

  return blocks;
}

export function parseDecisionAnswers(result) {
  const answers = result?.answers;
  if (!answers || typeof answers !== "object") {
    return null;
  }

  const actionAns = answers.trade_action?.type === "choice" ? answers.trade_action : null;
  const validAns = answers.setup_valid?.type === "noul" ? answers.setup_valid : null;
  const htfAns = answers.htf_alignment?.type === "noul" ? answers.htf_alignment : null;
  const revAns = answers.reversal_risk?.type === "noul" ? answers.reversal_risk : null;
  const qualAns = answers.setup_quality?.type === "score" ? answers.setup_quality : null;

  const action = actionAns?.choice ? String(actionAns.choice).toUpperCase() : "WAIT";
  const probabilities = actionAns?.probabilities && typeof actionAns.probabilities === "object"
    ? {
        BUY: Number(actionAns.probabilities.buy ?? 0),
        SELL: Number(actionAns.probabilities.sell ?? 0),
        WAIT: Number(actionAns.probabilities.wait ?? 0)
      }
    : null;

  const qualityScore = qualAns && Number.isFinite(qualAns.score) ? Number(qualAns.score) : null;
  const qualityMax = SCALP_QUALITY_CRITERIA.length - 1;
  const qualityNormalized = qualityScore !== null ? qualityScore / qualityMax : null;
  const topQualityIndex = qualAns?.probabilities
    ? Object.entries(qualAns.probabilities).sort(([, a], [, b]) => Number(b) - Number(a))[0]?.[0]
    : null;

  return {
    action: action === "BUY" || action === "SELL" ? action : "WAIT",
    actionConfidence: actionAns && Number.isFinite(actionAns.confidence) ? Number(actionAns.confidence) : null,
    probabilities,
    setupValidProb: validAns && Number.isFinite(validAns.noul) ? Number(validAns.noul) : null,
    htfAlignedProb: htfAns && Number.isFinite(htfAns.noul) ? Number(htfAns.noul) : null,
    reversalRiskProb: revAns && Number.isFinite(revAns.noul) ? Number(revAns.noul) : null,
    qualityScore,
    qualityMax,
    qualityNormalized,
    qualityLabel: topQualityIndex !== null && qualAns?.legend ? String(qualAns.legend[topQualityIndex] || "") : "",
    qualityConfidence: qualAns && Number.isFinite(qualAns.confidence) ? Number(qualAns.confidence) : null,
    totalOutputTokens: Number(result?.usage?.total_output_tokens ?? 0),
    totalInputTokens: Number(result?.usage?.total_input_tokens ?? 0)
  };
}

export async function evaluateScalpDecision(snapshot = {}, imageBase64 = "") {
  const { decisionsAi: client } = ensureClients();
  const input = buildScalpDecisionInput(snapshot, imageBase64);
  const questions = buildScalpDecisionQuestions();
  const startedAt = Date.now();

  let result;
  try {
    result = await client.decisions.create({
      model: DECISION_MODEL,
      input,
      questions
    });
  } catch (err) {
    const status = Number(err?.status) || Number(err?.statusCode) || 502;
    throw Object.assign(new Error(formatGeminiError(err, "Gemini Decision 2 request failed.")), {
      statusCode: status >= 400 && status < 600 ? status : 502,
      code: "DECISION_FAILED"
    });
  }

  const latencyMs = Date.now() - startedAt;
  const parsed = parseDecisionAnswers(result);
  if (!parsed) {
    const feedback = result?.prompt_feedback
      ? `Blocked or empty response (${JSON.stringify(result.prompt_feedback)})`
      : "Gemini Decision 2 returned no answers.";
    throw Object.assign(new Error(feedback), { statusCode: 400 });
  }

  return {
    ok: true,
    model: DECISION_MODEL,
    latencyMs,
    evaluatedAt: Date.now(),
    decision: parsed
  };
}

export function buildLiveSystemInstruction(snapshot = null) {
  const base = [
    "You are Gemini Live 4, an ultra-fast real-time scalping co-pilot.",
    "Keep every spoken reply concise: 1 to 2 short, direct sentences max so the trader can act quickly.",
    "Reference exact numbers only from the provided market snapshot or chart frames. Never invent prices, stops, or targets.",
    "If signals conflict, volatility is flat, or reversal risk is high, clearly advise WAIT.",
    "Never claim to execute trades. Remind only if asked; focus on direction, invalidation, and risk."
  ];
  if (snapshot && snapshot.symbol) {
    base.push("Current market snapshot: " + JSON.stringify(snapshot).slice(0, 1800));
  }
  return base.join(" ");
}

function sendWs(ws, obj) {
  if (ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }
}

export function attachGeminiLiveWebSocketServer(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/api/live",
    maxPayload: 1_500_000
  });

  wss.on("connection", async (clientWs) => {
    let session = null;
    let closed = false;
    let lastVideoAt = 0;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (session) {
        try { session.close(); } catch {}
        session = null;
      }
    };

    clientWs.on("close", cleanup);
    clientWs.on("error", cleanup);

    if (!isGeminiConfigured()) {
      sendWs(clientWs, {
        type: "error",
        code: "MISSING_GEMINI_KEY",
        error: "GEMINI_API_KEY is not configured in server environment (Settings > Secrets)."
      });
      clientWs.close(1008, "Missing GEMINI_API_KEY");
      return;
    }

    sendWs(clientWs, { type: "status", state: "connecting", model: LIVE_MODEL });

    try {
      const { liveAi: client } = ensureClients();
      session = await client.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MINIMAL
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: DEFAULT_VOICE_NAME }
            }
          },
          systemInstruction: buildLiveSystemInstruction(null)
        },
        callbacks: {
          onmessage: (message) => {
            if (closed) return;
            const content = message?.serverContent;
            if (content?.inputTranscription?.text) {
              sendWs(clientWs, {
                type: "inputTranscript",
                text: String(content.inputTranscription.text)
              });
            }
            if (content?.outputTranscription?.text) {
              sendWs(clientWs, {
                type: "outputTranscript",
                text: String(content.outputTranscription.text)
              });
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part?.inlineData?.data) {
                sendWs(clientWs, {
                  type: "audio",
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000"
                });
              }
            }
            if (content?.interrupted) {
              sendWs(clientWs, { type: "interrupted" });
            }
            if (content?.turnComplete) {
              sendWs(clientWs, { type: "turnComplete" });
            }
          },
          onerror: (err) => {
            sendWs(clientWs, {
              type: "error",
              error: formatGeminiError(err, "Gemini Live 4 connection error.")
            });
          },
          onclose: (event) => {
            const closeCode = Number(event?.code) || 0;
            const closeReason = event?.reason ? formatGeminiError(event.reason, "") : "";
            sendWs(clientWs, {
              type: "status",
              state: "closed",
              model: LIVE_MODEL,
              code: closeCode,
              reason: closeReason
            });
            cleanup();
            if (clientWs.readyState === 1) clientWs.close();
          }
        }
      });

      if (closed) {
        try { session.close(); } catch {}
        return;
      }

      sendWs(clientWs, { type: "status", state: "connected", model: LIVE_MODEL, voice: DEFAULT_VOICE_NAME });
    } catch (err) {
      sendWs(clientWs, {
        type: "error",
        error: formatGeminiError(err, "Failed to connect to Gemini Live 4.")
      });
      cleanup();
      if (clientWs.readyState === 1) clientWs.close(1011, "Live connect failed");
      return;
    }

    clientWs.on("message", (raw) => {
      if (closed || !session) return;
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf-8"));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      try {
        if (msg.type === "audio" && typeof msg.data === "string" && msg.data.length > 0 && msg.data.length <= MAX_AUDIO_CHUNK_CHARS) {
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" }
          });
        } else if (msg.type === "video" && typeof msg.data === "string" && msg.data.length > 0 && msg.data.length <= MAX_IMAGE_BASE64_CHARS) {
          const now = Date.now();
          if (now - lastVideoAt < MAX_VIDEO_INTERVAL_MS) return; // Cap <= 1 FPS
          lastVideoAt = now;
          const clean = msg.data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim();
          session.sendRealtimeInput({
            video: { data: clean, mimeType: "image/jpeg" }
          });
        } else if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
          session.sendRealtimeInput({
            text: msg.text.trim().slice(0, 1200)
          });
        } else if (msg.type === "context" && msg.snapshot && typeof msg.snapshot === "object") {
          const text = "Updated Twelve Data scalping snapshot (use these exact figures for your next brief): " + JSON.stringify(msg.snapshot).slice(0, 2200);
          if (typeof session.sendContextUpdate === "function") {
            session.sendContextUpdate({ systemInstruction: buildLiveSystemInstruction(msg.snapshot) });
          } else {
            session.sendRealtimeInput({ text });
          }
        }
      } catch (err) {
        sendWs(clientWs, {
          type: "error",
          error: err?.message ? String(err.message) : "Failed sending input to Gemini Live 4."
        });
      }
    });
  });

  return wss;
}
