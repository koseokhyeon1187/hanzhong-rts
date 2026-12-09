const fs = require("fs");
const path = require("path");
const { hexKey, findHexPath, hexLine } = require("./hexMath");

/**
 * 한중 공방전 (217~219) 실사 지형 기반 초대형 육각형 전장 맵 (76 x 66 = 5,016 헥스)
 * - public/assets/hanzhong_satellite.jpg 위성 지형도에서 픽셀 단위로 추출한 terrainGrid.json 사용
 * - 플레이어 화면에는 육각 격자가 보이지 않고 실사 위성 지형도 위에 아군 기동과 도로·보급선만 표시됨
 * - 내부 시뮬레이션(행군 A*, 지형 전투 보정, 화공 확산, 매복, Dijkstra 도로 보급선)은 5,016개 육각 헥스로 정밀 계산
 */

const TERRAIN_META = {
  ROAD: {
    id: "ROAD",
    label: "길(가도)",
    moveCost: 1.0,
    messengerCost: 0.62,
    defBonus: 1.0,
    atkModifier: 1.0,
    fireRisk: 0.3,
    ambushBonus: 1.0,
    visionPenalty: 0,
    cavalryBonus: 1.15
  },
  PLAIN: {
    id: "PLAIN",
    label: "평지",
    moveCost: 1.32,
    messengerCost: 1.0,
    defBonus: 1.0,
    atkModifier: 1.0,
    fireRisk: 0.38,
    ambushBonus: 1.0,
    visionPenalty: 0,
    cavalryBonus: 1.12
  },
  FOREST: {
    id: "FOREST",
    label: "숲(밀림)",
    moveCost: 1.75,
    messengerCost: 1.38,
    defBonus: 1.25,
    atkModifier: 0.95,
    fireRisk: 0.95, // 화공 최적 & 확산
    ambushBonus: 1.38,
    visionPenalty: 1,
    cavalryBonus: 0.8
  },
  MOUNTAIN: {
    id: "MOUNTAIN",
    label: "산악",
    moveCost: 2.4,
    messengerCost: 1.85,
    defBonus: 1.48,
    atkModifier: 0.9,
    fireRisk: 0.35,
    ambushBonus: 1.28,
    visionPenalty: 1,
    cavalryBonus: 0.62,
    archerBonus: 1.25
  },
  RIVER: {
    id: "RIVER",
    label: "강(하천)",
    moveCost: 2.9,
    messengerCost: 2.1,
    defBonus: 1.35,
    atkModifier: 0.72, // 도하 공격 페널티
    fireRisk: 0.0, // 화공 차단
    ambushBonus: 1.0,
    visionPenalty: 0,
    cavalryBonus: 0.6
  },
  CASTLE: {
    id: "CASTLE",
    label: "성(관문)",
    moveCost: 1.05,
    messengerCost: 0.68,
    defBonus: 1.55,
    atkModifier: 1.0,
    fireRisk: 0.45,
    ambushBonus: 1.0,
    visionPenalty: 0,
    cavalryBonus: 0.85
  }
};

