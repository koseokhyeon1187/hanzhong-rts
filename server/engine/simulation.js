const {
  hexKey,
  parseHexKey,
  hexDistanceByKey,
  getNeighbors,
  getHexesInRadius,
  findHexPath
} = require("../map/hexMath");
const { buildHanzhongMap } = require("../map/hanzhongMap");
const {
  GENERALS,
  INITIAL_ARMIES,
  INITIAL_HQ_RESERVES,
  CAO_CAO_EXPEDITION_ARMIES,
  CAO_CAO_EXPEDITION_RESERVES
} = require("../data/generals");
const {
  TROOP_KEYS,
  normalizeComposition,
  calcUnitStats,
  calcEffectiveCombatPower,
  applyCasualties
} = require("./combatStats");
const {
  computeFactionSupplyNetwork,
  findEnemySupplyRaidTargets
} = require("./supplyNetwork");
const {
  evaluateGrandStrategy,
  heuristicEvaluateGrandStrategy,
  decideCommanderAction
} = require("./geminiAI");

class MatchSimulation {
  constructor(matchId, options = {}) {
    this.matchId = matchId;
    this.map = buildHanzhongMap();
    this.realSecondsPerGameDay = Number(
      options.realSecondsPerGameDay || process.env.DEFAULT_REAL_SECONDS_PER_DAY || 60
    );
    this.mode = options.mode === "SOLO_AI" ? "SOLO_AI" : "PVP";
    this.geminiApiKey = options.geminiApiKey || process.env.GEMINI_API_KEY || "";

    this.status = "WAITING"; // WAITING | RUNNING | ENDED
    this.paused = false; // 1인 대전(SOLO_AI) 전용 일시정지 플래그 (2인 PvP는 항상 false)
    this.winner = null;
    this.endReason = "";
    this.createdAt = Date.now();
    this.lastTickMs = Date.now();
    this.tickTimer = null;
    this.onBroadcast = options.onBroadcast || (() => {});

    // 참가 플레이어 (SHU, WEI)
    this.players = {
      SHU: null, // { playerId, nickname, isAI }
      WEI: null
    };

    this.seq = 1;
    this.initWorld();
  }

  setPaused(flag) {
    if (this.mode !== "SOLO_AI") {
      return { ok: false, reason: "일시정지는 1인 대전 모드에서만 사용할 수 있습니다." };
    }
    this.paused = !!flag;
    this.lastTickMs = Date.now();
    return { ok: true, paused: this.paused };
  }

  // 도로(보급로) vs 비도로 험지(산악·숲·강·평지) 기동 디버프 계산
  getUnitTerrainDebuff(unit) {
    const hex = this.map.hexes[unit.hexKey];
    if (!hex || hex.terrain === "ROAD" || hex.terrain === "CASTLE" || hex.hasBridge) {
      return {
        isOffRoad: false,
        terrain: hex?.terrain || "ROAD",
        supplyBurnMult: 1.0,
        moraleDrainPerDay: 0,
        speedMult: 1.0,
        label: null
      };
    }

    const comp = unit.composition || {};
    const total = Math.max(1, unit.stats?.totalTroops || 1);
    const cavRatio = ((comp.cavalry || 0) + (comp.eliteCavalry || 0)) / total;
    const gen = GENERALS[unit.commanderId];
    const hasMountainTrait = gen?.traits?.some((t) => t.id === "mountain_master" || t.id === "terrain_master");

    if (hex.terrain === "MOUNTAIN") {
      const speedMult = Number(Math.max(0.55, (hasMountainTrait ? 0.96 : 0.84) - cavRatio * 0.32).toFixed(2));
      return {
        isOffRoad: true,
        terrain: "MOUNTAIN",
        supplyBurnMult: hasMountainTrait ? 1.35 : 1.6,
        moraleDrainPerDay: hasMountainTrait ? 1.5 : 3.2,
        speedMult,
        label: "산악 험지 기동 (이속↓↓ · 군량+60% · 피로↑ · 방어↑)"
      };
    }
    if (hex.terrain === "RIVER") {
      return {
        isOffRoad: true,
        terrain: "RIVER",
        supplyBurnMult: 1.45,
        moraleDrainPerDay: 2.5,
        speedMult: Number(Math.max(0.55, 0.78 - cavRatio * 0.25).toFixed(2)),
        label: "무교량 강 도하 (이속↓↓ · 공격-28% · 군량+45%)"
      };
    }
    if (hex.terrain === "FOREST") {
      const speedMult = Number(Math.max(0.68, 0.92 - cavRatio * 0.2).toFixed(2));
      return {
        isOffRoad: true,
        terrain: "FOREST",
        supplyBurnMult: 1.25,
        moraleDrainPerDay: 0.9,
        speedMult,
        label: "숲 험지 기동 (이속↓ · 군량+25% · 은폐/화공)"
      };
    }
    // PLAIN (비도로 야지)
    return {
      isOffRoad: true,
      terrain: "PLAIN",
      supplyBurnMult: 1.1,
      moraleDrainPerDay: 0,
      speedMult: 0.94,
      label: "비도로 야지 기동 (보급로 이탈 · 군량+10%)"
    };
  }

  nextId(prefix) {
    return `${prefix}_${this.seq++}`;
  }

  initWorld() {
    const castles = {};
    for (const [id, c] of Object.entries(this.map.castles)) {
      castles[id] = {
        id,
        name: c.name,
        hexKey: c.hexKey,
        faction: c.faction,
        isHQ: !!c.isHQ,
        weight: c.weight,
        defense: c.maxDefense,
        maxDefense: c.maxDefense,
        supplies: c.initialSupplies,
        supplyProductionPerDay: c.supplyProductionPerDay
      };
    }

    const generalsState = {};
    for (const [id, g] of Object.entries(GENERALS)) {
      generalsState[id] = {
        id,
        loyalty: g.baseLoyalty,
        assignedUnitId: null,
        hexKey: g.faction === "SHU" ? this.map.castles.jiamengguan.hexKey : this.map.castles.changan.hexKey
      };
    }

    const units = {};
    for (const init of INITIAL_ARMIES) {
      const startCastle = this.map.castles[init.castleId];
      const comp = normalizeComposition(init.composition);
      const stats = calcUnitStats(comp);
      units[init.unitId] = {
        unitId: init.unitId,
        unitName: init.unitName,
        faction: init.faction,
        commanderId: init.commanderId,
        deputyId: init.deputyId,
        hexKey: startCastle.hexKey,
        prevHex: startCastle.hexKey,
        composition: comp,
        stats,
        morale: 88,
        supplies: init.supplies,
        supplyConnected: true,
        commandMode: init.commandMode,
        standingOrder: init.standingOrder,
        action: "DEFEND", // MARCH | ATTACK | SIEGE | FIRE_ATTACK | AMBUSH | DEFEND | RAID_SUPPLY | RESUPPLY | RETREAT
        targetHex: null,
        path: [],
        moveProgress: 0,
        ambushReady: false,
        convoyPayload: null, // { targetHex, amount, originHex }
        lastOrderReceivedDay: 1.0,
        lastReportSentDay: 1.0,
        nextAutonomyDay: 1.0 + (GENERALS[init.commanderId]?.patienceDays || 1.0) * 0.45,
        aiPending: false,
        fireCooldownDay: 0,
        lastCombatDay: 0,
        destroyed: false,
        knownExplored: new Set()
      };
      if (generalsState[init.commanderId]) {
        generalsState[init.commanderId].assignedUnitId = init.unitId;
        generalsState[init.commanderId].hexKey = startCastle.hexKey;
      }
      if (init.deputyId && generalsState[init.deputyId]) {
        generalsState[init.deputyId].assignedUnitId = init.unitId;
        generalsState[init.deputyId].hexKey = startCastle.hexKey;
      }
    }

    this.world = {
      gameDay: 1.0,
      durationDays: this.map.durationDays,
      castles,
      generalsState,
      units,
      hqReserves: {
        SHU: { ...INITIAL_HQ_RESERVES.SHU },
        WEI: { ...INITIAL_HQ_RESERVES.WEI }
      },
      grandStrategies: {
        SHU: {
          directive: "초기 대전략: 양평관과 정군산을 압박하고 하변 방면에서 보급선을 견제하라.",
          ...heuristicEvaluateGrandStrategy("양평관과 정군산을 압박하고 하변 방면에서 보급선을 견제하라."),
          updatedAtDay: 1.0
        },
        WEI: {
          directive: "초기 대전략: 한중 분지와 양평관을 사수하고 촉군의 서북 보급로를 차단하라.",
          ...heuristicEvaluateGrandStrategy("한중 분지와 양평관을 사수하고 촉군의 서북 보급로를 차단하라."),
          updatedAtDay: 1.0
        }
      },
      messengers: [], // 이동 중인 전령 (ORDER | REPORT | GRAND_STRATEGY | SUPPLY_ORDER)
      fires: {}, // hexKey -> { intensity, startedDay, faction }
      supplyNetworks: { SHU: null, WEI: null },
      combatEvents: [], // 최근 전투/화공 VFX 표식용 (지속시간 짧음)
      caoCaoExpedition: {
        arrived: false,
        scheduledDay: 60.0, // 중후반 제 60일 합류 (하후연 전사·남정 함락 시 조기 남하)
        accelerated: false,
        totalTroops: 100000
      }
    };

    // 진영별 사령부 인지 맵 (전장의 안개 + 전령 보고 기반 업데이트)
    this.hqIntel = {
      SHU: this.createEmptyIntel("SHU"),
      WEI: this.createEmptyIntel("WEI")
    };
    this.reportLogs = { SHU: [], WEI: [] };
    this.pendingReports = { SHU: [], WEI: [] };

    this.recomputeSupplyNetworks();
    this.seedInitialIntel("SHU");
    this.seedInitialIntel("WEI");
  }

  createEmptyIntel(faction) {
    return {
      faction,
      exploredHexes: {}, // hexKey -> { col, row, terrain, hasBridge, castleId, castleName, owner, defense, maxDefense, supplies, weight, fireIntensity, reportedAtDay }
      knownFriendlyUnits: {}, // unitId -> snapshot + reportedAtDay
      knownEnemyUnits: {}, // unitId -> { unitId, unitName, commanderName, hexKey, estimatedTroops, action, spottedAtDay, reportedAtDay }
      knownSupplyHexes: [],
      knownBlockedEdges: []
    };
  }

  getHQHexKey(faction) {
    return faction === "SHU"
      ? this.map.castles.jiamengguan.hexKey
      : this.map.castles.changan.hexKey;
  }

  seedInitialIntel(faction) {
    const hqHex = this.getHQHexKey(faction);
    const hqPos = parseHexKey(hqHex);
    // 본영 주변 반경 8 헥스 공개 (76x66 초대형 맵 기준)
    const hqVision = getHexesInRadius(hqPos.col, hqPos.row, 8, this.map.width, this.map.height);
    this.mergeHexesIntoIntel(faction, hqVision.map((h) => h.key), 1.0);

    // 개전 시 아군 초기 배치 부대 주변 반경 5 헥스 공개 (출진 보고 기준)
    for (const unit of Object.values(this.world.units)) {
      if (unit.faction !== faction) continue;
      const pos = parseHexKey(unit.hexKey);
      const localHexes = getHexesInRadius(pos.col, pos.row, 5, this.map.width, this.map.height);
      this.mergeHexesIntoIntel(faction, localHexes.map((h) => h.key), 1.0);
      this.recordFriendlyUnitInIntel(faction, unit, 1.0);
    }

    // 아군 보유 성채 주변(반경 3) 초기 인지
    for (const c of Object.values(this.world.castles)) {
      if (c.faction !== faction) continue;
      const pos = parseHexKey(c.hexKey);
      const area = getHexesInRadius(pos.col, pos.row, 3, this.map.width, this.map.height);
      this.mergeHexesIntoIntel(faction, area.map((h) => h.key), 1.0);
    }

    // 아군 보유 성채와 초기 보급선 중 이미 밝혀진 헥스 동기화
    this.refreshKnownSupplyIntel(faction);
  }

