/**
 * 병종별 전투력·기동력·보급 적재량 계산 모듈
 * 병종:
 * - 정예: 정예 기병(eliteCavalry), 정예 보병(eliteInfantry), 정예 궁병(eliteArchers)
 * - 일반: 일반 기병(cavalry), 일반 보병(infantry), 일반 궁병(archers)
 * - 보급: 보급병(supplyTroops) - 일반 보병보다 전투력이 현저히 낮으나 보급 수송 담당
 */

const TROOP_STATS = {
  cavalry:       { label: "일반 기병", speed: 1.45, atk: 1.35, def: 0.90, upkeep: 0.14, isElite: false },
  eliteCavalry:  { label: "정예 기병", speed: 1.52, atk: 1.92, def: 1.28, upkeep: 0.17, isElite: true  },
  infantry:      { label: "일반 보병", speed: 0.95, atk: 1.00, def: 1.35, upkeep: 0.10, isElite: false },
  eliteInfantry: { label: "정예 보병", speed: 1.02, atk: 1.42, def: 1.90, upkeep: 0.12, isElite: true  },
  archers:       { label: "일반 궁병", speed: 1.00, atk: 1.25, def: 0.75, upkeep: 0.10, isElite: false },
  eliteArchers:  { label: "정예 궁병", speed: 1.06, atk: 1.78, def: 1.08, upkeep: 0.12, isElite: true  },
  supplyTroops:  { label: "보급병",    speed: 0.78, atk: 0.25, def: 0.40, upkeep: 0.08, isElite: false }
};

const TROOP_KEYS = Object.keys(TROOP_STATS);
const SUPPLY_PER_TROOP = 6; // 보급병 1명당 수송 가능 군량

function normalizeComposition(comp = {}) {
  const out = {};
  for (const k of TROOP_KEYS) {
    out[k] = Math.max(0, Math.floor(Number(comp[k] || 0)));
  }
  return out;
}

function calcUnitStats(rawComp) {
  const comp = normalizeComposition(rawComp);
  let totalTroops = 0;
  let combatTroops = 0;
  let eliteTroops = 0;
  let attackPower = 0;
  let defensePower = 0;
  let speedSum = 0;
  let dailySupplyUse = 0;

  for (const k of TROOP_KEYS) {
    const count = comp[k];
    const st = TROOP_STATS[k];
    totalTroops += count;
    if (k !== "supplyTroops") combatTroops += count;
    if (st.isElite) eliteTroops += count;
    attackPower += count * st.atk;
    defensePower += count * st.def;
    speedSum += count * st.speed;
    dailySupplyUse += count * st.upkeep;
  }

  const maxSupplyCarry = comp.supplyTroops * SUPPLY_PER_TROOP + Math.round(combatTroops * 0.6);
  const convoyCapacity = comp.supplyTroops * SUPPLY_PER_TROOP;
  const speedFactor = totalTroops > 0 ? Number((speedSum / totalTroops).toFixed(2)) : 1.0;
  const eliteRatio = combatTroops > 0 ? Math.round((eliteTroops / combatTroops) * 100) : 0;

  return {
    totalTroops,
    combatTroops,
    eliteTroops,
    supplyTroops: comp.supplyTroops,
    eliteRatio,
    speedFactor,
    attackPower: Math.round(attackPower),
    defensePower: Math.round(defensePower),
    dailySupplyUse: Math.round(dailySupplyUse),
    maxSupplyCarry,
    convoyCapacity
  };
}

/**
 * 지형·병종 상성을 반영한 실전 전투력 산출
 */