// 실사 지도(성도-파-가맹관-하변-한중분지-진령-장안-동관-상용)에 정밀 정렬된 24개 역사 거점
const CASTLE_DEFS = [
  // === 촉한 (SHU) 익주·파촉 후방 및 북상 거점 ===
  {
    id: "chengdu",
    name: "성도",
    col: 6,
    row: 61,
    faction: "SHU",
    weight: 95,
    maxDefense: 130,
    initialSupplies: 120000,
    supplyProductionPerDay: 3800,
    description: "익주의 수도이자 촉한 최대 후방 병참 기지. 금우도를 통해 8만 대군에 군량을 공급한다."
  },
  {
    id: "jiange",
    name: "검각",
    col: 17,
    row: 48,
    faction: "SHU",
    weight: 62,
    maxDefense: 115,
    initialSupplies: 38000,
    supplyProductionPerDay: 900,
    description: "성도와 가맹관을 잇는 천험의 산악 관문."
  },
  {
    id: "jiamengguan",
    name: "가맹관",
    col: 21,
    row: 43,
    faction: "SHU",
    isHQ: true,
    weight: 120,
    maxDefense: 120,
    initialSupplies: 115000,
    supplyProductionPerDay: 4200,
    description: "촉한 유비 전방 총지휘부 본영. 8만 공세군의 금우도와 하변 북상로가 갈라지는 전략 요충."
  },
  {
    id: "bazhong",
    name: "파(파중)",
    col: 31,
    row: 49,
    faction: "SHU",
    weight: 60,
    maxDefense: 85,
    initialSupplies: 22000,
    supplyProductionPerDay: 650,
    description: "파서·파중 지역 거점. 미창도를 통해 한중 남정으로 우회 보급·진격할 수 있다."
  },
  {
    id: "baishuiguan",
    name: "백수관",
    col: 23,
    row: 38,
    faction: "SHU",
    weight: 65,
    maxDefense: 80,
    initialSupplies: 20000,
    supplyProductionPerDay: 450,
    description: "가맹관 북쪽 관문. 양평관 정면과 무도·하변 우회로의 분기점."
  },
  {
    id: "wudu",
    name: "무도",
    col: 15,
    row: 29,
    faction: "SHU",
    weight: 58,
    maxDefense: 70,
    initialSupplies: 12000,
    supplyProductionPerDay: 220,
    description: "서북 산악 협곡 거점. 장비·마초군이 하변으로 북상하는 핵심 보급 중계지."
  },
  {
    id: "xiabian",
    name: "하변",
    col: 19,
    row: 23,
    faction: "SHU",
    weight: 76,
    maxDefense: 80,
    initialSupplies: 15000,
    supplyProductionPerDay: 300,
    description: "서북 격전지. 장비·마초·오란·뇌동이 북상해 조홍과 격돌한 전략 요충지."
  },
  {
    id: "mamingge",
    name: "마명각",
    col: 24,
    row: 34,
    faction: "SHU",
    weight: 56,
    maxDefense: 65,
    initialSupplies: 12000,
    supplyProductionPerDay: 200,
    description: "양평관 남서쪽의 험준한 잔도 요새. 금우도 보급의 목줄."
  },

  // === 중앙 한중 분지 & 한수 강 계곡 (핵심 결전지) ===
  {
    id: "yangpingguan",
    name: "양평관",
    col: 26,
    row: 32,
    faction: "WEI",
    weight: 95,
    maxDefense: 105,
    initialSupplies: 24000,
    supplyProductionPerDay: 450,
    description: "한중 분지 서쪽 입구를 봉쇄하는 철벽 관문. 서황·장합이 유비 본대를 저지한 요새."
  },
  {
    id: "tiandangshan",
    name: "천탕산",
    col: 28,
    row: 27,
    faction: "WEI",
    weight: 68,
    maxDefense: 75,
    initialSupplies: 13000,
    supplyProductionPerDay: 200,
    description: "양평관 북쪽 진령 남단의 험준한 산채이자 조위 전방 군량 저장고."
  },
  {
    id: "mianyang",
    name: "면양",
    col: 31,
    row: 31,
    faction: "WEI",
    weight: 74,
    maxDefense: 80,
    initialSupplies: 18000,
    supplyProductionPerDay: 400,
    description: "한수 도하 교량을 품은 분지 서부 요충지. 정군산과 마주 보고 있다."
  },
  {
    id: "dingjunshan",
    name: "정군산",
    col: 32,
    row: 35,
    faction: "WEI",
    weight: 96,
    maxDefense: 90,
    initialSupplies: 18000,
    supplyProductionPerDay: 250,
    description: "한중 분지를 굽어보는 남쪽 결정적 고지. 황충·법정과 하후연이 맞붙은 운명의 전장."
  },
  {
    id: "nanzheng",
    name: "남정(한중)",
    col: 36,
    row: 29,
    faction: "WEI",
    weight: 115,
    maxDefense: 115,
    initialSupplies: 36000,
    supplyProductionPerDay: 950,
    description: "한중 분지의 심장부이자 한중 태수부. 점령 시 한중 공방전의 주도권을 장악한다."
  },
  {
    id: "baozhong",
    name: "포중",
    col: 34,
    row: 26,
    faction: "WEI",
    weight: 84,
    maxDefense: 85,
    initialSupplies: 22000,
    supplyProductionPerDay: 400,
    description: "진령을 관통하는 포야도 남단 출구. 장안~한중 보급선의 생명선."
  },
  {
    id: "chenggu",
    name: "성고",
    col: 41,
    row: 29,
    faction: "WEI",
    weight: 70,
    maxDefense: 75,
    initialSupplies: 18000,
    supplyProductionPerDay: 400,
    description: "한중 분지 동쪽 관문. 자오도와 한수 동가도의 합류 지점."
  },
  {
    id: "micang",
    name: "미창산채",
    col: 36,
    row: 41,
    faction: "NEUTRAL",
    weight: 58,
    maxDefense: 60,
    initialSupplies: 10000,
    supplyProductionPerDay: 180,
    description: "대바산·미창산맥의 깊은 숲 산채. 화공·매복과 파중 우회 보급의 요충."
  },
  {
    id: "xicheng",
    name: "서성",
    col: 49,
    row: 39,
    faction: "WEI",
    weight: 70,
    maxDefense: 80,
    initialSupplies: 19000,
    supplyProductionPerDay: 450,
    description: "한수 동부 협곡의 전략 성채. 남정과 상용을 잇는 수륙 교통 중심."
  },
  {
    id: "shangyong",
    name: "상용",
    col: 64,
    row: 37,
    faction: "NEUTRAL",
    weight: 72,
    maxDefense: 80,
    initialSupplies: 18000,
    supplyProductionPerDay: 450,
    description: "한수 하류 동남부 요새. 형주·양양 방면과 연결되는 동부 측면 거점."
  },

  // === 조위 (WEI) 진령 북부 관중 평원 ===
  {
    id: "sanguan",
    name: "산관",
    col: 27,
    row: 17,
    faction: "WEI",
    weight: 74,
    maxDefense: 90,
    initialSupplies: 22000,
    supplyProductionPerDay: 400,
    description: "진창도 남쪽 산악 관문. 조홍군이 하변으로 남하하는 전진 기지."
  },
  {
    id: "chencang",
    name: "진창",
    col: 31,
    row: 13,
    faction: "WEI",
    weight: 78,
    maxDefense: 100,
    initialSupplies: 28000,
    supplyProductionPerDay: 700,
    description: "관중 서부 위수변의 난공불락 요새. 진창도 보급의 시발점."
  },
  {
    id: "wuzhangyuan",
    name: "오장원",
    col: 39,
    row: 15,
    faction: "WEI",
    weight: 72,
    maxDefense: 85,
    initialSupplies: 22000,
    supplyProductionPerDay: 500,
    description: "위수 남안의 고원 요충지. 진창과 야곡구를 잇는 관중 서남 방어선."
  },
  {
    id: "yegukou",
    name: "야곡구",
    col: 41,
    row: 17,
    faction: "WEI",
    weight: 86,
    maxDefense: 95,
    initialSupplies: 30000,
    supplyProductionPerDay: 650,
    description: "포야도 북단 입구. 여기가 차단되면 한중 방면 조위군의 주력 보급선이 끊긴다."
  },
  {
    id: "ziwukou",
    name: "자오곡구",
    col: 49,
    row: 19,
    faction: "WEI",
    weight: 72,
    maxDefense: 80,
    initialSupplies: 18000,
    supplyProductionPerDay: 350,
    description: "장안 바로 남쪽 자오도의 입구. 험준하나 한중 동부와 장안을 최단거리로 잇는다."
  },
  {
    id: "changan",
    name: "장안",
    col: 50,
    row: 14,
    faction: "WEI",
    isHQ: true,
    weight: 120,
    maxDefense: 130,
    initialSupplies: 125000,
    supplyProductionPerDay: 4800,
    description: "조위 조조 총지휘부 본영. 초반 5만 주둔군을 지원하고 중후반 10만 친정 본대가 집결한다."
  },
  {
    id: "tongguan",
    name: "동관",
    col: 62,
    row: 10,
    faction: "WEI",
    weight: 82,
    maxDefense: 120,
    initialSupplies: 90000,
    supplyProductionPerDay: 3200,
    description: "황하와 위수가 합류하는 관중 동쪽 대관문. 조조 친정 10만 대군의 진입 및 병참 기지."
  }
];