  mergeHexesIntoIntel(faction, hexKeys, reportedAtDay) {
    const intel = this.hqIntel[faction];
    for (const hk of hexKeys) {
      const hex = this.map.hexes[hk];
      if (!hex) continue;
      const castleState = hex.castleId ? this.world.castles[hex.castleId] : null;
      const fire = this.world.fires[hk];
      intel.exploredHexes[hk] = {
        key: hk,
        col: hex.col,
        row: hex.row,
        terrain: hex.terrain,
        hasBridge: hex.hasBridge,
        castleId: hex.castleId,
        castleName: castleState ? castleState.name : null,
        isHQ: castleState ? castleState.isHQ : false,
        owner: castleState ? castleState.faction : null,
        defense: castleState ? Math.round(castleState.defense) : null,
        maxDefense: castleState ? castleState.maxDefense : null,
        supplies: castleState ? Math.round(castleState.supplies) : null,
        weight: hex.weight,
        fireIntensity: fire ? Number(fire.intensity.toFixed(1)) : 0,
        reportedAtDay: Number(reportedAtDay.toFixed(2))
      };
    }
  }

  recordFriendlyUnitInIntel(faction, unit, reportedAtDay) {
    const intel = this.hqIntel[faction];
    const gen = GENERALS[unit.commanderId];
    const dep = unit.deputyId ? GENERALS[unit.deputyId] : null;
    if (unit.destroyed || unit.stats.totalTroops <= 0) {
      delete intel.knownFriendlyUnits[unit.unitId];
      return;
    }
    intel.knownFriendlyUnits[unit.unitId] = {
      unitId: unit.unitId,
      unitName: unit.unitName,
      faction: unit.faction,
      commanderId: unit.commanderId,
      commanderName: gen?.name || unit.commanderId,
      deputyName: dep?.name || null,
      loyalty: this.world.generalsState[unit.commanderId]?.loyalty ?? 90,
      traits: gen?.traits || [],
      hexKey: unit.hexKey,
      composition: { ...unit.composition },
      stats: { ...unit.stats },
      morale: Math.round(unit.morale),
      supplies: Math.round(unit.supplies),
      supplyConnected: unit.supplyConnected,
      commandMode: unit.commandMode,
      standingOrder: unit.standingOrder,
      action: unit.action,
      targetHex: unit.targetHex,
      ambushReady: unit.ambushReady,
      hasConvoy: !!unit.convoyPayload,
      reportedAtDay: Number(reportedAtDay.toFixed(2))
    };
  }

  refreshKnownSupplyIntel(faction) {
    const net = this.world.supplyNetworks[faction];
    const intel = this.hqIntel[faction];
    if (!net) return;
    // 본영이 이미 인지(탐색)한 헥스에 걸친 활성 보급선만 지도에 표시
    intel.knownSupplyHexes = net.activeSupplyHexes.filter((hk) => !!intel.exploredHexes[hk]);
    intel.knownBlockedEdges = net.blockedEdges
      .filter((be) => be.blockingHex && intel.exploredHexes[be.blockingHex])
      .map((be) => ({ ...be }));
  }

  recomputeSupplyNetworks() {
    this.world.supplyNetworks.SHU = computeFactionSupplyNetwork(this.map, this.world, "SHU");
    this.world.supplyNetworks.WEI = computeFactionSupplyNetwork(this.map, this.world, "WEI");

    for (const unit of Object.values(this.world.units)) {
      if (unit.destroyed) continue;
      const net = this.world.supplyNetworks[unit.faction];
      const st = net?.unitSupply?.[unit.unitId];
      unit.supplyConnected = !!(st && (st.connected || st.depotFallback));
      unit.supplyRateMultiplier = st ? st.supplyRateMultiplier : 0;
    }
  }

  // === 로비 및 플레이어 참가 ===
  joinPlayer(faction, playerId, nickname) {
    if (faction !== "SHU" && faction !== "WEI") {
      return { ok: false, reason: "잘못된 진영입니다." };
    }
    const existing = this.players[faction];
    if (existing && existing.playerId === playerId) {
      existing.nickname = nickname || existing.nickname;
      return {
        ok: true,
        rejoin: this.status === "RUNNING",
        waiting: this.status === "WAITING",
        faction
      };
    }
    if (existing && !existing.isAI && existing.playerId !== playerId) {
      return { ok: false, reason: `${faction === "SHU" ? "촉한" : "조위"} 진영은 이미 다른 지휘관이 선점했습니다.` };
    }

    this.players[faction] = { playerId, nickname: nickname || "무명 지휘관", isAI: false };

    // 1인 AI 대전 모드일 경우 반대 진영에 AI 총사령관 자동 배정
    if (this.mode === "SOLO_AI") {
      const opp = faction === "SHU" ? "WEI" : "SHU";
      this.players[opp] = {
        playerId: `ai_hq_${opp}`,
        nickname: opp === "SHU" ? "AI 유비 사령부" : "AI 조조 사령부",
        isAI: true
      };
    }

    if (this.players.SHU && this.players.WEI && this.status === "WAITING") {
      this.start();
      return { ok: true, started: true, faction };
    }

    return { ok: true, waiting: true, faction };
  }

  start() {
    if (this.status === "RUNNING") return;
    this.status = "RUNNING";
    this.lastTickMs = Date.now();

    this.pushReport(
      "SHU",
      "가맹관 본영",
      `한중 공방전 개전! 유비 공세군 총 8만(야전 5.5만 + 예비 2.5만)이 북상을 개시합니다. 조조의 10만 친정 본대가 중후반(제 60일 예정) 합류하기 전에 양평관·정군산·남정을 탈취하십시오!`,
      true
    );
    this.pushReport(
      "WEI",
      "장안 본영",
      `한중 공방전 개전! 현재 한중 주둔군은 총 5만(야전 3.8만 + 예비 1.2만)으로 수적 열세이나, 요충지를 장악하고 있습니다. 중후반(제 60일 예정) 조조 친정 본대 10만이 합류할 때까지 견수·보급 차단으로 버텨내십시오!`,
      true
    );

    this.tickTimer = setInterval(() => this.tick(), 1000);
  }

  stop(winner = "NONE", reason = "대전이 종료되었습니다.") {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.status = "ENDED";
    this.winner = winner;
    this.endReason = reason;
    this.onBroadcast("MATCH_ENDED", {
      matchId: this.matchId,
      winner,
      reason,
      finalDay: Number(this.world.gameDay.toFixed(1)),
      score: this.computeCampaignScore()
    });
  }

  pushReport(faction, origin, text, urgent = false) {
    const rep = {
      id: this.nextId("rep"),
      faction,
      day: Number(this.world.gameDay.toFixed(2)),
      origin,
      text,
      urgent
    };
    this.reportLogs[faction].unshift(rep);
    if (this.reportLogs[faction].length > 120) this.reportLogs[faction].pop();
    this.pendingReports[faction].push(rep);
  }

  // === 중후반 역사 증원: 조조 친정 본대 100,000명 합류 ===
  checkHistoricalReinforcements() {
    const exp = this.world.caoCaoExpedition;
    if (!exp || exp.arrived) return;

    // 하후연 부대 전멸 또는 남정(한중) 함락 시 조조 친정 본대 조기 출진!
    if (!exp.accelerated) {
      const xiahouDead = !!this.world.units.wei_xiahou_yuan?.destroyed;
      const nanzhengLost = this.world.castles.nanzheng?.faction === "SHU";
      if (xiahouDead || nanzhengLost) {
        const earlyDay = Math.min(exp.scheduledDay, Math.max(35.0, Number((this.world.gameDay + 8.0).toFixed(1))));
        exp.accelerated = true;
        if (earlyDay < exp.scheduledDay) {
          exp.scheduledDay = earlyDay;
          const cause = xiahouDead ? "하후연 도호장군 부대 괴멸" : "한중 남정 함락";
          this.pushReport(
            "WEI",
            "장안 특보",
            `[긴급 친정령] ${cause} 소식에 조조 승상이 격노하여 친정 본대 10만 명의 남하를 앞당겼사옵니다! (제 ${exp.scheduledDay}일 장안·동관 집결 예정)`,
            true
          );
          this.pushReport(
            "SHU",
            "북방 세작 급보",
            `[적정 특보] ${cause} 직후 조조가 직접 10만 친정 대군을 이끌고 관중으로 급파된다는 첩보가 입수되었사옵니다! (제 ${exp.scheduledDay}일경 도착 예상)`,
            true
          );
        }
      }
    }

    if (this.world.gameDay < exp.scheduledDay) return;

    // 조조 친정 본대 100,000명 도착! (친정 야전군 3개 65,000명 + 장안 예비 풀 +35,000명)
    exp.arrived = true;
    exp.arrivedDay = Number(this.world.gameDay.toFixed(1));

    // 예비 병력 풀 +35,000명 추가
    for (const k of TROOP_KEYS) {
      this.world.hqReserves.WEI[k] = (this.world.hqReserves.WEI[k] || 0) + (CAO_CAO_EXPEDITION_RESERVES[k] || 0);
    }

    // 장안/동관 군량 대량 보급 (+120,000)
    if (this.world.castles.changan.faction === "WEI") {
      this.world.castles.changan.supplies += 80000;
    }
    if (this.world.castles.tongguan.faction === "WEI") {
      this.world.castles.tongguan.supplies += 40000;
    }

    // 친정 야전군 3개 부대 (65,000명) 스폰
    for (const init of CAO_CAO_EXPEDITION_ARMIES) {
      let spawnCastle = this.map.castles[init.castleId];
      if (!spawnCastle || this.world.castles[init.castleId]?.faction !== "WEI") {
        spawnCastle =
          this.world.castles.changan?.faction === "WEI"
            ? this.map.castles.changan
            : this.map.castles.tongguan;
      }
      const comp = normalizeComposition(init.composition);
      const stats = calcUnitStats(comp);
      const targetCastle = this.map.castles[init.targetCastleId];

      const unit = {
        unitId: init.unitId,
        unitName: init.unitName,
        faction: "WEI",
        commanderId: init.commanderId,
        deputyId: init.deputyId,
        hexKey: spawnCastle.hexKey,
        prevHex: spawnCastle.hexKey,
        composition: comp,
        stats,
        morale: 95,
        supplies: init.supplies,
        supplyConnected: true,
        commandMode: init.commandMode,
        standingOrder: init.standingOrder,
        action: "MARCH",
        targetHex: targetCastle ? targetCastle.hexKey : spawnCastle.hexKey,
        path: [],
        moveProgress: 0,
        ambushReady: false,
        convoyPayload: null,
        lastOrderReceivedDay: this.world.gameDay,
        lastReportSentDay: this.world.gameDay,
        nextAutonomyDay: this.world.gameDay + 0.5,
        aiPending: false,
        fireCooldownDay: 0,
        lastCombatDay: 0,
        destroyed: false,
        knownExplored: new Set()
      };

      if (unit.targetHex !== unit.hexKey) {
        this.assignUnitPath(unit, unit.targetHex, false);
      }

      this.world.units[unit.unitId] = unit;
      if (this.world.generalsState[unit.commanderId]) {
        this.world.generalsState[unit.commanderId].assignedUnitId = unit.unitId;
        this.world.generalsState[unit.commanderId].hexKey = unit.hexKey;
      }
      if (unit.deputyId && this.world.generalsState[unit.deputyId]) {
        this.world.generalsState[unit.deputyId].assignedUnitId = unit.unitId;
        this.world.generalsState[unit.deputyId].hexKey = unit.hexKey;
      }
      this.recordFriendlyUnitInIntel("WEI", unit, this.world.gameDay);
    }

    this.recomputeSupplyNetworks();

    this.pushReport(
      "WEI",
      "장안 본영 · 조조 친정",
      `[10만 친정 대군 도착!] 조조 승상의 친정 본대 100,000명(조진·허저 호표중군 2.8만, 방덕 선봉철기 1.9만, 우금 대치중군 1.8만 + 예비 3.5만)과 군량 12만이 관중에 집결했사옵니다! 지금 즉시 한중 총반격을 명하십시오!`,
      true
    );
    this.pushReport(
      "SHU",
      "관중 세작 긴급 급보",
      `[대위기 경보!] 조조의 친정 본대 100,000명 대군이 마침내 장안과 동관에 도착해 포야도로 남하를 시작하였사옵니다! 정군산·양평관 험지를 사수하고 적 대군의 보급선을 끊어 맞서십시오!`,
      true
    );
  }

