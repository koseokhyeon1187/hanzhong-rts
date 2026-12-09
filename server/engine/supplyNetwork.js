const { hexDistanceByKey, findHexPath } = require("../map/hexMath");

/**
 * 도로 간선망(Road Edge Graph) 기반 최적 보급선 계산 엔진 (Dijkstra)
 * - 적 부대가 도로 간선의 헥스를 점령하거나 격렬한 화공(fireIntensity >= 2)이 발생하면 해당 간선은 차단됨.
 * - 차단 시 자동으로 우회 도로 간선을 탐색하며, 모든 간선이 끊기면 전선 부대와 성채가 고립된다.
 * - AI 지휘관이 적의 보급선 후방을 포착하여 보급로 차단(RAID_SUPPLY) 작전을 펼칠 수 있는 표적 헥스도 계산한다.
 */

function computeFactionSupplyNetwork(map, world, faction) {
  const enemyFaction = faction === "SHU" ? "WEI" : "SHU";
  const hqCastleId = faction === "SHU" ? "jiamengguan" : "changan";
  const hqCastleState = world.castles[hqCastleId];

  // 적 전투 부대가 점령 중인 헥스 집합 (보급선 차단 유발)
  const enemyOccupiedHexes = new Set();
  for (const unit of Object.values(world.units)) {
    if (unit.faction !== enemyFaction || unit.destroyed) continue;
    if (unit.stats && unit.stats.totalTroops > 0) {
      enemyOccupiedHexes.add(unit.hexKey);
    }
  }

  // 간선별 차단 여부 판정
  const edgeMap = {};
  const blockedEdges = [];
  for (const edge of map.roadEdges) {
    let blockedBy = null;
    let blockingHex = null;

    for (let i = 1; i < edge.hexPath.length - 1; i++) {
      const hk = edge.hexPath[i];
      if (enemyOccupiedHexes.has(hk)) {
        blockedBy = "ENEMY";
        blockingHex = hk;
        break;
      }
      const fire = world.fires[hk];
      if (fire && fire.intensity >= 2) {
        blockedBy = "FIRE";
        blockingHex = hk;
        break;
      }
    }

    const fromOwner = world.castles[edge.fromCastle]?.faction;
    const toOwner = world.castles[edge.toCastle]?.faction;
    if (!blockedBy && (fromOwner === enemyFaction || toOwner === enemyFaction)) {
      blockedBy = "ENEMY_CASTLE";
    }

    edgeMap[edge.id] = {
      edge,
      blocked: !!blockedBy,
      blockedBy,
      blockingHex
    };
    if (blockedBy) {
      blockedEdges.push({
        edgeId: edge.id,
        name: edge.name,
        blockedBy,
        blockingHex
      });
    }
  }

  // 본영이 함락되었으면 보급망 붕괴
  if (!hqCastleState || hqCastleState.faction !== faction) {
    return {
      faction,
      hqCastleId,
      connectedCastles: {},
      activeEdgeIds: [],
      activeSupplyHexes: [],
      blockedEdges,
      unitSupply: {}
    };
  }

  // Dijkstra: HQ 성채 -> 모든 아군 성채 최단 보급 경로 계산
  const dist = {};
  const prev = {};
  const visited = new Set();
  for (const cId of Object.keys(map.castles)) {
    dist[cId] = Infinity;
  }
  dist[hqCastleId] = 0;

  while (true) {
    let u = null;
    let best = Infinity;
    for (const cId of Object.keys(dist)) {
      if (!visited.has(cId) && dist[cId] < best) {
        best = dist[cId];
        u = cId;
      }
    }
    if (!u || best === Infinity) break;
    visited.add(u);

    const neighbors = map.roadAdj[u] || [];
    for (const nb of neighbors) {
      const info = edgeMap[nb.edgeId];
      if (!info || info.blocked) continue;
      const toState = world.castles[nb.to];
      if (!toState || toState.faction !== faction) continue;

      const alt = dist[u] + nb.length;
      if (alt < dist[nb.to]) {
        dist[nb.to] = alt;
        prev[nb.to] = { from: u, edgeId: nb.edgeId };
      }
    }
  }

  const connectedCastles = {};
  const activeEdgeSet = new Set();
  const activeSupplyHexSet = new Set();

  for (const cId of Object.keys(map.castles)) {
    if (dist[cId] === Infinity) continue;
    const castle = map.castles[cId];
    const edgePath = [];
    let cur = cId;
    while (prev[cur]) {
      edgePath.unshift(prev[cur].edgeId);
      activeEdgeSet.add(prev[cur].edgeId);
      cur = prev[cur].from;
    }
    connectedCastles[cId] = {
      castleId: cId,
      hexKey: castle.hexKey,
      distance: dist[cId],
      edgePath
    };
    activeSupplyHexSet.add(castle.hexKey);
  }

  for (const eid of activeEdgeSet) {
    const e = edgeMap[eid].edge;
    for (const hk of e.hexPath) {
      activeSupplyHexSet.add(hk);
    }
  }

  // 각 아군 부대의 보급선 연결 상태 계산
  const unitSupply = {};
  const supplyAnchorHexes = Array.from(activeSupplyHexSet);

  for (const unit of Object.values(world.units)) {
    if (unit.faction !== faction || unit.destroyed) continue;

    // 1) 이미 활성 보급선 헥스 위에 있음
    if (activeSupplyHexSet.has(unit.hexKey)) {
      unitSupply[unit.unitId] = {
        connected: true,
        distanceToLine: 0,
        anchorHex: unit.hexKey,
        supplyRateMultiplier: 1.0
      };
      continue;
    }

    // 2) 가장 가까운 보급선 헥스까지의 직선거리 4 이내 + 적/화공 우회 가능 여부
    let nearestHex = null;
    let nearestDist = Infinity;
    for (const anchor of supplyAnchorHexes) {
      const d = hexDistanceByKey(unit.hexKey, anchor);
      if (d < nearestDist) {
        nearestDist = d;
        nearestHex = anchor;
      }
    }

    if (nearestHex && nearestDist <= 7) {
      const link = findHexPath(map, unit.hexKey, nearestHex, (hexObj) => {
        if (enemyOccupiedHexes.has(hexObj.key)) return Infinity;
        if (world.fires[hexObj.key]?.intensity >= 2) return Infinity;
        return map.terrainMeta[hexObj.terrain]?.moveCost || 1.5;
      });
      if (link && link.path.length <= 10) {
        unitSupply[unit.unitId] = {
          connected: true,
          distanceToLine: link.path.length - 1,
          anchorHex: nearestHex,
          supplyRateMultiplier: Math.max(0.45, 1.0 - (link.path.length - 1) * 0.08)
        };
        continue;
      }
    }

    // 3) 보급선이 끊겨 있더라도, 비축 군량이 있는 아군 성채에 직접 주둔 중이면 임시 자급 가능
    const standingCastleId = map.castleByHex[unit.hexKey];
    if (
      standingCastleId &&
      world.castles[standingCastleId]?.faction === faction &&
      (world.castles[standingCastleId]?.supplies || 0) > 500
    ) {
      unitSupply[unit.unitId] = {
        connected: false,
        depotFallback: true,
        distanceToLine: 99,
        anchorHex: unit.hexKey,
        supplyRateMultiplier: 0.5
      };
      continue;
    }

    unitSupply[unit.unitId] = {
      connected: false,
      depotFallback: false,
      distanceToLine: 99,
      anchorHex: null,
      supplyRateMultiplier: 0
    };
  }

  return {
    faction,
    hqCastleId,
    connectedCastles,
    activeEdgeIds: Array.from(activeEdgeSet),
    activeSupplyHexes: supplyAnchorHexes,
    blockedEdges,
    unitSupply
  };
}