// 실사 지도의 실제 산맥 계곡과 하천 통로를 따라 이어지는 역사적 도로 간선망 (35개 간선)
const ROAD_CONNECTIONS = [
  // 촉한 후방 (성도 -> 검각 -> 가맹관 / 파)
  { from: "chengdu", to: "jiange", name: "촉도 본가도" },
  { from: "chengdu", to: "bazhong", name: "파촉 동가도" },
  { from: "jiange", to: "jiamengguan", name: "검각 잔도" },
  { from: "jiange", to: "bazhong", name: "파서 연결로" },
  { from: "jiamengguan", to: "baishuiguan", name: "금우도 남단" },
  { from: "jiamengguan", to: "bazhong", name: "가릉 동로" },

  // 서북 하변 방면 (장비·마초 북상로 vs 조홍 남하로)
  { from: "baishuiguan", to: "wudu", name: "음평·무도로" },
  { from: "wudu", to: "xiabian", name: "하변 협곡로" },
  { from: "xiabian", to: "sanguan", name: "기산·고도 북로" },
  { from: "xiabian", to: "tiandangshan", name: "서북 우회 산로" },
  { from: "xiabian", to: "yangpingguan", name: "가릉 상류로" },

  // 금우도 정면 & 미창도 우회로
  { from: "baishuiguan", to: "mamingge", name: "금우도 잔도" },
  { from: "mamingge", to: "yangpingguan", name: "양평 가도" },
  { from: "mamingge", to: "dingjunshan", name: "정군 남로" },
  { from: "bazhong", to: "micang", name: "미창도 남단" },
  { from: "micang", to: "dingjunshan", name: "정군 우회 산로" },
  { from: "micang", to: "nanzheng", name: "미창도 북단" },
  { from: "micang", to: "xicheng", name: "대바산 동로" },

  // 한중 분지 & 한수 강 계곡 가도
  { from: "yangpingguan", to: "mianyang", name: "한수 서가도" },
  { from: "yangpingguan", to: "tiandangshan", name: "천탕 군도" },
  { from: "mianyang", to: "dingjunshan", name: "정군 도하로" },
  { from: "mianyang", to: "nanzheng", name: "한수 중가도" },
  { from: "dingjunshan", to: "nanzheng", name: "남정 남가도" },
  { from: "nanzheng", to: "baozhong", name: "포야도 남구" },
  { from: "tiandangshan", to: "baozhong", name: "북산 연결로" },
  { from: "nanzheng", to: "chenggu", name: "한중 동가도" },
  { from: "chenggu", to: "xicheng", name: "한수 협곡로" },
  { from: "xicheng", to: "shangyong", name: "상용 가도" },

  // 진령 산맥 종단 3대 협곡로 (진창도 · 포야도 · 자오도)
  { from: "tiandangshan", to: "sanguan", name: "진창도 남잔도" },
  { from: "baozhong", to: "yegukou", name: "포야도 잔도" },
  { from: "chenggu", to: "ziwukou", name: "자오도 잔도" },
  { from: "xicheng", to: "ziwukou", name: "진령 동남 소로" },

  // 관중 평원 위수 대가도 (조위 본영 보급망)
  { from: "sanguan", to: "chencang", name: "진창도 북구" },
  { from: "chencang", to: "wuzhangyuan", name: "위수 서가도" },
  { from: "wuzhangyuan", to: "yegukou", name: "미현·야곡로" },
  { from: "yegukou", to: "changan", name: "관중 본가도" },
  { from: "ziwukou", to: "changan", name: "자오·장안로" },
  { from: "changan", to: "tongguan", name: "위수 동관대가도" }
];

