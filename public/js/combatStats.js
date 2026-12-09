// 클라이언트 병종 스탯 및 편제 프리셋 (서버 combatStats.js와 동일 기준)
window.TROOP_STATS = {
  cavalry:       { label: "일반 기병", speed: 1.45, atk: 1.35, def: 0.90, upkeep: 0.14, isElite: false },
  eliteCavalry:  { label: "정예 기병", speed: 1.52, atk: 1.92, def: 1.28, upkeep: 0.17, isElite: true  },
  infantry:      { label: "일반 보병", speed: 0.95, atk: 1.00, def: 1.35, upkeep: 0.10, isElite: false },
  eliteInfantry: { label: "정예 보병", speed: 1.02, atk: 1.42, def: 1.90, upkeep: 0.12, isElite: true  },
  archers:       { label: "일반 궁병", speed: 1.00, atk: 1.25, def: 0.75, upkeep: 0.10, isElite: false },
  eliteArchers:  { label: "정예 궁병", speed: 1.06, atk: 1.78, def: 1.08, upkeep: 0.12, isElite: true  },
  supplyTroops:  { label: "보급병",    speed: 0.78, atk: 0.25, def: 0.40, upkeep: 0.08, isElite: false }
};

window.SUPPLY_PER_TROOP = 6;

window.UNIT_PRESETS = {
  balanced:  { cavalry: 1000, eliteCavalry: 400,  infantry: 2200, eliteInfantry: 800,  archers: 1200, eliteArchers: 400,  supplyTroops: 800,  days: 15 },
  siege:     { cavalry: 400,  eliteCavalry: 0,    infantry: 3000, eliteInfantry: 1600, archers: 1800, eliteArchers: 1000, supplyTroops: 800,  days: 15 },
  raider:    { cavalry: 2400, eliteCavalry: 1400, infantry: 400,  eliteInfantry: 0,    archers: 600,  eliteArchers: 200,  supplyTroops: 600,  days: 12 },
  logistics: { cavalry: 400,  eliteCavalry: 0,    infantry: 1200, eliteInfantry: 0,    archers: 600,  eliteArchers: 0,    supplyTroops: 3000, days: 25 }
};

window.calcUnitCombatStats = function (comp = {}) {
  const keys = Object.keys(window.TROOP_STATS);
  let totalTroops = 0;
  let combatTroops = 0;
  let eliteTroops = 0;
  let attackPower = 0;
  let defensePower = 0;
  let speedSum = 0;
  let dailySupplyUse = 0;

  for (const k of keys) {
    const cnt = Math.max(0, Number(comp[k] || 0));
    const st = window.TROOP_STATS[k];
    totalTroops += cnt;
    if (k !== "supplyTroops") combatTroops += cnt;
    if (st.isElite) eliteTroops += cnt;
    attackPower += cnt * st.atk;
    defensePower += cnt * st.def;
    speedSum += cnt * st.speed;
    dailySupplyUse += cnt * st.upkeep;
  }

  const sup = Math.max(0, Number(comp.supplyTroops || 0));
  return {
    totalTroops,
    combatTroops,
    eliteTroops,
    supplyTroops: sup,
    eliteRatio: combatTroops > 0 ? Math.round((eliteTroops / combatTroops) * 100) : 0,
    speedFactor: totalTroops > 0 ? Number((speedSum / totalTroops).toFixed(2)) : 1.0,
    attackPower: Math.round(attackPower),
    defensePower: Math.round(defensePower),
    dailySupplyUse: Math.round(dailySupplyUse),
    convoyCapacity: sup * window.SUPPLY_PER_TROOP,
    maxSupplyCarry: sup * window.SUPPLY_PER_TROOP + Math.round(combatTroops * 0.6)
  };
};

// Odd-r 육각 거리 계산 (전령 ETA 예측용)
window.calcHexDistance = function (keyA, keyB) {
  if (!keyA || !keyB || keyA === keyB) return 0;
  const [c1, r1] = keyA.split(",").map(Number);
  const [c2, r2] = keyB.split(",").map(Number);
  const x1 = c1 - ((r1 - (r1 & 1)) >> 1);
  const z1 = r1;
  const y1 = -x1 - z1;
  const x2 = c2 - ((r2 - (r2 & 1)) >> 1);
  const z2 = r2;
  const y2 = -x2 - z2;
  return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2), Math.abs(z1 - z2));
};
