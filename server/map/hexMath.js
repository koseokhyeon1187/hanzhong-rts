/**
 * 육각형 맵 좌표 및 탐색 유틸리티 (Pointy-top, Odd-r offset 좌표계)
 * col: 0..width-1, row: 0..height-1
 */

function hexKey(col, row) {
  return `${col},${row}`;
}

function parseHexKey(key) {
  const [c, r] = key.split(",").map(Number);
  return { col: c, row: r };
}

// Odd-r offset -> Cube coordinates (x, y, z)
function offsetToCube(col, row) {
  const x = col - ((row - (row & 1)) >> 1);
  const z = row;
  const y = -x - z;
  return { x, y, z };
}

// Cube -> Odd-r offset
function cubeToOffset(x, y, z) {
  const col = x + ((z - (z & 1)) >> 1);
  const row = z;
  return { col, row };
}

function hexDistance(a, b) {
  const ca = offsetToCube(a.col, a.row);
  const cb = offsetToCube(b.col, b.row);
  return Math.max(
    Math.abs(ca.x - cb.x),
    Math.abs(ca.y - cb.y),
    Math.abs(ca.z - cb.z)
  );
}

function hexDistanceByKey(k1, k2) {
  return hexDistance(parseHexKey(k1), parseHexKey(k2));
}

const EVEN_ROW_DIRS = [
  [+1, 0], [0, -1], [-1, -1],
  [-1, 0], [-1, +1], [0, +1]
];

const ODD_ROW_DIRS = [
  [+1, 0], [+1, -1], [0, -1],
  [-1, 0], [0, +1], [+1, +1]
];

function getNeighbors(col, row, width, height) {
  const dirs = (row & 1) === 1 ? ODD_ROW_DIRS : EVEN_ROW_DIRS;
  const result = [];
  for (const [dc, dr] of dirs) {
    const nc = col + dc;
    const nr = row + dr;
    if (nc >= 0 && nc < width && nr >= 0 && nr < height) {
      result.push({ col: nc, row: nr, key: hexKey(nc, nr) });
    }
  }
  return result;
}

function getHexesInRadius(centerCol, centerRow, radius, width, height) {
  const result = [];
  const center = { col: centerCol, row: centerRow };
  for (let r = Math.max(0, centerRow - radius); r <= Math.min(height - 1, centerRow + radius); r++) {
    for (let c = Math.max(0, centerCol - radius - 1); c <= Math.min(width - 1, centerCol + radius + 1); c++) {
      if (hexDistance(center, { col: c, row: r }) <= radius) {
        result.push({ col: c, row: r, key: hexKey(c, r) });
      }
    }
  }
  return result;
}

function cubeLerp(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t
  };
}

function cubeRound(cube) {
  let rx = Math.round(cube.x);
  let ry = Math.round(cube.y);
  let rz = Math.round(cube.z);
  const dx = Math.abs(rx - cube.x);
  const dy = Math.abs(ry - cube.y);
  const dz = Math.abs(rz - cube.z);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  return { x: rx, y: ry, z: rz };
}

function hexLine(a, b) {
  const N = hexDistance(a, b);
  if (N === 0) return [{ col: a.col, row: a.row, key: hexKey(a.col, a.row) }];
  const ca = offsetToCube(a.col, a.row);
  const cb = offsetToCube(b.col, b.row);
  // Nudge slightly to avoid ambiguous edges
  const aNudge = { x: ca.x + 1e-6, y: ca.y + 1e-6, z: ca.z - 2e-6 };
  const bNudge = { x: cb.x + 1e-6, y: cb.y + 1e-6, z: cb.z - 2e-6 };
  const results = [];
  for (let i = 0; i <= N; i++) {
    const rounded = cubeRound(cubeLerp(aNudge, bNudge, i / N));
    const off = cubeToOffset(rounded.x, rounded.y, rounded.z);
    results.push({ col: off.col, row: off.row, key: hexKey(off.col, off.row) });
  }
  return results;
}

/**
 * A* 최단 경로 탐색
 * @param {object} map - hanzhongMap 객체
 * @param {string} startKey
 * @param {string} goalKey
 * @param {function} costFn - (hexObj, fromKey) => number (Infinity면 통행 불가)
 * @returns {{ path: string[], totalCost: number } | null}
 */
function findHexPath(map, startKey, goalKey, costFn) {
  if (!startKey || !goalKey) return null;
  if (startKey === goalKey) return { path: [startKey], totalCost: 0 };
  if (!map.hexes[startKey] || !map.hexes[goalKey]) return null;

  const goalPos = parseHexKey(goalKey);
  const openSet = new Set([startKey]);
  const cameFrom = {};
  const gScore = { [startKey]: 0 };
  const fScore = { [startKey]: hexDistance(parseHexKey(startKey), goalPos) * 0.7 };
  const closed = new Set();

  while (openSet.size > 0) {
    let current = null;
    let lowestF = Infinity;
    for (const k of openSet) {
      const f = fScore[k] ?? Infinity;
      if (f < lowestF) {
        lowestF = f;
        current = k;
      }
    }

    if (!current) break;
    if (current === goalKey) {
      const path = [current];
      let cur = current;
      while (cameFrom[cur]) {
        cur = cameFrom[cur];
        path.unshift(cur);
      }
      return { path, totalCost: gScore[goalKey] };
    }

    openSet.delete(current);
    closed.add(current);

    const curPos = parseHexKey(current);
    const neighbors = getNeighbors(curPos.col, curPos.row, map.width, map.height);
    for (const n of neighbors) {
      if (closed.has(n.key)) continue;
      const nHex = map.hexes[n.key];
      const stepCost = costFn(nHex, current);
      if (!isFinite(stepCost)) continue;

      const tentativeG = gScore[current] + stepCost;
      if (tentativeG < (gScore[n.key] ?? Infinity)) {
        cameFrom[n.key] = current;
        gScore[n.key] = tentativeG;
        fScore[n.key] = tentativeG + hexDistance(n, goalPos) * 0.7;
        openSet.add(n.key);
      }
    }
  }

  return null;
}

module.exports = {
  hexKey,
  parseHexKey,
  offsetToCube,
  cubeToOffset,
  hexDistance,
  hexDistanceByKey,
  getNeighbors,
  getHexesInRadius,
  hexLine,
  findHexPath
};