function buildHanzhongMap() {
  const gridPath = path.join(__dirname, "terrainGrid.json");
  const raw = JSON.parse(fs.readFileSync(gridPath, "utf8"));
  const MAP_WIDTH = raw.cols;
  const MAP_HEIGHT = raw.rows;
  const terrainGrid = raw.grid;

  const hexes = {};
  for (let row = 0; row < MAP_HEIGHT; row++) {
    for (let col = 0; col < MAP_WIDTH; col++) {
      const key = hexKey(col, row);
      const terrain = terrainGrid[row]?.[col] || "PLAIN";
      hexes[key] = {
        key,
        col,
        row,
        terrain,
        hasBridge: false,
        castleId: null,
        name: null,
        weight:
          terrain === "RIVER"
            ? 14
            : terrain === "MOUNTAIN"
            ? 8
            : terrain === "FOREST"
            ? 6
            : 4,
        roadEdgeIds: []
      };
    }
  }

  // 1. 성채 배치
  const castles = {};
  const castleByHex = {};
  for (const def of CASTLE_DEFS) {
    const key = hexKey(def.col, def.row);
    const h = hexes[key];
    if (!h) continue;
    h.terrain = "CASTLE";
    h.castleId = def.id;
    h.name = def.name;
    h.weight = def.weight;
    castles[def.id] = {
      ...def,
      hexKey: key
    };
    castleByHex[key] = def.id;
  }

  const tempMap = { width: MAP_WIDTH, height: MAP_HEIGHT, hexes };

  // 2. 도로 간선망 구축 — 실제 위성 지형의 평지·계곡을 자연스럽게 따라가도록 지형 가중 A* 경로로 생성!
  const roadEdges = [];
  const roadAdj = {};
  for (const cId of Object.keys(castles)) roadAdj[cId] = [];

  ROAD_CONNECTIONS.forEach((conn, idx) => {
    const cFrom = castles[conn.from];
    const cTo = castles[conn.to];
    if (!cFrom || !cTo) return;

    const routed = findHexPath(tempMap, cFrom.hexKey, cTo.hexKey, (hexObj) => {
      if (hexObj.terrain === "CASTLE" || hexObj.terrain === "ROAD") return 0.95;
      if (hexObj.terrain === "PLAIN") return 1.05;
      if (hexObj.terrain === "FOREST") return 1.65;
      if (hexObj.terrain === "MOUNTAIN") return 2.85;
      if (hexObj.terrain === "RIVER") return 3.6;
      return 1.5;
    });

    const hexPath = routed
      ? routed.path
      : hexLine({ col: cFrom.col, row: cFrom.row }, { col: cTo.col, row: cTo.row }).map((p) => p.key);

    const edgeId = `road_${idx}_${conn.from}_${conn.to}`;

    for (let i = 1; i < hexPath.length - 1; i++) {
      const k = hexPath[i];
      const hex = hexes[k];
      if (!hex) continue;
      if (hex.terrain === "CASTLE") {
        // pass through
      } else if (hex.terrain === "RIVER") {
        hex.hasBridge = true;
        hex.weight = Math.max(hex.weight, 26); // 하천 교량/나루터
      } else {
        hex.terrain = "ROAD";
        hex.weight = Math.max(hex.weight, 12);
      }
      if (!hex.roadEdgeIds.includes(edgeId)) {
        hex.roadEdgeIds.push(edgeId);
      }
    }

    hexes[cFrom.hexKey].roadEdgeIds.push(edgeId);
    hexes[cTo.hexKey].roadEdgeIds.push(edgeId);

    const edgeObj = {
      id: edgeId,
      name: conn.name,
      fromCastle: conn.from,
      toCastle: conn.to,
      fromHex: cFrom.hexKey,
      toHex: cTo.hexKey,
      hexPath,
      length: hexPath.length - 1
    };
    roadEdges.push(edgeObj);
    roadAdj[conn.from].push({ to: conn.to, edgeId, length: edgeObj.length });
    roadAdj[conn.to].push({ to: conn.from, edgeId, length: edgeObj.length });
  });

  const strategicPoints = Object.values(castles).map((c) => ({
    id: c.id,
    name: c.name,
    hexKey: c.hexKey,
    col: c.col,
    row: c.row,
    weight: c.weight,
    isHQ: !!c.isHQ,
    initialFaction: c.faction
  }));

  return {
    width: MAP_WIDTH,
    height: MAP_HEIGHT,
    durationDays: 120,
    terrainMeta: TERRAIN_META,
    hexes,
    castles,
    castleByHex,
    roadEdges,
    roadAdj,
    strategicPoints
  };
}

module.exports = {
  TERRAIN_META,
  CASTLE_DEFS,
  buildHanzhongMap
};