/**
 * AI 지휘관이 적의 보급선 후방을 타격(보급로 차단)할 최적의 도로 헥스 후보를 탐색
 */
function findEnemySupplyRaidTargets(map, world, attackerFaction, maxDistanceFromHex, fromHexKey) {
  const enemyFaction = attackerFaction === "SHU" ? "WEI" : "SHU";
  const enemyNet = computeFactionSupplyNetwork(map, world, enemyFaction);
  const candidates = [];

  for (const eid of enemyNet.activeEdgeIds) {
    const edge = map.roadEdges.find((e) => e.id === eid);
    if (!edge || edge.hexPath.length < 3) continue;

    // 간선의 중간 헥스(성채가 아닌 도로/교량 지점)가 최고의 보급로 차단 지점
    const midIdx = Math.floor(edge.hexPath.length / 2);
    const targetHex = edge.hexPath[midIdx];
    const dist = hexDistanceByKey(fromHexKey, targetHex);
    if (dist > maxDistanceFromHex) continue;

    const hexObj = map.hexes[targetHex];
    const castleWeight =
      (map.castles[edge.fromCastle]?.weight || 50) +
      (map.castles[edge.toCastle]?.weight || 50);

    candidates.push({
      hexKey: targetHex,
      edgeId: edge.id,
      edgeName: edge.name,
      terrain: hexObj.terrain,
      distance: dist,
      priority: Math.round(castleWeight * 0.6 - dist * 5 + (hexObj.hasBridge ? 25 : 0))
    });
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates.slice(0, 5);
}

module.exports = {
  computeFactionSupplyNetwork,
  findEnemySupplyRaidTargets
};