  // === 실시간 시뮬레이션 틱 (1초마다 실행) ===
  tick() {
    if (this.status !== "RUNNING") return;
    if (this.paused && this.mode === "SOLO_AI") {
      this.lastTickMs = Date.now();
      return;
    }

    const now = Date.now();
    const dtSec = Math.min(3.0, Math.max(0.2, (now - this.lastTickMs) / 1000));
    this.lastTickMs = now;
    const dtDays = dtSec / this.realSecondsPerGameDay;

    this.world.gameDay += dtDays;

    // 0. 중후반 조조 친정 본대 10만 합류 체크
    this.checkHistoricalReinforcements();

    // 1. 전령 이동 및 도착 처리 (명령 전달 & 보고 전달)
    this.updateMessengers(dtDays);

    // 2. 군량 생산, 보급선 재계산, 부대 군량 소비 및 보급 유입
    this.updateCastlesAndSupply(dtDays);

    // 3. 화공(불길) 지속 피해 및 숲 확산
    this.updateFires(dtDays);

    // 4. 부대 행군, 매복 발동, 교전, 공성전, 화공 실행
    this.updateUnits(dtDays);

    // 5. HQ 근접 직접 시야 갱신 (본영 반경 3 헥스는 전령 없이 즉시 갱신)
    this.updateLiveHQVision("SHU");
    this.updateLiveHQVision("WEI");

    // 6. 현지 AI 지휘관 자율 판단 트리거 (명령 미도착 / 위기 / 위임)
    this.triggerAutonomousCommanders();

    // 7. 1인 모드 상대 AI 총사령관 전략 업데이트
    if (this.mode === "SOLO_AI") {
      this.updateAISupremeCommander();
    }

    // 8. 오래된 전투 VFX 제거
    this.world.combatEvents = this.world.combatEvents.filter(
      (ev) => this.world.gameDay - ev.day < 0.35
    );

    // 9. 승리/패배/120일 종료 조건 체크
    this.checkEndConditions();

    // 10. 각 진영별 안개 필터링 상태 브로드캐스트
    if (this.status === "RUNNING") {
      this.onBroadcast("STATE_UPDATE");
    }
  }

  // === 전령 이동 및 도착 ===
  calcMessengerPath(fromHex, toHex) {
    return findHexPath(this.map, fromHex, toHex, (hexObj) => {
      const m = this.map.terrainMeta[hexObj.terrain];
      let cost = m ? m.messengerCost : 1.2;
      if (hexObj.hasBridge) cost = 0.7;
      if (this.world.fires[hexObj.key]?.intensity >= 2) cost += 1.5;
      return cost;
    });
  }

  dispatchMessenger({ faction, kind, fromHex, toHex, targetUnitId = null, payload = {}, label = "" }) {
    const pathRes = this.calcMessengerPath(fromHex, toHex);
    const path = pathRes ? pathRes.path : [fromHex, toHex];
    const baseSpeedHexPerDay = 26.0; // 76x66 초대형 맵 기준 (도로 기준 하루 약 40헥스)
    const estDays = pathRes ? pathRes.totalCost / baseSpeedHexPerDay : 0.3;

    const msg = {
      id: this.nextId("msg"),
      faction,
      kind, // ORDER | GRAND_STRATEGY | REPORT | SUPPLY_ORDER
      fromHex,
      toHex,
      currentHex: fromHex,
      targetUnitId,
      path,
      pathIndex: 0,
      stepProgress: 0,
      speed: baseSpeedHexPerDay,
      etaDays: Number(estDays.toFixed(2)),
      etaRealSec: Math.max(1, Math.round(estDays * this.realSecondsPerGameDay)),
      dispatchedAtDay: this.world.gameDay,
      label,
      payload
    };

    // 같은 헥스(본영 직할)이면 즉시 도착
    if (fromHex === toHex || path.length <= 1) {
      this.onMessengerArrived(msg);
      return msg;
    }

    this.world.messengers.push(msg);
    return msg;
  }

  updateMessengers(dtDays) {
    const remaining = [];

    for (const m of this.world.messengers) {
      // 명령 전령의 대상 부대가 이동했으면 목표 헥스 추적 갱신
      if ((m.kind === "ORDER" || m.kind === "GRAND_STRATEGY" || m.kind === "SUPPLY_ORDER") && m.targetUnitId) {
        const u = this.world.units[m.targetUnitId];
        if (!u || u.destroyed) continue; // 부대 전멸 시 전령 소멸
        if (u.hexKey !== m.toHex) {
          m.toHex = u.hexKey;
          const reroute = this.calcMessengerPath(m.currentHex, m.toHex);
          if (reroute) {
            m.path = reroute.path;
            m.pathIndex = 0;
            m.stepProgress = 0;
          }
        }
      }

      const nextIdx = m.pathIndex + 1;
      if (nextIdx >= m.path.length) {
        this.onMessengerArrived(m);
        continue;
      }

      const nextHexKey = m.path[nextIdx];
      const nextHex = this.map.hexes[nextHexKey];
      const stepCost = nextHex?.hasBridge
        ? 0.7
        : this.map.terrainMeta[nextHex?.terrain]?.messengerCost || 1.1;

      m.stepProgress += (m.speed * dtDays) / stepCost;
      while (m.stepProgress >= 1.0 && m.pathIndex + 1 < m.path.length) {
        m.stepProgress -= 1.0;
        m.pathIndex += 1;
        m.currentHex = m.path[m.pathIndex];
      }

      // 남은 예상 시간 갱신
      const remainHexes = Math.max(0, m.path.length - 1 - m.pathIndex);
      m.etaDays = Number((remainHexes / m.speed).toFixed(2));
      m.etaRealSec = Math.max(1, Math.round(m.etaDays * this.realSecondsPerGameDay));

      if (m.pathIndex >= m.path.length - 1) {
        this.onMessengerArrived(m);
      } else {
        remaining.push(m);
      }
    }

    this.world.messengers = remaining;
  }

  onMessengerArrived(m) {
    if (m.kind === "REPORT") {
      // 보고 전령이 본영(HQ)에 도착 -> 플레이어 맵(hqIntel) 업데이트!
      const p = m.payload || {};
      if (p.exploredHexes && p.exploredHexes.length > 0) {
        this.mergeHexesIntoIntel(m.faction, p.exploredHexes, p.snapshotDay || this.world.gameDay);
      }
      if (p.unitSnapshot) {
        const intel = this.hqIntel[m.faction];
        if (p.unitSnapshot.destroyed) {
          delete intel.knownFriendlyUnits[p.unitSnapshot.unitId];
        } else {
          intel.knownFriendlyUnits[p.unitSnapshot.unitId] = {
            ...p.unitSnapshot,
            reportedAtDay: Number((p.snapshotDay || this.world.gameDay).toFixed(2))
          };
        }
      }
      if (p.spottedEnemies && p.spottedEnemies.length > 0) {
        const intel = this.hqIntel[m.faction];
        for (const en of p.spottedEnemies) {
          intel.knownEnemyUnits[en.unitId] = {
            ...en,
            reportedAtDay: Number(this.world.gameDay.toFixed(2))
          };
        }
      }
      this.refreshKnownSupplyIntel(m.faction);
      if (p.reportText) {
        this.pushReport(m.faction, p.origin || "전선 전령", p.reportText, !!p.urgent);
      }
      return;
    }

    if (m.kind === "GRAND_STRATEGY") {
      const unit = this.world.units[m.targetUnitId];
      if (!unit || unit.destroyed) return;
      unit.nextAutonomyDay = Math.min(unit.nextAutonomyDay, this.world.gameDay + 0.12);
      this.sendUnitReportMessenger(
        unit,
        `[${unit.unitName}] 새 대전략 칙령을 수령하였사옵니다. 전군에 기조를 하달하겠나이다.`,
        false
      );
      return;
    }

    if (m.kind === "SUPPLY_ORDER") {
      const unit = this.world.units[m.targetUnitId];
      if (!unit || unit.destroyed) return;
      const { targetHex, requestedAmount } = m.payload;
      const castleId = this.map.castleByHex[unit.hexKey];
      const castle = castleId ? this.world.castles[castleId] : null;
      const maxCap = unit.stats.convoyCapacity;
      if (maxCap <= 0) {
        this.sendUnitReportMessenger(unit, `[수송 불가] 보급병이 편성되어 있지 않아 수송할 수 없사옵니다.`, true);
        return;
      }

      let loaded = Math.min(requestedAmount, maxCap);
      if (castle && castle.faction === unit.faction && castle.supplies > 0) {
        loaded = Math.min(loaded, Math.floor(castle.supplies));
        castle.supplies -= loaded;
      } else {
        loaded = Math.min(loaded, Math.max(0, Math.floor(unit.supplies - 1500)));
        unit.supplies -= loaded;
      }

      if (loaded <= 0) {
        this.sendUnitReportMessenger(unit, `[수송 실패] 현 거점에 적재할 여유 군량이 부족하옵니다.`, true);
        return;
      }

      unit.convoyPayload = { targetHex, amount: loaded, originHex: unit.hexKey };
      unit.action = "RESUPPLY";
      unit.targetHex = targetHex;
      unit.ambushReady = false;
      this.assignUnitPath(unit, targetHex, false);
      this.sendUnitReportMessenger(
        unit,
        `[보급 수송 개시] 보급병 ${unit.composition.supplyTroops.toLocaleString()}명이 군량 ${loaded.toLocaleString()}을 적재하고 (${targetHex}) 방면으로 출발하였사옵니다.`,
        false
      );
      return;
    }

    if (m.kind === "ORDER") {
      const unit = this.world.units[m.targetUnitId];
      if (!unit || unit.destroyed) return;
      const { commandMode, orderText, targetHex } = m.payload;
      if (commandMode) unit.commandMode = commandMode;
      if (orderText) unit.standingOrder = orderText;
      unit.lastOrderReceivedDay = this.world.gameDay;
      this.invokeCommanderDecision(unit, "ORDER_RECEIVED", { orderText, targetHex, commandMode });
    }
  }

  // 부대가 본영으로 보고 전령 파견 (시야 내 헥스·적 정보 동봉)
  sendUnitReportMessenger(unit, reportText, urgent = false) {
    const hqHex = this.getHQHexKey(unit.faction);
    const vision = this.getUnitVisionData(unit);
    unit.lastReportSentDay = this.world.gameDay;

    const gen = GENERALS[unit.commanderId];
    const dep = unit.deputyId ? GENERALS[unit.deputyId] : null;
    const hexInfo = this.map.hexes[unit.hexKey];
    const locName = hexInfo?.name || `(${unit.hexKey})`;

    const unitSnapshot = {
      unitId: unit.unitId,
      unitName: unit.unitName,
      faction: unit.faction,
      commanderId: unit.commanderId,
      commanderName: gen?.name || unit.commanderId,
      deputyName: dep?.name || null,
      loyalty: this.world.generalsState[unit.commanderId]?.loyalty ?? 90,
      traits: gen?.traits || [],
      hexKey: unit.hexKey,
      composition: { ...unit.composition },
      stats: { ...unit.stats },
      morale: Math.round(unit.morale),
      supplies: Math.round(unit.supplies),
      supplyConnected: unit.supplyConnected,
      commandMode: unit.commandMode,
      standingOrder: unit.standingOrder,
      action: unit.action,
      targetHex: unit.targetHex,
      ambushReady: unit.ambushReady,
      hasConvoy: !!unit.convoyPayload,
      destroyed: unit.destroyed
    };

    const exploredToShip = Array.from(new Set([...vision.visibleHexKeys, ...unit.knownExplored]));
    unit.knownExplored.clear();

    this.dispatchMessenger({
      faction: unit.faction,
      kind: "REPORT",
      fromHex: unit.hexKey,
      toHex: hqHex,
      label: `[보고 전령] ${gen?.name || unit.unitName} (${locName}) → 본영`,
      payload: {
        origin: `${unit.unitName} · ${locName}`,
        reportText,
        urgent,
        snapshotDay: this.world.gameDay,
        exploredHexes: exploredToShip,
        unitSnapshot,
        spottedEnemies: vision.spottedEnemies
      }
    });
  }

