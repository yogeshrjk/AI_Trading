import test from "node:test";
import assert from "node:assert/strict";
import {
  DECISION_MODEL,
  LIVE_MODEL,
  buildScalpDecisionQuestions,
  buildScalpDecisionInput,
  parseDecisionAnswers,
  buildLiveSystemInstruction,
  formatGeminiError
} from "../lib/gemini-scalp-server.mjs";

test("model constants match Gemini 4 Live and Gemini Decision 2", () => {
  assert.equal(DECISION_MODEL, "gemini-decision-2");
  assert.equal(LIVE_MODEL, "gemini-4-live");
});

test("buildScalpDecisionQuestions produces valid choice, noul, and score schemas", () => {
  const q = buildScalpDecisionQuestions();
  assert.equal(q.trade_action.type, "choice");
  assert.deepEqual(Object.keys(q.trade_action.criteria).sort(), ["buy", "sell", "wait"]);
  assert.equal(q.setup_valid.type, "noul");
  assert.equal(q.htf_alignment.type, "noul");
  assert.equal(q.reversal_risk.type, "noul");
  assert.equal(q.setup_quality.type, "score");
  assert.equal(q.setup_quality.criteria.length, 4);
  for (const key of Object.keys(q)) {
    assert.match(key, /^[A-Za-z0-9_-]{1,64}$/);
    assert.ok(q[key].instructions.length > 10);
  }
});

test("buildScalpDecisionInput serializes JSON cleanly and appends optional low-res JPEG", () => {
  const textOnly = buildScalpDecisionInput({
    symbol: "EUR/USD",
    entryTf: "1m",
    currentPrice: 1.0852
  });
  assert.equal(textOnly.length, 1);
  assert.equal(textOnly[0].type, "text");
  assert.ok(textOnly[0].text.includes("EUR/USD"));

  const withImg = buildScalpDecisionInput(
    { symbol: "XAU/USD" },
    "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
  );
  assert.equal(withImg.length, 2);
  assert.equal(withImg[1].type, "image");
  assert.equal(withImg[1].mime_type, "image/jpeg");
  assert.equal(withImg[1].resolution, "low");
  assert.equal(withImg[1].data, "/9j/4AAQSkZJRg==");
});

test("parseDecisionAnswers extracts calibrated probabilities and zero output tokens", () => {
  const parsed = parseDecisionAnswers({
    answers: {
      trade_action: {
        type: "choice",
        choice: "buy",
        confidence: 0.78,
        probabilities: { buy: 0.78, sell: 0.08, wait: 0.14 }
      },
      setup_valid: { type: "noul", noul: 0.84, confidence: 0.84 },
      htf_alignment: { type: "noul", noul: 0.91, confidence: 0.91 },
      reversal_risk: { type: "noul", noul: 0.22, confidence: 0.78 },
      setup_quality: {
        type: "score",
        score: 2.4,
        confidence: 0.72,
        probabilities: { "0": 0.02, "1": 0.08, "2": 0.38, "3": 0.52 },
        legend: {
          "0": "Avoid",
          "1": "Marginal",
          "2": "Actionable",
          "3": "High-conviction"
        }
      }
    },
    usage: { total_input_tokens: 412, total_output_tokens: 0 }
  });

  assert.equal(parsed.action, "BUY");
  assert.equal(parsed.actionConfidence, 0.78);
  assert.equal(parsed.probabilities.BUY, 0.78);
  assert.equal(parsed.setupValidProb, 0.84);
  assert.equal(parsed.htfAlignedProb, 0.91);
  assert.equal(parsed.reversalRiskProb, 0.22);
  assert.equal(parsed.qualityScore, 2.4);
  assert.equal(parsed.qualityLabel, "High-conviction");
  assert.equal(parsed.totalOutputTokens, 0);
  assert.equal(parseDecisionAnswers({}), null);
});

test("buildLiveSystemInstruction embeds snapshot context concisely", () => {
  const inst = buildLiveSystemInstruction({ symbol: "BTC/USD", entryTf: "1m", price: 98500 });
  assert.ok(inst.includes("Gemini Live 4"));
  assert.ok(inst.includes("BTC/USD"));
});

test("formatGeminiError simplifies raw Google API JSON errors", () => {
  const invalid = formatGeminiError(new Error('400 {"error":{"message":"API key not valid.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'));
  assert.equal(invalid, "GEMINI_API_KEY is invalid. Update it in Settings > Secrets.");
  const quota = formatGeminiError(new Error("RESOURCE_EXHAUSTED: too many requests"));
  assert.equal(quota, "Gemini API rate limit or quota reached. Try again shortly.");
  const custom = formatGeminiError(new Error('Status 400 Body: {"error":{"message":"Model unavailable right now."}}'));
  assert.equal(custom, "Model unavailable right now.");
});
