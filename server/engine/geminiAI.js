const { hexDistanceByKey } = require("../map/hexMath");

/**
 * Google Gemini API 연동 및 현지 AI 지휘관 전술 추론 엔진
 * - GEMINI_API_KEY가 설정되어 있으면 Gemini (기본 gemini-2.5-flash)로 자연어 대전략 평가,
 *   명령 해석, 자율 전술 판단(공성전·화공·매복·보급로 차단·후퇴·진격), 사극풍 급보 보고서를 생성한다.
 * - API 키가 없거나 일시적 호출 오류/지연 시 즉시 정교한 내장 휴리스틱 전술 엔진으로 폴백한다.
 */

const DEFAULT_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const VALID_ACTIONS = new Set([
  "MARCH",
  "ATTACK",
  "SIEGE",
  "FIRE_ATTACK",
  "AMBUSH",
  "DEFEND",
  "RAID_SUPPLY",
  "RESUPPLY",
  "RETREAT"
]);

// 관리자 관전 대시보드용 실시간 Gemini 호출 통계
const geminiStats = {
  totalCalls: 0,
  successCalls: 0,
  fallbackCalls: 0,
  salvagedCalls: 0,
  lastModel: DEFAULT_MODEL,
  lastError: null,
  lastCallAt: null
};

function getGeminiStats() {
  return { ...geminiStats };
}

function salvagePartialJSON(raw) {
  if (!raw || typeof raw !== "string") return null;
  const actionMatch = raw.match(/"action"\s*:\s*"([A-Z_]+)"/);
  if (!actionMatch) return null;
  const targetMatch = raw.match(/"targetHex"\s*:\s*"(\d+,\d+)"/);
  const reasonMatch = raw.match(/"reasoning"\s*:\s*"([^"\n]{2,120})/);
  const reportMatch = raw.match(/"reportToHQ"\s*:\s*"([^"\n]{2,220})/);
  return {
    action: actionMatch[1],
    targetHex: targetMatch ? targetMatch[1] : null,
    reasoning: reasonMatch ? reasonMatch[1].trim() : "현지 전술 판단 완료",
    reportToHQ: reportMatch ? reportMatch[1].trim() : "전령으로 현장 작전 개시를 보고드리옵니다."
  };
}