  getUnitVisionData(unit) {
    const pos = parseHexKey(unit.hexKey);
    const baseRadius = unit.composition.cavalry + unit.composition.eliteCavalry >= 1200 ? 6 : 5;
    const curHex = this.map.hexes[unit.hexKey];
    const radius = curHex?.terrain === "MOUNTAIN" ? baseRadius + 2 : baseRadius;
    const area = getHexesInRadius(pos.col, pos.row, radius, this.map.width, this.map.height);
    const visibleHexKeys = area.map((h) => h.key);
    const visibleSet = new Set(visibleHexKeys);

    const spottedEnemies = [];
    for (const other of Object.values(this.world.units)) {
      if (other.faction === unit.faction || other.destroyed || other.stats.totalTroops <= 0) continue;
      if (!visibleSet.has(other.hexKey)) continue;

      const dist = hexDistanceByKey(unit.hexKey, other.hexKey);
      const otherHex = this.map.hexes[other.hexKey];
      // 매복 중이거나 숲에 숨은 적은 2헥스 이내 근접해야 발견!
      if ((other.ambushReady || otherHex?.terrain === "FOREST") && dist > 2) continue;

      const noise = 0.88 + ((unit.unitId.length * 7 + Math.floor(this.world.gameDay * 10)) % 25) / 100;
      spottedEnemies.push({
        unitId: other.unitId,
        unitName: other.unitName,
        commanderName: GENERALS[other.commanderId]?.name || "적장",
        hexKey: other.hexKey,
        terrain: otherHex?.terrain || "PLAIN",
        isInCastle: otherHex?.terrain === "CASTLE",
        distance: dist,
        estimatedTroops: Math.round((other.stats.totalTroops * noise) / 100) * 100,
        action: other.action,
        spottedAtDay: Number(this.world.gameDay.toFixed(2))
      });
    }

    spottedEnemies.sort((a, b) => a.distance - b.distance);
    return { visibleHexKeys, spottedEnemies };
  }

  updateLiveHQVision(faction) {
    const hqHex = this.getHQHexKey(faction);
    const hqPos = parseHexKey(hqHex);
    const liveArea = getHexesInRadius(hqPos.col, hqPos.row, 7, this.map.width, this.map.height);
    const liveKeys = liveArea.map((h) => h.key);
    const liveSet = new Set(liveKeys);

    this.mergeHexesIntoIntel(faction, liveKeys, this.world.gameDay);
    for (const u of Object.values(this.world.units)) {
      if (u.destroyed) continue;
      if (u.faction === faction && liveSet.has(u.hexKey)) {
        this.recordFriendlyUnitInIntel(faction, u, this.world.gameDay);
      } else if (u.faction !== faction && liveSet.has(u.hexKey)) {
        this.hqIntel[faction].knownEnemyUnits[u.unitId] = {
          unitId: u.unitId,
          unitName: u.unitName,
          commanderName: GENERALS[u.commanderId]?.name || "적장",
          hexKey: u.hexKey,
          estimatedTroops: u.stats.totalTroops,
          action: u.action,
          spottedAtDay: Number(this.world.gameDay.toFixed(2)),
          reportedAtDay: Number(this.world.gameDay.toFixed(2))
        };
      }
    }
    this.refreshKnownSupplyIntel(faction);
  }

  // === 성채 군량 생산 & 도로 보급선 유통 ===
  updateCastlesAndSupply(dtDays) {
    this.recomputeSupplyNetworks();

    // 성채 군량 생산 및 수비도 자연 보수
    for (const c of Object.values(this.world.castles)) {
      if (c.faction === "SHU" || c.faction === "WEI") {
        c.supplies = Math.min(250000, c.supplies + c.supplyProductionPerDay * dtDays);
        if (c.defense < c.maxDefense) {
          c.defense = Math.min(c.maxDefense, c.defense + 1.8 * dtDays);
        }
      }
    }

    // 도로 보급선(Dijkstra)을 통한 본영 -> 연결 성채 -> 전선 부대 자동 보급 유통
    for (const faction of ["SHU", "WEI"]) {
      const hqId = faction === "SHU" ? "jiamengguan" : "changan";
      const hqCastle = this.world.castles[hqId];
      const net = this.world.supplyNetworks[faction];
      if (!hqCastle || hqCastle.faction !== faction || !net) continue;

      for (const cId of Object.keys(net.connectedCastles)) {
        if (cId === hqId) continue;
        const c = this.world.castles[cId];
        if (c.supplies < 18000 && hqCastle.supplies > 12000) {
          const flow = Math.min(1100 * dtDays, hqCastle.supplies - 10000);
          if (flow > 0) {
            hqCastle.supplies -= flow;
            c.supplies += flow * 0.92; // 장거리 수송 손실 8%
          }
        }
      }
    }

    // 부대 군량 소비 및 보급 유입/아사 판정
    for (const unit of Object.values(this.world.units)) {
      if (unit.destroyed) continue;
      unit.stats = calcUnitStats(unit.composition);
      if (unit.stats.totalTroops <= 0) {
        unit.destroyed = true;
        continue;
      }

      const tDebuff = this.getUnitTerrainDebuff(unit);
      unit.terrainDebuff = tDebuff.label;

      const burn = unit.stats.dailySupplyUse * tDebuff.supplyBurnMult * dtDays;
      unit.supplies = Math.max(0, unit.supplies - burn);

      // 비도로 험지 강행군 피로 누적 (산악·강·숲 행군 중일 때)
      if (tDebuff.moraleDrainPerDay > 0 && unit.path.length > 0) {
        unit.morale = Math.max(25, unit.morale - tDebuff.moraleDrainPerDay * dtDays);
      }

      // 보급선이 연결된 경우 (또는 비축 군량이 있는 아군 성채 주둔) 자동 보급 유입
      const castleId = this.map.castleByHex[unit.hexKey];
      const standingCastle = castleId ? this.world.castles[castleId] : null;
      const desiredCap = unit.stats.maxSupplyCarry;

      if (standingCastle && standingCastle.faction === unit.faction && unit.supplies < desiredCap) {
        const pull = Math.min(desiredCap - unit.supplies, standingCastle.supplies, 2800 * dtDays);
        if (pull > 0) {
          standingCastle.supplies -= pull;
          unit.supplies += pull;
        }
      } else if (unit.supplyConnected && unit.supplies < desiredCap * 0.85) {
        const hqId = unit.faction === "SHU" ? "jiamengguan" : "changan";
        const hqCastle = this.world.castles[hqId];
        const logisticsBonus = 1 + (unit.composition.supplyTroops / Math.max(1, unit.stats.totalTroops)) * 1.4;
        const rate = (unit.stats.dailySupplyUse * 1.35 * (unit.supplyRateMultiplier || 0.7) * logisticsBonus) * dtDays;
        const pull = Math.min(rate, desiredCap - unit.supplies, Math.max(0, (hqCastle?.supplies || 0) - 2000));
        if (pull > 0 && hqCastle) {
          hqCastle.supplies -= pull;
          unit.supplies += pull;
        }
      }

      // 군량 고갈 시 사기 급락 및 아사 탈영
      if (unit.supplies <= 0) {
        unit.morale = Math.max(15, unit.morale - 9 * dtDays);
        applyCasualties(unit, unit.stats.totalTroops * 0.045 * dtDays, true);
      } else if (!unit.supplyConnected) {
        unit.morale = Math.max(30, unit.morale - 2.4 * dtDays);
      } else if (unit.morale < 90 && this.world.gameDay - unit.lastCombatDay > 0.5) {
        unit.morale = Math.min(92, unit.morale + 3.2 * dtDays);
      }
    }
  }

  // === 화공 (화재 지속 피해 & 숲 확산) ===
  updateFires(dtDays) {
    const newIgnitions = [];
    for (const [hk, fire] of Object.entries(this.world.fires)) {
      fire.intensity -= 1.35 * dtDays;
      if (fire.intensity <= 0) {
        delete this.world.fires[hk];
        continue;
      }

      // 불길 위 부대 피해 및 군량 소실
      for (const u of Object.values(this.world.units)) {
        if (u.destroyed || u.hexKey !== hk) continue;
        const burnLoss = Math.max(15, u.stats.totalTroops * 0.14 * fire.intensity * dtDays);
        applyCasualties(u, burnLoss, true);
        u.supplies = Math.max(0, u.supplies - 950 * fire.intensity * dtDays);
        u.morale = Math.max(15, u.morale - 16 * dtDays);
        u.stats = calcUnitStats(u.composition);
        if (u.stats.totalTroops <= 0) this.handleUnitDestroyed(u, "화공의 불길에 전멸");
      }

      // 인접 숲(FOREST) 지형으로 화염 확산
      if (fire.intensity >= 1.8) {
        const pos = parseHexKey(hk);
        const nbs = getNeighbors(pos.col, pos.row, this.map.width, this.map.height);
        for (const nb of nbs) {
          const nbHex = this.map.hexes[nb.key];
          if (nbHex?.terrain === "FOREST" && !this.world.fires[nb.key]) {
            if (Math.random() < 0.35 * dtDays) {
              newIgnitions.push({ key: nb.key, faction: fire.faction });
            }
          }
        }
      }
    }

    for (const ig of newIgnitions) {
      this.world.fires[ig.key] = {
        intensity: 2.6,
        startedDay: this.world.gameDay,
        faction: ig.faction
      };
    }
  }

  // === 부대 행군, 교전, 공성, 화공 실행 ===
  assignUnitPath(unit, goalHex, preferFlank = false) {
    if (!goalHex || unit.hexKey === goalHex) {
      unit.path = [];
      unit.moveProgress = 0;
      return;
    }
    const enemyFaction = unit.faction === "SHU" ? "WEI" : "SHU";
    const res = findHexPath(this.map, unit.hexKey, goalHex, (hexObj) => {
      const meta = this.map.terrainMeta[hexObj.terrain];
      let cost = hexObj.hasBridge ? 1.15 : meta ? meta.moveCost : 1.5;
      if (this.world.fires[hexObj.key]?.intensity >= 1.5) cost += 4.5;
      // 험지 우회 / 보급로 기습 시 주 보급로와 적 성채 정면을 피해 산악·숲으로 우회 기동
      if (preferFlank) {
        if (hexObj.terrain === "ROAD") cost += 0.9;
        if (hexObj.castleId && this.world.castles[hexObj.castleId]?.faction === enemyFaction) {
          cost += 6.0;
        }
      }
      return cost;
    });
    if (res && res.path.length > 1) {
      unit.path = res.path.slice(1);
      unit.moveProgress = 0;
    } else {
      unit.path = [];
    }
  }