function calcEffectiveCombatPower(unit, terrainMeta, general, deputy, isDefender, grandStrategyDebuff = 0) {
  const comp = normalizeComposition(unit.composition);
  const cavTotal = comp.cavalry + comp.eliteCavalry;
  const infTotal = comp.infantry + comp.eliteInfantry;
  const arcTotal = comp.archers + comp.eliteArchers;

  let cavMult = terrainMeta.cavalryBonus ?? 1.0;
  let infMult = 1.0;
  let arcMult = terrainMeta.archerBonus ?? 1.0;

  // 장수 특성 보너스
  const traits = [
    ...(general?.traits || []),
    ...(deputy?.traits || [])
  ].map((t) => t.id);

  if (traits.includes("xiliang_cavalry")) cavMult *= 1.18;
  if (traits.includes("sharpshooter")) arcMult *= 1.18;
  if (traits.includes("fierce_charge") && !isDefender) cavMult *= 1.15;
  if (traits.includes("iron_discipline") && isDefender) infMult *= 1.15;
  if (traits.includes("mountain_master") && terrainMeta.id === "MOUNTAIN") {
    infMult *= 1.15;
    arcMult *= 1.12;
  }
  if (traits.includes("terrain_master") && isDefender) {
    infMult *= 1.12;
    arcMult *= 1.1;
  }

  let rawPower = 0;
  if (isDefender) {
    rawPower +=
      (comp.cavalry * TROOP_STATS.cavalry.def + comp.eliteCavalry * TROOP_STATS.eliteCavalry.def) * cavMult +
      (comp.infantry * TROOP_STATS.infantry.def + comp.eliteInfantry * TROOP_STATS.eliteInfantry.def) * infMult +
      (comp.archers * TROOP_STATS.archers.def + comp.eliteArchers * TROOP_STATS.eliteArchers.def) * arcMult +
      comp.supplyTroops * TROOP_STATS.supplyTroops.def;
    rawPower *= terrainMeta.defBonus;
  } else {
    rawPower +=
      (comp.cavalry * TROOP_STATS.cavalry.atk + comp.eliteCavalry * TROOP_STATS.eliteCavalry.atk) * cavMult +
      (comp.infantry * TROOP_STATS.infantry.atk + comp.eliteInfantry * TROOP_STATS.eliteInfantry.atk) * infMult +
      (comp.archers * TROOP_STATS.archers.atk + comp.eliteArchers * TROOP_STATS.eliteArchers.atk) * arcMult +
      comp.supplyTroops * TROOP_STATS.supplyTroops.atk;
    rawPower *= terrainMeta.atkModifier;
  }

  // 장수 통솔/무력 보정
  const lead = general?.stats?.leadership || 75;
  const might = general?.stats?.might || 75;
  const genMult = 0.72 + (lead * 0.65 + might * 0.35) / 260;

  // 사기 & 보급 상태 보정
  const moraleMult = 0.45 + Math.max(0, Math.min(100, unit.morale ?? 80)) / 125;
  let supplyMult = 1.0;
  if ((unit.supplies || 0) <= 0) supplyMult = 0.48; // 군량 고갈 시 심각한 전투력 급락
  else if (!unit.supplyConnected) supplyMult = 0.85; // 보급선 차단 시 사기/전투력 저하

  // 대전략 복잡도 디버프 적용
  const gsMult = 1 - Math.min(35, Math.max(0, grandStrategyDebuff)) / 100;

  // 병종 조합 균형 보너스 (기병·보병·궁병 모두 일정 비율 이상이면 +6%)
  const combatSum = cavTotal + infTotal + arcTotal;
  const combinedArms =
    combatSum > 0 &&
    cavTotal / combatSum >= 0.1 &&
    infTotal / combatSum >= 0.2 &&
    arcTotal / combatSum >= 0.1
      ? 1.06
      : 1.0;

  return Math.max(10, Math.round(rawPower * genMult * moraleMult * supplyMult * gsMult * combinedArms));
}

/**
 * 전투 피해를 병종별 비율에 따라 분배 (전열 보병·기병 우선 피해, 패주/고립 시 보급병 피해 증가)
 */
function applyCasualties(unit, totalLoss, exposeSupply = false) {
  const comp = unit.composition;
  const stats = calcUnitStats(comp);
  if (stats.totalTroops <= 0 || totalLoss <= 0) return 0;

  const actualLoss = Math.min(stats.totalTroops, Math.round(totalLoss));
  const weights = {
    infantry: 1.35,
    eliteInfantry: 0.95,
    cavalry: 1.25,
    eliteCavalry: 0.9,
    archers: 0.85,
    eliteArchers: 0.65,
    supplyTroops: exposeSupply ? 1.45 : 0.35
  };

  let weightedSum = 0;
  for (const k of TROOP_KEYS) {
    weightedSum += (comp[k] || 0) * weights[k];
  }
  if (weightedSum <= 0) return 0;

  let removed = 0;
  for (const k of TROOP_KEYS) {
    if (comp[k] <= 0) continue;
    const share = (comp[k] * weights[k]) / weightedSum;
    const loss = Math.min(comp[k], Math.round(actualLoss * share));
    comp[k] -= loss;
    removed += loss;
  }

  // 반올림 잔여 보정
  let remain = actualLoss - removed;
  if (remain > 0) {
    for (const k of TROOP_KEYS) {
      if (remain <= 0) break;
      const cut = Math.min(comp[k], remain);
      comp[k] -= cut;
      remain -= cut;
      removed += cut;
    }
  }

  return removed;
}

module.exports = {
  TROOP_STATS,
  TROOP_KEYS,
  SUPPLY_PER_TROOP,
  normalizeComposition,
  calcUnitStats,
  calcEffectiveCombatPower,
  applyCasualties
};