async function callGeminiJSON(systemPrompt, userPrompt, apiKey, timeoutMs = 13000, responseSchema = null) {
  const key = apiKey || process.env.GEMINI_API_KEY;
  if (!key) return null;

  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  geminiStats.totalCalls += 1;
  geminiStats.lastModel = model;
  geminiStats.lastCallAt = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(key)}`;

    const generationConfig = {
      // thinking 토큰 + 한국어 JSON 출력이 중간에 절대 잘리지 않도록 충분한 상한 부여
      maxOutputTokens: 2048,
      responseMimeType: "application/json"
    };
    if (responseSchema) {
      generationConfig.responseSchema = responseSchema;
    }

    // Gemini 3.x / 4.x 모델은 thinkingLevel 사용 (flash-lite 계열은 MINIMAL 지원으로 응답 속도·비용 최적화)
    if (/gemini-(3|4)/i.test(model)) {
      const level = /flash-lite/i.test(model) ? "MINIMAL" : "LOW";
      generationConfig.thinkingConfig = { thinkingLevel: level };
    }

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const errMsg = `HTTP ${res.status}: ${errText.slice(0, 180)}`;
      geminiStats.fallbackCalls += 1;
      geminiStats.lastError = errMsg;
      console.warn(`[Gemini:${model}] ${errMsg}`);
      return null;
    }

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    // thought 요약 파트를 제외하고 최종 JSON 텍스트 파트 추출
    const textPart = parts.find((p) => !p.thought && typeof p.text === "string") || parts[0];
    const text = textPart?.text;
    if (!text) {
      geminiStats.fallbackCalls += 1;
      geminiStats.lastError = "Empty response content";
      return null;
    }

    const cleaned = text.replace(/^```json\s*/i, "").replace(/\s*```$/i, "").trim();
    try {
      const parsed = JSON.parse(cleaned);
      geminiStats.successCalls += 1;
      geminiStats.lastError = null;
      return parsed;
    } catch (parseErr) {
      // 혹시 문자열 끝부분이 미세하게 잘린 경우 핵심 필드 복구
      const salvaged = salvagePartialJSON(cleaned);
      if (salvaged) {
        geminiStats.successCalls += 1;
        geminiStats.salvagedCalls += 1;
        geminiStats.lastError = null;
        return salvaged;
      }
      geminiStats.fallbackCalls += 1;
      geminiStats.lastError = parseErr.message;
      console.warn(`[Gemini] JSON 파싱 폴백 전환: ${parseErr.message}`);
      return null;
    }
  } catch (err) {
    geminiStats.fallbackCalls += 1;
    geminiStats.lastError = err.message;
    console.warn(`[Gemini] 호출 폴백 전환: ${err.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const GRAND_STRATEGY_SCHEMA = {
  type: "OBJECT",
  properties: {
    complexityDebuff: { type: "INTEGER" },
    advisorNote: { type: "STRING" },
    strategicBias: {
      type: "OBJECT",
      properties: {
        aggression: { type: "NUMBER" },
        defense: { type: "NUMBER" },
        supplyRaid: { type: "NUMBER" },
        fireTactics: { type: "NUMBER" },
        siegeFocus: { type: "NUMBER" }
      },
      required: ["aggression", "defense", "supplyRaid", "fireTactics", "siegeFocus"]
    }
  },
  required: ["complexityDebuff", "advisorNote", "strategicBias"]
};

const COMMANDER_DECISION_SCHEMA = {
  type: "OBJECT",
  properties: {
    action: {
      type: "STRING",
      enum: ["MARCH", "ATTACK", "SIEGE", "FIRE_ATTACK", "AMBUSH", "DEFEND", "RAID_SUPPLY", "RESUPPLY", "RETREAT"]
    },
    targetHex: { type: "STRING" },
    reasoning: { type: "STRING" },
    reportToHQ: { type: "STRING" }
  },
  required: ["action", "targetHex", "reasoning", "reportToHQ"]
};

/**
 * 1) 대전략 복잡도 평가 및 전술 가중치 추출
 */
async function evaluateGrandStrategy(directive, faction, apiKey) {
  const fallback = heuristicEvaluateGrandStrategy(directive);
  const key = apiKey || process.env.GEMINI_API_KEY;
  if (!key) return fallback;

  const sys = `너는 삼국지 한중 공방전(217~219)의 수석 군사 참모다.
총사령관이 포고한 [대전략] 문장을 평가해 간결한 JSON으로만 답하라.
명확하고 간결할수록 complexityDebuff가 낮고(0~10), 모순되거나 지나치게 장황하면 높아진다(15~35).
advisorNote는 반드시 40자 이내 한국어 사극체 한 문장으로 작성하라.`;

  const prompt = `진영: ${faction === "SHU" ? "촉한(유비)" : "조위(조조)"}
포고된 대전략: "${directive}"`;

  const parsed = await callGeminiJSON(sys, prompt, key, 10000, GRAND_STRATEGY_SCHEMA);
  if (!parsed || typeof parsed.complexityDebuff !== "number") return fallback;

  const clampBias = (v) => Math.max(0.5, Math.min(1.8, Number(v) || 1.0));
  return {
    complexityDebuff: Math.max(0, Math.min(35, Math.round(parsed.complexityDebuff))),
    advisorNote: String(parsed.advisorNote || fallback.advisorNote).slice(0, 90),
    strategicBias: {
      aggression: clampBias(parsed.strategicBias?.aggression),
      defense: clampBias(parsed.strategicBias?.defense),
      supplyRaid: clampBias(parsed.strategicBias?.supplyRaid),
      fireTactics: clampBias(parsed.strategicBias?.fireTactics),
      siegeFocus: clampBias(parsed.strategicBias?.siegeFocus)
    },
    usedGemini: true
  };
}

function heuristicEvaluateGrandStrategy(directive = "") {
  const text = String(directive || "").trim();
  const len = text.length;
  const clauses = text.split(/[,.;·/]|그리고|또한|동시에|한편|하되/).filter((s) => s.trim().length > 0).length;

  let complexityDebuff = 0;
  if (len > 90) complexityDebuff += 14;
  else if (len > 55) complexityDebuff += 7;
  if (clauses >= 5) complexityDebuff += 12;
  else if (clauses >= 3) complexityDebuff += 5;

  // 모순 키워드 감지
  const hasAgg = /총공격|돌격|공성|진격|점령|속전|결전/.test(text);
  const hasDef = /수성|방어|사수|지켜|버텨|지구전/.test(text);
  if (hasAgg && hasDef && clauses >= 3) complexityDebuff += 6;
  complexityDebuff = Math.min(32, complexityDebuff);

  const bias = {
    aggression: hasAgg ? 1.45 : hasDef ? 0.75 : 1.05,
    defense: hasDef ? 1.45 : hasAgg ? 0.8 : 1.0,
    supplyRaid: /보급|병참|차단|후방|기습|유격|교란/.test(text) ? 1.6 : 1.0,
    fireTactics: /화공|불|화염|숲|매복|계략/.test(text) ? 1.6 : 1.0,
    siegeFocus: /공성|성채|관문|남정|양평|정군산|함락/.test(text) ? 1.5 : 1.0
  };

  let advisorNote = "간결하고 명확한 군령입니다. 휘하 장수들이 지체 없이 따를 것입니다.";
  if (complexityDebuff >= 20) {
    advisorNote = "지침이 지나치게 장황하거나 조건이 많아 현장 지휘관들의 혼선이 우려됩니다.";
  } else if (complexityDebuff >= 10) {
    advisorNote = "세부 조건이 다소 많으나 핵심 기조는 전달되었습니다.";
  }

  return {
    complexityDebuff,
    advisorNote,
    strategicBias: bias,
    usedGemini: false
  };
}

/**
 * 2) 현지 AI 지휘관 전술 의사결정 (명령 수신 해석 OR 명령 미도착 시 자율 판단)
 */
async function decideCommanderAction(ctx, apiKey) {
  const fallback = heuristicCommanderDecision(ctx);
  const key = apiKey || process.env.GEMINI_API_KEY;
  if (!key) return fallback;

  const sys = `너는 삼국지 한중 공방전(217~219) 현지에 파견된 AI 야전 지휘관이다.
총지휘부의 대전략, 방금 도착한 명령(또는 명령 미도착 시 자율 상황), 자신의 병종·보급 상태, 전장의 안개 속 관측된 적, 주변 성채 가중치, 적 보급로 취약 지점을 종합해 최적의 전술 행동을 JSON으로만 결정하라.

가능한 action 값:
- "MARCH": 지정 헥스로 행군/점령
- "ATTACK": 적 부대 격파를 위해 교전/추격
- "SIEGE": 적 성채/관문 공성전 수행
- "FIRE_ATTACK": 숲/적 진지/보급로에 화공 실행 (숲 지형과 고지력 장수에게 매우 강력)
- "AMBUSH": 숲/산악에서 매복 대기 (적이 접근하면 치명적 선제 타격)
- "DEFEND": 현재 거점/요충지 방어 및 사수
- "RAID_SUPPLY": 적 도로 보급선 후방으로 우회해 보급로 차단
- "RESUPPLY": 보급선 복귀 또는 아군 성채로 이동해 군량 보충
- "RETREAT": 병력/군량 위기 시 안전 거점으로 후퇴

반드시 후보 hexKey 중 하나(또는 현재 위치)를 targetHex로 선택하고 아래 JSON만 반환하라:
{
  "action": "위 action 중 하나",
  "targetHex": "col,row",
  "reasoning": "짧은 전술 판단 이유 (40자 이내)",
  "reportToHQ": "총사령관께 전령으로 올리는 현장 급보 (한국어 사극 군령체, 85자 이내)"
}`;

  const prompt = JSON.stringify({
    trigger: ctx.trigger, // "ORDER_RECEIVED" | "AUTONOMOUS"
    gameDay: Number(ctx.gameDay.toFixed(1)),
    commander: {
      name: ctx.general.name,
      deputy: ctx.deputy?.name || null,
      stats: ctx.general.stats,
      traits: ctx.general.traits.map((t) => t.name),
      personality: ctx.general.personality
    },
    unit: {
      unitName: ctx.unit.unitName,
      currentHex: ctx.unit.hexKey,
      currentTerrain: ctx.currentHexInfo.terrain,
      currentCastle: ctx.currentHexInfo.castleName || null,
      troops: ctx.unit.stats.totalTroops,
      eliteRatio: ctx.unit.stats.eliteRatio,
      composition: ctx.unit.composition,
      morale: Math.round(ctx.unit.morale),
      supplies: Math.round(ctx.unit.supplies),
      supplyDaysLeft: Number(ctx.supplyDaysLeft.toFixed(1)),
      supplyConnected: ctx.unit.supplyConnected,
      commandMode: ctx.unit.commandMode,
      standingOrder: ctx.unit.standingOrder
    },
    grandStrategy: ctx.grandStrategy.directive,
    incomingOrder: ctx.incomingOrder || null,
    visibleEnemies: ctx.visibleEnemies,
    nearbyStrategicCastles: ctx.nearbyCastles,
    enemySupplyRaidTargets: ctx.supplyRaidTargets,
    nearbyForestsAndMountains: ctx.tacticalTerrainCandidates,
    nearestFriendlySupplyCastle: ctx.nearestFriendlyCastle
  });

  const parsed = await callGeminiJSON(sys, prompt, key, 13000, COMMANDER_DECISION_SCHEMA);
  if (!parsed || !VALID_ACTIONS.has(parsed.action)) return fallback;

  const targetHex =
    typeof parsed.targetHex === "string" && ctx.validHexSet.has(parsed.targetHex)
      ? parsed.targetHex
      : fallback.targetHex;

  return {
    action: parsed.action,
    targetHex,
    reasoning: String(parsed.reasoning || fallback.reasoning).slice(0, 80),
    reportToHQ: String(parsed.reportToHQ || fallback.reportToHQ).slice(0, 160),
    usedGemini: true
  };
}

/**
 * 정교한 휴리스틱 현지 AI 지휘관 판단기 (API 키 미설정/폴백 시에도 고품질 전술 수행)
 */
function heuristicCommanderDecision(ctx) {
  const {
    trigger,
    general,
    deputy,
    unit,
    currentHexInfo,
    supplyDaysLeft,
    incomingOrder,
    visibleEnemies,
    nearbyCastles,
    supplyRaidTargets,
    tacticalTerrainCandidates,
    nearestFriendlyCastle,
    grandStrategy
  } = ctx;

  const bias = grandStrategy.strategicBias || {
    aggression: 1,
    defense: 1,
    supplyRaid: 1,
    fireTactics: 1,
    siegeFocus: 1
  };
  const intel = Math.max(general.stats.intelligence, deputy?.stats?.intelligence || 0);
  const comp = unit.composition;
  const cavRatio =
    unit.stats.totalTroops > 0
      ? (comp.cavalry + comp.eliteCavalry) / unit.stats.totalTroops
      : 0;
  const supRatio =
    unit.stats.totalTroops > 0 ? comp.supplyTroops / unit.stats.totalTroops : 0;

  // A. 방금 도착한 플레이어 명령 해석 (자연어 + 지정 목표 헥스)
  if (trigger === "ORDER_RECEIVED" && incomingOrder) {
    const text = String(incomingOrder.orderText || "");
    let targetHex = incomingOrder.targetHex || null;

    // 텍스트에서 성채 이름 자동 매칭
    if (!targetHex) {
      for (const c of nearbyCastles) {
        const shortName = c.name.replace(/\(.*\)/, "");
        if (text.includes(shortName)) {
          targetHex = c.hexKey;
          break;
        }
      }
    }

    // 화공 명령
    if (/화공|불|화염|소각|태워/.test(text)) {
      const fireTarget =
        targetHex ||
        visibleEnemies.find((e) => e.terrain === "FOREST" || e.distance <= 3)?.hexKey ||
        tacticalTerrainCandidates.find((t) => t.terrain === "FOREST")?.hexKey ||
        unit.hexKey;
      return {
        action: "FIRE_ATTACK",
        targetHex: fireTarget,
        reasoning: "군령에 따라 화공 기습 개시",
        reportToHQ: `말씀하신 군령을 받들었사옵니다! ${general.name}, 즉시 (${fireTarget}) 방면에 화공을 준비하여 적을 불태우겠나이다.`,
        usedGemini: false
      };
    }

    // 보급로 차단 명령
    if (/보급|차단|후방|교란|병참|기습/.test(text) && !/수송|운반|보충/.test(text)) {
      const raidTarget = targetHex || supplyRaidTargets[0]?.hexKey || nearbyCastles.find((c) => c.isEnemy)?.hexKey || unit.hexKey;
      return {
        action: "RAID_SUPPLY",
        targetHex: raidTarget,
        reasoning: "군령에 따라 적 보급선 후방 타격",
        reportToHQ: `명령 수령 완료! ${general.name} 부대가 (${raidTarget}) 적 보급로를 우회 기습하여 병참선을 끊겠나이다.`,
        usedGemini: false
      };
    }

    // 공성전 명령
    if (/공성|함락|성채|관문|돌파/.test(text)) {
      const siegeTarget =
        targetHex ||
        nearbyCastles.find((c) => c.isEnemy)?.hexKey ||
        unit.hexKey;
      return {
        action: "SIEGE",
        targetHex: siegeTarget,
        reasoning: "군령에 따라 적 거점 공성 돌입",
        reportToHQ: `${general.name}, 명을 받들어 (${siegeTarget}) 거점 공성전에 돌입하겠나이다!`,
        usedGemini: false
      };
    }

    // 매복 명령
    if (/매복|잠복|숨어|기다/.test(text)) {
      const ambushHex =
        targetHex ||
        tacticalTerrainCandidates.find((t) => t.terrain === "FOREST" || t.terrain === "MOUNTAIN")?.hexKey ||
        unit.hexKey;
      return {
        action: "AMBUSH",
        targetHex: ambushHex,
        reasoning: "지형지물을 활용한 매복 태세 전환",
        reportToHQ: `군령을 받들어 ${general.name} 부대가 (${ambushHex}) 험지에 매복하여 적을 기다리겠나이다.`,
        usedGemini: false
      };
    }

    // 후퇴 / 보급 보충 명령
    if (/후퇴|철수|퇴각|보충|보급받|귀환/.test(text)) {
      const safeHex = targetHex || nearestFriendlyCastle?.hexKey || unit.hexKey;
      return {
        action: /후퇴|철수|퇴각/.test(text) ? "RETREAT" : "RESUPPLY",
        targetHex: safeHex,
        reasoning: "군령에 따라 후방 복귀 및 재정비",
        reportToHQ: `${general.name}, 명에 따라 (${safeHex}) 아군 거점으로 이동하여 군량과 전열을 수습하겠나이다.`,
        usedGemini: false
      };
    }

    // 방어 / 사수 명령
    if (/방어|사수|수성|지켜|대기|주둔/.test(text)) {
      const defHex = targetHex || unit.hexKey;
      return {
        action: "DEFEND",
        targetHex: defHex,
        reasoning: "군령에 따라 지정 거점 사수",
        reportToHQ: `명령을 받들었사옵니다. ${general.name}, 목숨을 걸고 (${defHex}) 일대를 사수하겠나이다.`,
        usedGemini: false
      };
    }

    // 목표 헥스가 지정되었으면 공격/공성/행군 판단
    if (targetHex) {
      const enemyCastle = nearbyCastles.find((c) => c.hexKey === targetHex && c.isEnemy);
      const enemyUnit = visibleEnemies.find((e) => e.hexKey === targetHex);
      const action = enemyCastle ? "SIEGE" : enemyUnit ? "ATTACK" : "MARCH";
      return {
        action,
        targetHex,
        reasoning: `군령에 따라 (${targetHex}) 방면 ${action} 기동`,
        reportToHQ: `전령을 통해 명을 받았사옵니다! ${general.name} 휘하 전군, 즉시 (${targetHex})로 진격하나이다.`,
        usedGemini: false
      };
    }
  }

  // B. 자율 판단 모드 (명령이 제때 도착하지 않았거나, 현지 전권위임/상황 급변)
  // 1) 극심한 보급 고갈 또는 보급선 단절 시 생존 우선
  if (supplyDaysLeft < 4.5 || (!unit.supplyConnected && supplyDaysLeft < 7.5)) {
    if (nearestFriendlyCastle) {
      return {
        action: supplyDaysLeft < 2.5 ? "RETREAT" : "RESUPPLY",
        targetHex: nearestFriendlyCastle.hexKey,
        reasoning: `군량 부족(잔여 ${supplyDaysLeft.toFixed(1)}일)으로 보급선 재연결`,
        reportToHQ: `[자율 판단] ${general.name} 아뢰옵니다. 군량이 ${supplyDaysLeft.toFixed(
          1
        )}일분밖에 남지 않아 보급 확보를 위해 ${nearestFriendlyCastle.name} 방면으로 회군하나이다.`,
        usedGemini: false
      };
    }
  }

  // 2) 치중/보급 특화 부대이고 전선에 아군 주력이 보급 부족이면 지원 대기
  if (supRatio >= 0.3 && visibleEnemies.length === 0 && currentHexInfo.castleName) {
    return {
      action: "DEFEND",
      targetHex: unit.hexKey,
      reasoning: "치중대 보호 및 후방 보급 거점 경계",
      reportToHQ: `[자율 판단] ${general.name}, 치중 보급대가 노출되지 않도록 ${currentHexInfo.castleName}에서 보급선을 경계하며 후속 군령을 대기 중이옵니다.`,
      usedGemini: false
    };
  }

  // 3) 시야 내 적 발견 시: 화공 / 매복 / 결전 / 후퇴
  if (visibleEnemies.length > 0) {
    const nearestEnemy = visibleEnemies[0];

    // 고지력 지휘관 + 숲/목책에 있는 적 + 대전략 화공 성향 -> 화공!
    if (
      (nearestEnemy.terrain === "FOREST" || nearestEnemy.terrain === "CASTLE" || nearestEnemy.terrain === "ROAD") &&
      nearestEnemy.distance <= 3 &&
      intel >= 76 &&
      bias.fireTactics >= 1.0
    ) {
      return {
        action: "FIRE_ATTACK",
        targetHex: nearestEnemy.hexKey,
        reasoning: `${nearestEnemy.terrain} 지형의 적에게 화공 최적 조건 포착`,
        reportToHQ: `[자율 판단] ${general.name} 급보! (${nearestEnemy.hexKey}) ${nearestEnemy.terrain} 지대에서 적군(${nearestEnemy.unitName})을 포착, 화공으로 선제 타격을 감행하나이다!`,
        usedGemini: false
      };
    }

    // 전력 비교
    const powerRatio = unit.stats.totalTroops / Math.max(1000, nearestEnemy.estimatedTroops);
    if (powerRatio >= 0.9 / bias.aggression) {
      return {
        action: nearestEnemy.isInCastle ? "SIEGE" : "ATTACK",
        targetHex: nearestEnemy.hexKey,
        reasoning: `아군 우세 판단, 시야 내 적(${nearestEnemy.unitName}) 격파 시도`,
        reportToHQ: `[자율 판단] ${general.name} 보고! 전방에 적 ${nearestEnemy.unitName}(추정 ${nearestEnemy.estimatedTroops}명)이 출현하여 즉시 교전에 돌입하나이다.`,
        usedGemini: false
      };
    }

    // 열세 시 숲/산악 매복 또는 수성
    if (currentHexInfo.terrain === "CASTLE" || currentHexInfo.terrain === "MOUNTAIN" || currentHexInfo.terrain === "FOREST") {
      return {
        action: currentHexInfo.terrain === "CASTLE" ? "DEFEND" : "AMBUSH",
        targetHex: unit.hexKey,
        reasoning: "적 대군 포착, 험지 지형 이점을 살려 매복/방어",
        reportToHQ: `[자율 판단] ${general.name} 급보! 적 대군(${nearestEnemy.unitName})이 접근 중이나 지형 이점을 살려 매복·견수하며 증원을 기다리겠나이다.`,
        usedGemini: false
      };
    }
  }

  // 4) 적 보급로 후방 타격 기회 (기병 비율이 높거나 보급교란 특화 장수만 우선 수행)
  const isRaiderRole =
    cavRatio >= 0.36 ||
    general.traits?.some((t) => t.id === "raider" || t.id === "xiliang_cavalry");

  if (supplyRaidTargets.length > 0 && isRaiderRole && bias.supplyRaid >= 1.0) {
    // 장수별로 서로 다른 취약 보급 간선을 분담하도록 분산 선택
    const pickIdx = general.id.charCodeAt(0) % supplyRaidTargets.length;
    const bestRaid = supplyRaidTargets[pickIdx] || supplyRaidTargets[0];
    return {
      action: "RAID_SUPPLY",
      targetHex: bestRaid.hexKey,
      reasoning: `적 보급 간선(${bestRaid.edgeName}) 후방 취약 지점 차단`,
      reportToHQ: `[자율 판단] ${general.name} 아뢰옵니다. 적의 병참선인 ${bestRaid.edgeName}(${bestRaid.hexKey})가 허술함을 간파하여 기동 병력으로 보급로 차단에 나서겠나이다!`,
      usedGemini: false
    };
  }

  // 5) 맵 상 전략 가중치가 높은 적/중립 성채 공략 (공성·돌격 성향 장수 우선)
  const targetCastles = nearbyCastles
    .filter((c) => c.isEnemy || c.isNeutral)
    .map((c) => ({
      ...c,
      score:
        c.weight * (c.isEnemy ? bias.siegeFocus : 0.9) * bias.aggression -
        c.distance * 7.0
    }))
    .sort((a, b) => b.score - a.score);

  if (targetCastles.length > 0 && bias.aggression >= 0.85) {
    // 선봉/공성 장수는 가장 가까운 핵심 거점, 그 외는 상위 2개 거점 중 분산 공략
    const spreadIdx =
      targetCastles.length > 1 && general.preferredTactics?.includes("AMBUSH")
        ? 1
        : 0;
    const top = targetCastles[spreadIdx] || targetCastles[0];
    return {
      action: top.isEnemy ? "SIEGE" : "MARCH",
      targetHex: top.hexKey,
      reasoning: `전략 가중치 최우선 거점(${top.name}, 가중치 ${top.weight}) 확보 기동`,
      reportToHQ: `[자율 판단] 본영의 후속 군령이 닿지 않아 대전략에 따라 핵심 요충지 ${top.name}(${top.hexKey}) 확보를 위해 진군을 개시하나이다. — ${general.name}`,
      usedGemini: false
    };
  }

  // 6) 기본: 현재 요충지 수비 또는 전선 숲/산악 매복
  const ambushSpot = tacticalTerrainCandidates[0];
  if (bias.defense >= 1.15 && ambushSpot && ambushSpot.distance <= 3) {
    return {
      action: "AMBUSH",
      targetHex: ambushSpot.hexKey,
      reasoning: "대전략 수비 기조에 따라 요충지 인근 험지 매복",
      reportToHQ: `[자율 판단] ${general.name}, 대전략에 의거하여 (${ambushSpot.hexKey}) 험지에 매복진을 치고 적의 동태를 살피고 있사옵니다.`,
      usedGemini: false
    };
  }

  return {
    action: "DEFEND",
    targetHex: unit.hexKey,
    reasoning: "현 거점 경계 및 전선 안정 유지",
    reportToHQ: `[자율 판단] ${general.name}, 현재 (${unit.hexKey})에서 전열을 가다듬으며 전황을 감시 중이옵니다.`,
    usedGemini: false
  };
}

module.exports = {
  evaluateGrandStrategy,
  heuristicEvaluateGrandStrategy,
  decideCommanderAction,
  heuristicCommanderDecision,
  getGeminiStats
};