  updateUnits(dtDays) {
    const units = Object.values(this.world.units);

    // 1) 이동 및 시야 기록
    for (const unit of units) {
      if (unit.destroyed) continue;
      unit.stats = calcUnitStats(unit.composition);
      if (unit.stats.totalTroops <= 0) {
        this.handleUnitDestroyed(unit, "전투 손실로 괴멸");
        continue;
      }

      // 현재 위치 주변 탐색 기록
      const vis = this.getUnitVisionData(unit);
      for (const hk of vis.visibleHexKeys) unit.knownExplored.add(hk);

      // 화공 실행 시도 (목표와 1헥스 이내 도달 시)
      if (unit.action === "FIRE_ATTACK" && unit.targetHex) {
        const d = hexDistanceByKey(unit.hexKey, unit.targetHex);
        if (d <= 1 && this.world.gameDay >= unit.fireCooldownDay) {
          this.executeFireAttack(unit, unit.targetHex);
          unit.action = "DEFEND";
          unit.path = [];
          continue;
        }
      }

      // 매복 태세 완료 판정
      if (unit.action === "AMBUSH" && (!unit.targetHex || unit.hexKey === unit.targetHex)) {
        const curTerrain = this.map.hexes[unit.hexKey]?.terrain;
        if (curTerrain === "FOREST" || curTerrain === "MOUNTAIN") {
          unit.ambushReady = true;
          unit.path = [];
          continue;
        }
      }

      // 목표 성채에 인접하여 공성 중이면 이동 중단하고 공성 수행
      if (unit.action === "SIEGE" && unit.targetHex) {
        const targetCastleId = this.map.castleByHex[unit.targetHex];
        const targetCastle = targetCastleId ? this.world.castles[targetCastleId] : null;
        if (targetCastle && targetCastle.faction !== unit.faction) {
          const d = hexDistanceByKey(unit.hexKey, unit.targetHex);
          if (d <= 1) {
            unit.path = [];
            this.resolveSiegeTick(unit, targetCastle, dtDays);
            continue;
          }
        }
      }

      // 행군 처리
      if (unit.path.length > 0) {
        unit.ambushReady = false;
        const nextKey = unit.path[0];

        // 다음 헥스에 적 전투 부대가 있으면 이동 멈추고 야전 교전 발생
        const blockingEnemy = this.getEnemiesAtHex(nextKey, unit.faction);
        if (blockingEnemy.length > 0) {
          this.resolveFieldBattleTick(unit, blockingEnemy[0], nextKey, dtDays);
          continue;
        }

        // 다음 헥스가 적 성채이고 아직 성벽이 견고하면 공성 돌입
        const nextCastleId = this.map.castleByHex[nextKey];
        const nextCastle = nextCastleId ? this.world.castles[nextCastleId] : null;
        if (nextCastle && nextCastle.faction !== unit.faction && nextCastle.defense > 10) {
          unit.action = "SIEGE";
          unit.targetHex = nextKey;
          this.resolveSiegeTick(unit, nextCastle, dtDays);
          continue;
        }

        const nextHex = this.map.hexes[nextKey];
        const moveCost = nextHex?.hasBridge
          ? 1.15
          : this.map.terrainMeta[nextHex?.terrain]?.moveCost || 1.35;

        const gen = GENERALS[unit.commanderId];
        const swiftBonus = gen?.traits?.some((t) => t.id === "swift_march") ? 1.18 : 1.0;
        const tDebuff = this.getUnitTerrainDebuff(unit);
        unit.terrainDebuff = tDebuff.label;
        const baseHexesPerDay = 7.8 * unit.stats.speedFactor * swiftBonus * tDebuff.speedMult;
        unit.moveProgress += (baseHexesPerDay * dtDays) / moveCost;

        if (unit.moveProgress >= 1.0) {
          unit.moveProgress -= 1.0;
          unit.prevHex = unit.hexKey;
          unit.hexKey = nextKey;
          unit.path.shift();
          if (this.world.generalsState[unit.commanderId]) {
            this.world.generalsState[unit.commanderId].hexKey = nextKey;
          }

          // 무주/적 성채 진입 시 점령
          if (nextCastle && nextCastle.faction !== unit.faction) {
            this.captureCastle(unit, nextCastle);
          }

          // 적 도로 보급선 간선 위 진입 시 보급로 차단 보고!
          this.checkSupplyLineCutEvent(unit, nextKey);

          // 보급 수송대 목적지 도착 시 군량 인도
          if (unit.convoyPayload && unit.hexKey === unit.convoyPayload.targetHex) {
            this.deliverSupplyConvoy(unit);
          }
        }
      }

      // 같은 헥스 또는 인접 헥스 적과 교전 (ATTACK / DEFEND / 매복 발동)
      const sameHexEnemies = this.getEnemiesAtHex(unit.hexKey, unit.faction);
      if (sameHexEnemies.length > 0) {
        this.resolveFieldBattleTick(unit, sameHexEnemies[0], unit.hexKey, dtDays);
      } else {
        // 인접 헥스 적 매복 발동 체크
        const pos = parseHexKey(unit.hexKey);
        const nbs = getNeighbors(pos.col, pos.row, this.map.width, this.map.height);
        for (const nb of nbs) {
          const adjEnemies = this.getEnemiesAtHex(nb.key, unit.faction);
          for (const en of adjEnemies) {
            if (en.ambushReady) {
              // 매복 기습 발동!
              en.ambushReady = false;
              this.resolveFieldBattleTick(en, unit, unit.hexKey, dtDays * 2.2, true);
              this.sendUnitReportMessenger(
                en,
                `[매복 성공!] (${en.hexKey}) 험지에 잠복해 있던 ${en.unitName}이 접근한 적 ${unit.unitName}의 측면을 기습하였사옵니다!`,
                true
              );
              this.sendUnitReportMessenger(
                unit,
                `[매복 피습!] (${unit.hexKey}) 행군 중 매복해 있던 적 ${en.unitName}의 기습을 받아 피해가 발생하였사옵니다!`,
                true
              );
            } else if (unit.action === "ATTACK" && unit.targetHex === nb.key) {
              this.resolveFieldBattleTick(unit, en, nb.key, dtDays);
            }
          }
        }
      }

      // 정기 순찰/전황 보고 전령 발송 (1.4일마다, 보고가 뜸할 때)
      if (this.world.gameDay - unit.lastReportSentDay >= 1.45) {
        const spotted = vis.spottedEnemies;
        const msg =
          spotted.length > 0
            ? `[정기 정찰 보고] (${unit.hexKey}) 인근에서 적 ${spotted[0].unitName}(추정 ${spotted[0].estimatedTroops}명)을 관측 중이옵니다. 현재 임무: ${unit.action}.`
            : `[정기 전황 보고] ${unit.unitName}, (${unit.hexKey}) 일대 이상 무. 잔여 군량 ${Math.round(
                unit.supplies
              ).toLocaleString()}, 보급선 ${unit.supplyConnected ? "연결" : "단절"}.`;
        this.sendUnitReportMessenger(unit, msg, spotted.length > 0 || !unit.supplyConnected);
      }
    }
  }

  getEnemiesAtHex(hexKeyStr, myFaction) {
    return Object.values(this.world.units).filter(
      (u) => !u.destroyed && u.faction !== myFaction && u.hexKey === hexKeyStr && u.stats.totalTroops > 0
    );
  }

  resolveFieldBattleTick(attacker, defender, battleHexKey, dtDays, isAmbush = false) {
    if (attacker.destroyed || defender.destroyed) return;
    attacker.lastCombatDay = this.world.gameDay;
    defender.lastCombatDay = this.world.gameDay;

    const hexObj = this.map.hexes[battleHexKey] || this.map.hexes[defender.hexKey];
    const terrainMeta = this.map.terrainMeta[hexObj?.terrain] || this.map.terrainMeta.PLAIN;

    const atkGen = GENERALS[attacker.commanderId];
    const atkDep = attacker.deputyId ? GENERALS[attacker.deputyId] : null;
    const defGen = GENERALS[defender.commanderId];
    const defDep = defender.deputyId ? GENERALS[defender.deputyId] : null;

    const atkDebuff = this.world.grandStrategies[attacker.faction]?.complexityDebuff || 0;
    const defDebuff = this.world.grandStrategies[defender.faction]?.complexityDebuff || 0;

    let atkPower = calcEffectiveCombatPower(attacker, terrainMeta, atkGen, atkDep, false, atkDebuff);
    let defPower = calcEffectiveCombatPower(defender, terrainMeta, defGen, defDep, true, defDebuff);

    if (isAmbush) atkPower *= 1.48;

    // 도하 공격 페널티 (강을 건너며 공격 시)
    if (this.map.hexes[attacker.hexKey]?.terrain === "RIVER" && !this.map.hexes[attacker.hexKey]?.hasBridge) {
      atkPower *= 0.72;
    }

    // 하루 교전 강도 (1일에 약 15~28% 손실 수준)
    const intensity = 0.24 * dtDays;
    const ratio = atkPower / Math.max(100, defPower);
    const defLoss = Math.max(8, defender.stats.totalTroops * intensity * Math.min(2.4, Math.max(0.35, ratio)));
    const atkLoss = Math.max(
      6,
      attacker.stats.totalTroops * intensity * (isAmbush ? 0.45 : 0.85) * Math.min(2.2, Math.max(0.35, 1 / ratio))
    );

    const actualDefLoss = applyCasualties(defender, defLoss, defender.morale < 45);
    const actualAtkLoss = applyCasualties(attacker, atkLoss, attacker.morale < 45);

    defender.morale = Math.max(10, defender.morale - (ratio > 1 ? 10 : 5) * dtDays);
    attacker.morale = Math.max(10, attacker.morale - (ratio < 1 ? 10 : 4) * dtDays);

    attacker.stats = calcUnitStats(attacker.composition);
    defender.stats = calcUnitStats(defender.composition);

    this.world.combatEvents.push({
      type: "BATTLE",
      hexKey: battleHexKey,
      day: this.world.gameDay
    });

    if (defender.stats.totalTroops <= 0) {
      // 승리 시 적 잔여 군량 노획
      const loot = Math.round(defender.supplies * 0.5);
      attacker.supplies = Math.min(attacker.stats.maxSupplyCarry * 1.3, attacker.supplies + loot);
      attacker.morale = Math.min(100, attacker.morale + 12);
      this.handleUnitDestroyed(defender, `${attacker.unitName}과의 격전 끝에 괴멸`);
      this.sendUnitReportMessenger(
        attacker,
        `[승전 급보!] (${battleHexKey}) 전투에서 적 ${defender.unitName}을 완전히 격파하고 군량 ${loot.toLocaleString()}을 노획하였사옵니다!`,
        true
      );
    } else if (attacker.stats.totalTroops <= 0) {
      const loot = Math.round(attacker.supplies * 0.5);
      defender.supplies = Math.min(defender.stats.maxSupplyCarry * 1.3, defender.supplies + loot);
      defender.morale = Math.min(100, defender.morale + 12);
      this.handleUnitDestroyed(attacker, `${defender.unitName}과의 교전 중 괴멸`);
      this.sendUnitReportMessenger(
        defender,
        `[방어 승전!] (${battleHexKey})에서 적 ${attacker.unitName}의 공격을 분쇄하고 괴멸시켰사옵니다!`,
        true
      );
    } else if (actualDefLoss > 180 || actualAtkLoss > 180) {
      // 격전 중 주기적 보고
      if (this.world.gameDay - attacker.lastReportSentDay > 0.45) {
        this.sendUnitReportMessenger(
          attacker,
          `[교전 중] (${battleHexKey})에서 적 ${defender.unitName}과 치열하게 맞붙고 있사옵니다. (아군 잔여 ${attacker.stats.totalTroops.toLocaleString()}명)`,
          true
        );
      }
      if (this.world.gameDay - defender.lastReportSentDay > 0.45) {
        this.sendUnitReportMessenger(
          defender,
          `[교전 급보] (${battleHexKey})에서 적 ${attacker.unitName}의 공격을 막아내고 있사옵니다! (아군 잔여 ${defender.stats.totalTroops.toLocaleString()}명)`,
          true
        );
      }
    }
  }

  resolveSiegeTick(attacker, castle, dtDays) {
    attacker.lastCombatDay = this.world.gameDay;
    const comp = attacker.composition;
    const gen = GENERALS[attacker.commanderId];
    const siegeBonus = gen?.traits?.some((t) => t.id === "siege_breaker") ? 1.25 : 1.0;

    // 보병·궁병이 공성에 효과적
    const siegePower =
      (comp.infantry * 1.0 +
        comp.eliteInfantry * 1.45 +
        comp.archers * 0.9 +
        comp.eliteArchers * 1.3 +
        comp.cavalry * 0.35) *
      siegeBonus;

    const wallDmg = Math.max(2.5, (siegePower / 260) * dtDays);
    castle.defense = Math.max(0, castle.defense - wallDmg);

    // 성벽 방어 사격에 의한 공격측 공성 피해
    const defenders = this.getEnemiesAtHex(castle.hexKey, attacker.faction);
    const garrisonFactor = defenders.length > 0 ? 1.65 : 0.75;
    const wallAttrition = Math.max(8, (castle.defense * 3.8 * garrisonFactor) * dtDays);
    applyCasualties(attacker, wallAttrition, false);
    attacker.stats = calcUnitStats(attacker.composition);

    // 성내 수비 부대가 있으면 동시 교전
    if (defenders.length > 0) {
      this.resolveFieldBattleTick(attacker, defenders[0], castle.hexKey, dtDays * 0.7);
    }

    this.world.combatEvents.push({
      type: "SIEGE",
      hexKey: castle.hexKey,
      day: this.world.gameDay
    });

    if (attacker.stats.totalTroops <= 0) {
      this.handleUnitDestroyed(attacker, `${castle.name} 공성전 중 전멸`);
      return;
    }

    // 성벽 함락 + 수비병 제거 시 점령!
    if (castle.defense <= 0 && this.getEnemiesAtHex(castle.hexKey, attacker.faction).length === 0) {
      attacker.hexKey = castle.hexKey;
      this.captureCastle(attacker, castle);
    } else if (this.world.gameDay - attacker.lastReportSentDay > 0.6) {
      this.sendUnitReportMessenger(
        attacker,
        `[공성전 진행] ${castle.name} 성벽을 맹공 중이옵니다! (잔여 수비도: ${Math.round(
          castle.defense
        )}/${castle.maxDefense})`,
        true
      );
    }
  }

  captureCastle(unit, castle) {
    const prevFaction = castle.faction;
    castle.faction = unit.faction;
    castle.defense = Math.max(25, Math.round(castle.maxDefense * 0.35));
    unit.morale = Math.min(100, unit.morale + 14);
    unit.action = "DEFEND";
    unit.targetHex = castle.hexKey;
    unit.path = [];
    this.recomputeSupplyNetworks();

    this.sendUnitReportMessenger(
      unit,
      `[성채 함락!] ${unit.unitName}이 ${castle.name}(${castle.hexKey})을 점령하여 아군 깃발을 꽂았사옵니다! (비축 군량 ${Math.round(
        castle.supplies
      ).toLocaleString()} 확보)`,
      true
    );

    if (prevFaction === "SHU" || prevFaction === "WEI") {
      // 적군 본영에도 인접 아군 전령을 통해 함락 급보 발송
      this.dispatchMessenger({
        faction: prevFaction,
        kind: "REPORT",
        fromHex: castle.hexKey,
        toHex: this.getHQHexKey(prevFaction),
        label: `[긴급 패보] ${castle.name} 함락 보고 → 본영`,
        payload: {
          origin: `${castle.name} 생존 파발`,
          reportText: `[긴급 경보!] ${castle.name}(${castle.hexKey})이 적 ${unit.unitName}에게 함락되었사옵니다! 인근 보급선을 즉각 점검하십시오!`,
          urgent: true,
          snapshotDay: this.world.gameDay,
          exploredHexes: [castle.hexKey]
        }
      });
    }
  }

  executeFireAttack(unit, targetHexKey) {
    const targetHex = this.map.hexes[targetHexKey];
    if (!targetHex) return;
    unit.fireCooldownDay = this.world.gameDay + 1.8;

    if (targetHex.terrain === "RIVER") {
      this.sendUnitReportMessenger(
        unit,
        `[화공 불가] (${targetHexKey})은 강(수상) 지형이라 화공을 펼칠 수 없사옵니다.`,
        false
      );
      return;
    }

    const gen = GENERALS[unit.commanderId];
    const dep = unit.deputyId ? GENERALS[unit.deputyId] : null;
    const intel = Math.max(gen?.stats?.intelligence || 65, dep?.stats?.intelligence || 0);
    const hasFireTrait =
      gen?.traits?.some((t) => t.id === "fire_master") ||
      dep?.traits?.some((t) => t.id === "fire_master");

    const fireRisk = this.map.terrainMeta[targetHex.terrain]?.fireRisk ?? 0.35;
    const successChance = Math.min(0.95, 0.32 + fireRisk * 0.45 + (intel - 60) * 0.007 + (hasFireTrait ? 0.18 : 0));

    if (Math.random() <= successChance) {
      const intensity = targetHex.terrain === "FOREST" ? 3.8 : 2.8;
      this.world.fires[targetHexKey] = {
        intensity,
        startedDay: this.world.gameDay,
        faction: unit.faction
      };

      // 적 성채에 화공 시 수비도·비축 군량 직격
      const cId = this.map.castleByHex[targetHexKey];
      if (cId && this.world.castles[cId].faction !== unit.faction) {
        this.world.castles[cId].defense = Math.max(0, this.world.castles[cId].defense - 18);
        this.world.castles[cId].supplies = Math.max(0, this.world.castles[cId].supplies - 4500);
      }

      // 화공 지점의 적 부대 즉시 타격
      const victims = this.getEnemiesAtHex(targetHexKey, unit.faction);
      for (const v of victims) {
        const dmg = Math.round(v.stats.totalTroops * (targetHex.terrain === "FOREST" ? 0.24 : 0.15));
        applyCasualties(v, dmg, true);
        v.supplies = Math.max(0, v.supplies - 2800);
        v.morale = Math.max(15, v.morale - 22);
        v.stats = calcUnitStats(v.composition);
        this.sendUnitReportMessenger(
          v,
          `[화공 피습!] (${targetHexKey})에 적 ${unit.unitName}의 화공이 작렬하여 병력과 군량이 불타고 있사옵니다!`,
          true
        );
      }

      this.world.combatEvents.push({ type: "FIRE", hexKey: targetHexKey, day: this.world.gameDay });
      this.recomputeSupplyNetworks();
      this.sendUnitReportMessenger(
        unit,
        `[화공 대성공!] (${targetHexKey}) ${this.map.terrainMeta[targetHex.terrain].label}에 화염을 놓아 적진과 보급로를 불바다로 만들었사옵니다!`,
        true
      );
    } else {
      this.sendUnitReportMessenger(
        unit,
        `[화공 실패] (${targetHexKey}) 방면 화공을 시도했으나 바람 방향과 지형이 맞지 않아 불길이 붙지 않았사옵니다.`,
        false
      );
    }
  }

  checkSupplyLineCutEvent(unit, hexKeyStr) {
    const enemyFaction = unit.faction === "SHU" ? "WEI" : "SHU";
    const hex = this.map.hexes[hexKeyStr];
    if (!hex || hex.roadEdgeIds.length === 0) return;

    const prevNet = this.world.supplyNetworks[enemyFaction];
    const wasEnemyActive = prevNet?.activeSupplyHexes?.includes(hexKeyStr);
    if (wasEnemyActive) {
      this.recomputeSupplyNetworks();
      this.sendUnitReportMessenger(
        unit,
        `[보급선 차단 성공!] ${unit.unitName}이 적 도로 보급선의 요충(${hexKeyStr})을 점거하여 적 전선 병참을 끊었사옵니다!`,
        true
      );
    }
  }

  deliverSupplyConvoy(unit) {
    const payload = unit.convoyPayload;
    if (!payload) return;
    unit.convoyPayload = null;

    const castleId = this.map.castleByHex[payload.targetHex];
    const castle = castleId ? this.world.castles[castleId] : null;
    const alliesHere = Object.values(this.world.units).filter(
      (u) => !u.destroyed && u.faction === unit.faction && u.hexKey === payload.targetHex && u.unitId !== unit.unitId
    );

    if (alliesHere.length > 0) {
      const share = Math.floor(payload.amount / alliesHere.length);
      for (const ally of alliesHere) {
        ally.supplies += share;
        ally.morale = Math.min(100, ally.morale + 6);
      }
      this.sendUnitReportMessenger(
        unit,
        `[군량 인도 완료] (${payload.targetHex}) 주둔 아군 부대에 군량 ${payload.amount.toLocaleString()}을 무사히 전달하였사옵니다.`,
        false
      );
    } else if (castle && castle.faction === unit.faction) {
      castle.supplies += payload.amount;
      this.sendUnitReportMessenger(
        unit,
        `[군량 비축 완료] ${castle.name} 창고에 군량 ${payload.amount.toLocaleString()}을 입고하였사옵니다.`,
        false
      );
    } else {
      unit.supplies += payload.amount;
      this.sendUnitReportMessenger(
        unit,
        `[수송 완료] (${payload.targetHex})에 도착하여 군량 ${payload.amount.toLocaleString()}을 자체 보급으로 전환하였사옵니다.`,
        false
      );
    }
    unit.action = "DEFEND";
  }

  handleUnitDestroyed(unit, reason) {
    if (unit.destroyed) return;
    unit.destroyed = true;
    unit.path = [];
    this.sendUnitReportMessenger(
      unit,
      `[부대 괴멸 비보] ${unit.unitName}(지휘관 ${GENERALS[unit.commanderId]?.name})이 (${unit.hexKey})에서 ${reason}하였사옵니다!`,
      true
    );
  }

  // === 현지 AI 지휘관 의사결정 (Gemini API + 폴백) ===
  triggerAutonomousCommanders() {
    for (const unit of Object.values(this.world.units)) {
      if (unit.destroyed || unit.aiPending) continue;
      if (unit.convoyPayload) continue; // 보급 수송 중에는 임무 완수 우선

      const gen = GENERALS[unit.commanderId];
      const patience = gen?.patienceDays || 1.1;
      const sinceOrder = this.world.gameDay - unit.lastOrderReceivedDay;
      const supplyDays = unit.supplies / Math.max(1, unit.stats.dailySupplyUse);

      const isUrgentCrisis =
        supplyDays < 4.0 ||
        (!unit.supplyConnected && supplyDays < 7.0);

      const vis = this.getUnitVisionData(unit);
      const enemySpotted = vis.spottedEnemies.length > 0;
      const isIdle = unit.path.length === 0;

      // STRICT 모드여도 명령이 patience*1.8 이상 오지 않거나 아사 직전이면 자율 생존 행동
      const overdue =
        unit.commandMode === "STRICT"
          ? sinceOrder >= patience * 1.8 || isUrgentCrisis
          : sinceOrder >= patience * 0.9 || isIdle || enemySpotted || isUrgentCrisis;

      if (this.world.gameDay >= unit.nextAutonomyDay && overdue) {
        // 적 조우·목적지 도착·위기 시엔 빠른 대응(1.0일), 평시 순항 행군 중엔 API 절감(2.4일)
        const cooldown =
          enemySpotted || isUrgentCrisis || isIdle
            ? 0.95 + Math.random() * 0.35
            : 2.3 + Math.random() * 0.5;
        unit.nextAutonomyDay = this.world.gameDay + cooldown;
        this.invokeCommanderDecision(unit, "AUTONOMOUS", null);
      }
    }
  }

  async invokeCommanderDecision(unit, trigger, incomingOrder) {
    if (unit.destroyed || unit.aiPending) return;
    unit.aiPending = true;

    try {
      const gen = GENERALS[unit.commanderId];
      const dep = unit.deputyId ? GENERALS[unit.deputyId] : null;
      const curHex = this.map.hexes[unit.hexKey];
      const curCastle = curHex?.castleId ? this.world.castles[curHex.castleId] : null;
      const vision = this.getUnitVisionData(unit);
      const supplyDaysLeft = unit.supplies / Math.max(1, unit.stats.dailySupplyUse);

      // 주변 주요 성채 및 전략 가중치 목록
      const nearbyCastles = Object.values(this.world.castles)
        .map((c) => ({
          id: c.id,
          name: c.name,
          hexKey: c.hexKey,
          weight: c.weight,
          defense: Math.round(c.defense),
          supplies: Math.round(c.supplies),
          isFriendly: c.faction === unit.faction,
          isEnemy: c.faction !== unit.faction && c.faction !== "NEUTRAL",
          isNeutral: c.faction === "NEUTRAL",
          distance: hexDistanceByKey(unit.hexKey, c.hexKey)
        }))
        .sort((a, b) => a.distance - b.distance);

      const nearestFriendlyCastle =
        nearbyCastles.find((c) => c.isFriendly && c.supplies > 1500) ||
        nearbyCastles.find((c) => c.isFriendly) ||
        null;

      // 적 보급로 후방 타격 후보
      const supplyRaidTargets = findEnemySupplyRaidTargets(
        this.map,
        this.world,
        unit.faction,
        26,
        unit.hexKey
      );

      // 주변 숲/산악 전술 지형 후보 (화공/매복)
      const pos = parseHexKey(unit.hexKey);
      const tacticalTerrainCandidates = getHexesInRadius(pos.col, pos.row, 8, this.map.width, this.map.height)
        .map((h) => this.map.hexes[h.key])
        .filter((h) => h && (h.terrain === "FOREST" || h.terrain === "MOUNTAIN"))
        .map((h) => ({
          hexKey: h.key,
          terrain: h.terrain,
          distance: hexDistanceByKey(unit.hexKey, h.key)
        }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 6);

      const validHexSet = new Set([
        unit.hexKey,
        ...(incomingOrder?.targetHex ? [incomingOrder.targetHex] : []),
        ...nearbyCastles.map((c) => c.hexKey),
        ...vision.spottedEnemies.map((e) => e.hexKey),
        ...supplyRaidTargets.map((s) => s.hexKey),
        ...tacticalTerrainCandidates.map((t) => t.hexKey)
      ]);

      const ctx = {
        trigger,
        gameDay: this.world.gameDay,
        general: gen,
        deputy: dep,
        unit,
        currentHexInfo: {
          terrain: curHex?.terrain || "PLAIN",
          castleName: curCastle?.name || null
        },
        supplyDaysLeft,
        grandStrategy: this.world.grandStrategies[unit.faction],
        incomingOrder,
        visibleEnemies: vision.spottedEnemies,
        nearbyCastles: nearbyCastles.slice(0, 10),
        supplyRaidTargets,
        tacticalTerrainCandidates,
        nearestFriendlyCastle,
        validHexSet
      };

      const decision = await decideCommanderAction(ctx, this.geminiApiKey);
      if (unit.destroyed) return;

      unit.action = decision.action;
      unit.targetHex = decision.targetHex || unit.hexKey;
      unit.ambushReady = false;

      const wantsOffRoadBypass =
        decision.action === "RAID_SUPPLY" ||
        decision.action === "AMBUSH" ||
        /산악|험지|우회|산길|숲으로|야지/.test(String(incomingOrder?.orderText || ""));
      if (unit.targetHex && unit.targetHex !== unit.hexKey) {
        this.assignUnitPath(unit, unit.targetHex, wantsOffRoadBypass);
      } else {
        unit.path = [];
      }

      const aiTag = decision.usedGemini ? "[Gemini 지휘관]" : "[현지 지휘관]";
      this.sendUnitReportMessenger(
        unit,
        `${aiTag} ${decision.reportToHQ} (${decision.action} · 사유: ${decision.reasoning})`,
        trigger === "ORDER_RECEIVED" || decision.action === "FIRE_ATTACK" || decision.action === "RAID_SUPPLY"
      );
    } catch (err) {
      console.error("[AI Decision Error]", err);
    } finally {
      unit.aiPending = false;
    }
  }

  // 1인 테스트용 상대 AI 총사령관
  updateAISupremeCommander() {
    for (const faction of ["SHU", "WEI"]) {
      if (!this.players[faction]?.isAI) continue;
      const lastGsDay = this.world.grandStrategies[faction]?.updatedAtDay || 1.0;
      if (this.world.gameDay - lastGsDay >= 12.0) {
        const doctrines =
          faction === "WEI"
            ? [
                "정군산과 양평관을 사수하고 기병대로 촉군의 금우도 보급로를 차단하라.",
                "남정 방어선을 굳히고 숲 지대에 침투한 촉군을 화공으로 격멸하라.",
                "포야도 병참을 지키며 서북 하변 방면으로 역습을 감행하라."
              ]
            : [
                "양평관과 정군산을 집중 공성하고 서량기병으로 포야도 보급선을 끊어라.",
                "미창도와 숲 지형을 활용해 화공과 매복으로 남정을 압박하라."
              ];
        const pick = doctrines[Math.floor(this.world.gameDay / 12) % doctrines.length];
        this.setGrandStrategy(faction, pick);
      }
    }
  }

  // === 플레이어 액션 핸들러 ===
  async setGrandStrategy(faction, directive) {
    const clean = String(directive || "").trim();
    if (!clean) return;
    const evalRes = await evaluateGrandStrategy(clean, faction, this.geminiApiKey);
    this.world.grandStrategies[faction] = {
      directive: clean,
      complexityDebuff: evalRes.complexityDebuff,
      advisorNote: evalRes.advisorNote,
      strategicBias: evalRes.strategicBias,
      usedGemini: !!evalRes.usedGemini,
      updatedAtDay: this.world.gameDay
    };

    this.pushReport(
      faction,
      "본영 참모부",
      `[대전략 포고] "${clean}" — 참모 평가: ${evalRes.advisorNote} (복잡도 디버프 -${evalRes.complexityDebuff}%). 전군 지휘관에게 칙령 전령을 급파합니다.`,
      false
    );

    // 모든 아군 야전 지휘관에게 대전략 전령 발송
    const hqHex = this.getHQHexKey(faction);
    for (const unit of Object.values(this.world.units)) {
      if (unit.faction !== faction || unit.destroyed) continue;
      this.dispatchMessenger({
        faction,
        kind: "GRAND_STRATEGY",
        fromHex: hqHex,
        toHex: unit.hexKey,
        targetUnitId: unit.unitId,
        label: `[대전략 전령] 본영 → ${unit.unitName}`
      });
    }
  }

  dispatchPlayerOrder(faction, { unitId, targetHex, commandMode, orderText }) {
    const unit = this.world.units[unitId];
    if (!unit || unit.faction !== faction || unit.destroyed) {
      return { ok: false, reason: "유효한 아군 부대가 아닙니다." };
    }
    const hqHex = this.getHQHexKey(faction);
    // 플레이어가 마지막으로 보고받은 위치(또는 현재 위치)로 전령 발송
    const knownUnit = this.hqIntel[faction].knownFriendlyUnits[unitId];
    const destHex = knownUnit?.hexKey || unit.hexKey;

    const msg = this.dispatchMessenger({
      faction,
      kind: "ORDER",
      fromHex: hqHex,
      toHex: destHex,
      targetUnitId: unitId,
      label: `[명령 전령] 본영 → ${unit.unitName} (${commandMode})`,
      payload: {
        commandMode: commandMode || unit.commandMode,
        orderText: String(orderText || "").trim(),
        targetHex: targetHex && this.map.hexes[targetHex] ? targetHex : null
      }
    });

    this.pushReport(
      faction,
      "파발대 출발",
      `${unit.unitName}에게 작전 전령을 급파하였사옵니다. (예상 도달: 약 ${msg.etaDays}일 / 현실 약 ${msg.etaRealSec}초)`,
      false
    );
    return { ok: true, messenger: msg };
  }

  dispatchSupplyConvoyOrder(faction, { unitId, targetHex, requestedAmount }) {
    const unit = this.world.units[unitId];
    if (!unit || unit.faction !== faction || unit.destroyed) {
      return { ok: false, reason: "유효한 아군 부대가 아닙니다." };
    }
    if (!targetHex || !this.map.hexes[targetHex]) {
      return { ok: false, reason: "유효한 목표 헥스를 선택하세요." };
    }
    const hqHex = this.getHQHexKey(faction);
    const msg = this.dispatchMessenger({
      faction,
      kind: "SUPPLY_ORDER",
      fromHex: hqHex,
      toHex: unit.hexKey,
      targetUnitId: unitId,
      label: `[보급 수송 지령] 본영 → ${unit.unitName}`,
      payload: { targetHex, requestedAmount: Math.max(100, Math.floor(Number(requestedAmount) || 0)) }
    });
    this.pushReport(
      faction,
      "치중 지령 출발",
      `${unit.unitName}에게 군량 ${Number(requestedAmount).toLocaleString()} 수송 지령을 발송하였사옵니다. (전령 도달 약 ${msg.etaRealSec}초)`,
      false
    );
    return { ok: true, messenger: msg };
  }

  formAndDispatchUnit(faction, payload) {
    const {
      originCastleId,
      targetHex,
      commanderId,
      deputyId,
      composition,
      supplyDays,
      commandMode,
      standingOrder
    } = payload;

    const gen = GENERALS[commanderId];
    if (!gen || gen.faction !== faction || gen.isCommanderInChief) {
      return { ok: false, reason: "유효한 아군 장수를 선택하세요." };
    }
    const genState = this.world.generalsState[commanderId];
    if (genState?.assignedUnitId && !this.world.units[genState.assignedUnitId]?.destroyed) {
      return { ok: false, reason: `${gen.name} 장수는 이미 다른 부대를 지휘 중입니다.` };
    }

    const originCastle = this.world.castles[originCastleId];
    if (!originCastle || originCastle.faction !== faction) {
      return { ok: false, reason: "아군이 점령한 성채에서만 출진할 수 있습니다." };
    }

    const comp = normalizeComposition(composition);
    const stats = calcUnitStats(comp);
    if (stats.totalTroops < 500) {
      return { ok: false, reason: "최소 500명 이상 편성해야 출진할 수 있습니다." };
    }

    // 예비 병력 풀 차감 확인
    const pool = this.world.hqReserves[faction];
    for (const k of TROOP_KEYS) {
      if (comp[k] > (pool[k] || 0)) {
        return { ok: false, reason: `본영 예비 병력이 부족합니다 (${k}: 보유 ${pool[k] || 0}명).` };
      }
    }

    const reqSupplies = Math.round(stats.dailySupplyUse * Math.max(5, Math.min(30, Number(supplyDays) || 15)));
    if (originCastle.supplies < reqSupplies) {
      return { ok: false, reason: `${originCastle.name}의 비축 군량이 부족합니다 (필요 ${reqSupplies.toLocaleString()}).` };
    }

    // 차감
    for (const k of TROOP_KEYS) pool[k] -= comp[k];
    originCastle.supplies -= reqSupplies;

    const unitId = this.nextId(faction.toLowerCase());
    const newUnit = {
      unitId,
      unitName: `${gen.name} 신편군`,
      faction,
      commanderId,
      deputyId: deputyId || null,
      hexKey: originCastle.hexKey,
      prevHex: originCastle.hexKey,
      composition: comp,
      stats,
      morale: 88,
      supplies: reqSupplies,
      supplyConnected: true,
      commandMode: commandMode || "PLAN_FOLLOW",
      standingOrder: standingOrder || "전선 증원 및 작전 수행",
      action: targetHex && targetHex !== originCastle.hexKey ? "MARCH" : "DEFEND",
      targetHex: targetHex && this.map.hexes[targetHex] ? targetHex : originCastle.hexKey,
      path: [],
      moveProgress: 0,
      ambushReady: false,
      convoyPayload: null,
      lastOrderReceivedDay: this.world.gameDay,
      lastReportSentDay: this.world.gameDay,
      nextAutonomyDay: this.world.gameDay + 0.6,
      aiPending: false,
      fireCooldownDay: 0,
      lastCombatDay: 0,
      destroyed: false,
      knownExplored: new Set()
    };

    if (newUnit.targetHex !== newUnit.hexKey) {
      this.assignUnitPath(newUnit, newUnit.targetHex, false);
    }

    this.world.units[unitId] = newUnit;
    this.world.generalsState[commanderId].assignedUnitId = unitId;
    this.world.generalsState[commanderId].hexKey = newUnit.hexKey;
    if (deputyId && this.world.generalsState[deputyId]) {
      this.world.generalsState[deputyId].assignedUnitId = unitId;
    }

    this.recordFriendlyUnitInIntel(faction, newUnit, this.world.gameDay);
    this.recomputeSupplyNetworks();
    this.pushReport(
      faction,
      `${originCastle.name} 출진`,
      `[신규 부대 편성] ${newUnit.unitName}(총 ${stats.totalTroops.toLocaleString()}명, 정예 ${stats.eliteRatio}%)이 군량 ${reqSupplies.toLocaleString()}을 휴대하고 출진하였사옵니다!`,
      false
    );
    return { ok: true, unit: newUnit };
  }

  // === 승패 및 120일 종료 판정 ===
  computeCampaignScore() {
    const scores = { SHU: 0, WEI: 0 };
    for (const c of Object.values(this.world.castles)) {
      if (c.faction === "SHU") scores.SHU += c.weight;
      if (c.faction === "WEI") scores.WEI += c.weight;
    }
    for (const u of Object.values(this.world.units)) {
      if (u.destroyed) continue;
      scores[u.faction] += Math.round(u.stats.totalTroops / 450);
    }
    return scores;
  }

  checkEndConditions() {
    if (this.world.castles.changan.faction === "SHU") {
      this.stop("SHU", "촉한군이 조위의 본영 장안을 함락하여 한중 및 관중 전역에서 결정적 승리를 거두었습니다!");
      return;
    }
    if (this.world.castles.jiamengguan.faction === "WEI") {
      this.stop("WEI", "조위군이 촉한의 본영 가맹관을 함락하여 익주 방어선을 완전히 붕괴시켰습니다!");
      return;
    }

    const shuAlive = Object.values(this.world.units).some((u) => u.faction === "SHU" && !u.destroyed);
    const weiAlive = Object.values(this.world.units).some((u) => u.faction === "WEI" && !u.destroyed);
    if (!shuAlive) {
      this.stop("WEI", "촉한의 야전군이 전멸하여 조위가 한중을 완전히 수호했습니다.");
      return;
    }
    if (!weiAlive) {
      this.stop("SHU", "조위의 야전군이 전멸하여 촉한이 한중을 완전히 석권했습니다.");
      return;
    }

    if (this.world.gameDay >= this.world.durationDays) {
      const sc = this.computeCampaignScore();
      const winner = sc.SHU > sc.WEI ? "SHU" : "WEI";
      this.stop(
        winner,
        `120일 원정 제한 시간 종료! 전략 거점 및 잔존 병력 점수 — 촉한 ${sc.SHU}점 vs 조위 ${sc.WEI}점`
      );
    }
  }

  // === 진영별 클라이언트 스냅샷 직렬화 (전장의 안개 완벽 적용) ===
  getStaticPayload() {
    return {
      width: this.map.width,
      height: this.map.height,
      durationDays: this.map.durationDays,
      realSecondsPerGameDay: this.realSecondsPerGameDay,
      terrainMeta: this.map.terrainMeta,
      // 도로 간선 구조는 클라이언트에서 "탐색된 헥스 구간만" 그릴 수 있도록 제공
      roadEdges: this.map.roadEdges.map((e) => ({
        id: e.id,
        name: e.name,
        hexPath: e.hexPath
      })),
      generals: GENERALS,
      castlesMeta: Object.values(this.map.castles).map((c) => ({
        id: c.id,
        name: c.name,
        hexKey: c.hexKey,
        col: c.col,
        row: c.row,
        isHQ: !!c.isHQ,
        weight: c.weight,
        description: c.description
      }))
    };
  }

  getFactionView(faction) {
    const intel = this.hqIntel[faction];
    const hqCastleId = faction === "SHU" ? "jiamengguan" : "changan";

    // 본영이 알 수 있는 전령 목록 (출발한 명령 전령 + 본영 10헥스 이내 접근한 보고 전령)
    const hqHex = this.getHQHexKey(faction);
    const visibleMessengers = this.world.messengers
      .filter((m) => m.faction === faction)
      .filter((m) => m.kind !== "REPORT" || hexDistanceByKey(m.currentHex, hqHex) <= 10)
      .map((m) => ({
        id: m.id,
        kind: m.kind,
        currentHex: m.currentHex,
        nextHex: m.path[m.pathIndex + 1] || m.currentHex,
        stepProgress: Number((m.stepProgress || 0).toFixed(2)),
        fromHex: m.fromHex,
        toHex: m.toHex,
        etaDays: m.etaDays,
        etaRealSec: m.etaRealSec,
        label: m.label
      }));

    // 아군 부대 실시간 이동 렌더링용 좌표 (육각 판도는 숨기고 아군 기동이 실사 지도 위에서 부드럽게 보이도록 제공)
    const liveFriendlyUnits = {};
    for (const u of Object.values(this.world.units)) {
      if (u.faction !== faction || u.destroyed) continue;
      const gen = GENERALS[u.commanderId];
      liveFriendlyUnits[u.unitId] = {
        unitId: u.unitId,
        unitName: u.unitName,
        commanderName: gen?.name || u.commanderId,
        faction: u.faction,
        hexKey: u.hexKey,
        prevHex: u.prevHex || u.hexKey,
        nextHex: u.path[0] || u.hexKey,
        moveProgress: Number(Math.min(1, Math.max(0, u.moveProgress || 0)).toFixed(2)),
        isMoving: u.path.length > 0,
        pathPreview: u.path.slice(0, 16),
        targetHex: u.targetHex,
        action: u.action,
        supplyConnected: u.supplyConnected,
        terrainDebuff: u.terrainDebuff || this.getUnitTerrainDebuff(u).label,
        totalTroops: u.stats.totalTroops,
        ambushReady: u.ambushReady
      };
    }

    // 가용 예비 장수 목록 (조조 친정 장수는 친정 본대 합류 이후부터 편성 가능)
    const availableGenerals = Object.values(GENERALS)
      .filter((g) => g.faction === faction && !g.isCommanderInChief)
      .filter((g) => !g.isExpeditionGeneral || this.world.caoCaoExpedition.arrived)
      .filter((g) => {
        const assigned = this.world.generalsState[g.id]?.assignedUnitId;
        return !assigned || this.world.units[assigned]?.destroyed;
      })
      .map((g) => ({
        id: g.id,
        name: g.name,
        stats: g.stats,
        traits: g.traits
      }));

    // 본영 기준 알려진 아군 성채 목록 (출진 가능)
    const knownFriendlyCastles = Object.values(intel.exploredHexes)
      .filter((h) => h.castleId && h.owner === faction)
      .map((h) => ({
        id: h.castleId,
        name: h.castleName,
        hexKey: h.key,
        supplies: h.supplies,
        defense: h.defense,
        maxDefense: h.maxDefense,
        weight: h.weight
      }));

    const reportsToFlush = this.pendingReports[faction].splice(0);

    // 탐색된 헥스 내 최근 전투 VFX만 전송
    const visibleEvents = this.world.combatEvents.filter((ev) => !!intel.exploredHexes[ev.hexKey]);

    const reserveTroopsTotal = Object.values(this.world.hqReserves[faction] || {}).reduce(
      (sum, v) => sum + Number(v || 0),
      0
    );

    return {
      matchId: this.matchId,
      mode: this.mode,
      paused: this.paused,
      faction,
      geminiEnabled: !!this.geminiApiKey,
      gameDay: Number(this.world.gameDay.toFixed(2)),
      durationDays: this.world.durationDays,
      realSecondsPerGameDay: this.realSecondsPerGameDay,
      totalHexCount: this.map.width * this.map.height,
      hqCastleId,
      hqHex,
      hqSupplies: Math.round(this.world.castles[hqCastleId]?.supplies || 0),
      hqReserves: { ...this.world.hqReserves[faction] },
      reserveTroopsTotal,
      caoCaoExpedition: { ...this.world.caoCaoExpedition },
      grandStrategy: this.world.grandStrategies[faction],
      exploredHexes: intel.exploredHexes,
      knownFriendlyUnits: intel.knownFriendlyUnits,
      liveFriendlyUnits,
      knownEnemyUnits: intel.knownEnemyUnits,
      knownSupplyHexes: intel.knownSupplyHexes,
      knownBlockedEdges: intel.knownBlockedEdges,
      messengers: visibleMessengers,
      availableGenerals,
      knownFriendlyCastles,
      combatEvents: visibleEvents,
      newReports: reportsToFlush,
      scoreEstimate: this.computeCampaignScore()
    };
  }

  // === 관리자 전지적 관전(God View) 스냅샷 — 전장의 안개 없이 양 진영 전체 실시간 제공 ===
  getAdminView() {
    const allUnits = {};
    for (const u of Object.values(this.world.units)) {
      if (u.destroyed) continue;
      const gen = GENERALS[u.commanderId];
      const dep = u.deputyId ? GENERALS[u.deputyId] : null;
      allUnits[u.unitId] = {
        unitId: u.unitId,
        unitName: u.unitName,
        faction: u.faction,
        commanderName: gen?.name || u.commanderId,
        deputyName: dep?.name || null,
        hexKey: u.hexKey,
        nextHex: u.path[0] || u.hexKey,
        moveProgress: Number(Math.min(1, Math.max(0, u.moveProgress || 0)).toFixed(2)),
        isMoving: u.path.length > 0,
        pathPreview: u.path.slice(0, 18),
        targetHex: u.targetHex,
        action: u.action,
        morale: Math.round(u.morale),
        supplies: Math.round(u.supplies),
        supplyConnected: u.supplyConnected,
        totalTroops: u.stats.totalTroops,
        eliteRatio: u.stats.eliteRatio,
        composition: { ...u.composition },
        ambushReady: u.ambushReady
      };
    }

    const castles = {};
    for (const [id, c] of Object.entries(this.world.castles)) {
      const m = this.map.castles[id];
      castles[id] = {
        id,
        name: c.name,
        hexKey: c.hexKey,
        col: m.col,
        row: m.row,
        faction: c.faction,
        isHQ: !!c.isHQ,
        weight: c.weight,
        defense: Math.round(c.defense),
        maxDefense: c.maxDefense,
        supplies: Math.round(c.supplies)
      };
    }

    const messengers = this.world.messengers.map((m) => ({
      id: m.id,
      faction: m.faction,
      kind: m.kind,
      currentHex: m.currentHex,
      nextHex: m.path[m.pathIndex + 1] || m.currentHex,
      stepProgress: Number((m.stepProgress || 0).toFixed(2)),
      etaDays: m.etaDays,
      etaRealSec: m.etaRealSec,
      label: m.label
    }));

    const fires = {};
    for (const [hk, f] of Object.entries(this.world.fires)) {
      fires[hk] = Number(f.intensity.toFixed(1));
    }

    const reserveTotals = {
      SHU: Object.values(this.world.hqReserves.SHU || {}).reduce((s, v) => s + Number(v || 0), 0),
      WEI: Object.values(this.world.hqReserves.WEI || {}).reduce((s, v) => s + Number(v || 0), 0)
    };

    const combinedLogs = [...this.reportLogs.SHU, ...this.reportLogs.WEI]
      .sort((a, b) => (b.day || 0) - (a.day || 0))
      .slice(0, 60);

    return {
      matchId: this.matchId,
      status: this.status,
      mode: this.mode,
      players: this.players,
      geminiEnabled: !!this.geminiApiKey,
      gameDay: Number(this.world.gameDay.toFixed(2)),
      durationDays: this.world.durationDays,
      realSecondsPerGameDay: this.realSecondsPerGameDay,
      caoCaoExpedition: { ...this.world.caoCaoExpedition },
      grandStrategies: this.world.grandStrategies,
      castles,
      units: allUnits,
      supplyNetworks: {
        SHU: {
          activeSupplyHexes: this.world.supplyNetworks.SHU?.activeSupplyHexes || [],
          blockedEdges: this.world.supplyNetworks.SHU?.blockedEdges || []
        },
        WEI: {
          activeSupplyHexes: this.world.supplyNetworks.WEI?.activeSupplyHexes || [],
          blockedEdges: this.world.supplyNetworks.WEI?.blockedEdges || []
        }
      },
      messengers,
      fires,
      combatEvents: this.world.combatEvents,
      reserveTotals,
      hqSupplies: {
        SHU: Math.round(this.world.castles.jiamengguan?.supplies || 0),
        WEI: Math.round(this.world.castles.changan?.supplies || 0)
      },
      scoreEstimate: this.computeCampaignScore(),
      combinedLogs
    };
  }
}

module.exports = { MatchSimulation };
