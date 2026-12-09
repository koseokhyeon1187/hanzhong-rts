/**
 * 한중 공방전 (217~219) 실사 위성 지형도 기반 초대형 전장 렌더러
 * - 내부 시뮬레이션은 76x66 (5,016 헥스) 격자로 정밀 구동되지만,
 *   플레이어 화면에는 육각 판도(격자선)가 전혀 보이지 않고 실사 위성 지형도만 표시됨.
 * - 부드러운 원형 페더링 안개(Offscreen Fog Mask) + 계곡 도로·보급선 + 아군 부대 부드러운 실시간 이동.
 */
class HexMapRenderer {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas.getContext("2d");

    // 76 x 66 (5,016 헥스)를 3456 x 2592 초대형 실사 지도 월드 좌표에 1:1 매핑
    this.widthCols = 76;
    this.heightRows = 66;
    this.worldWidth = 3456;
    this.worldHeight = 2592;

    this.offsetX = 0;
    this.offsetY = 0;
    this.scale = 0.55;

    this.isDragging = false;
    this.dragMoved = false;
    this.lastMouse = { x: 0, y: 0 };

    this.staticData = null;
    this.view = null;
    this.selectedHexKey = null;
    this.selectedUnitId = null;
    this.onHexClick = null;

    // 실사 위성 지형 이미지 로드
    this.bgImage = new Image();
    this.bgLoaded = false;
    this.bgImage.onload = () => {
      this.bgLoaded = true;
      this.render();
    };
    this.bgImage.src = "./assets/hanzhong_satellite.jpg";

    // 오프스크린 부드러운 전장의 안개 마스크 (육각 경계 전혀 없이 자연스러운 안개)
    this.fogCanvas = document.createElement("canvas");
    this.fogCanvas.width = 1152;
    this.fogCanvas.height = 864;
    this.fogCtx = this.fogCanvas.getContext("2d");
    this.lastFogSignature = "";

    this.bindEvents();
    this.resize();
    window.addEventListener("resize", () => this.resize());
    this.startAnimLoop();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = parent.getBoundingClientRect();
    this.canvas.width = Math.max(320, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(260, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    this.render();
  }

  // 내부 76x66 Odd-r 헥스 좌표 -> 실사 지도 월드 픽셀 좌표 (terrainGrid.json 추출 공식과 100% 일치)
  hexToWorld(col, row) {
    const SQRT3 = Math.sqrt(3);
    const totalWx = SQRT3 * (this.widthCols + 0.5);
    const totalWy = 1.5 * this.heightRows + 0.5;
    const wx = SQRT3 * (col + 0.5 * (row & 1)) + SQRT3 * 0.5;
    const wy = 1.5 * row + 1.0;
    return {
      x: (wx / totalWx) * this.worldWidth,
      y: (wy / totalWy) * this.worldHeight
    };
  }

  hexKeyToWorld(key) {
    const [c, r] = key.split(",").map(Number);
    return this.hexToWorld(c, r);
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale
    };
  }

  // 클릭한 실사 지도 픽셀 -> 내부 비가시 육각 헥스 좌표로 역변환 (빠른 근접 탐색)
  pickHexAtScreen(sx, sy) {
    const w = this.screenToWorld(sx, sy);
    if (w.x < 0 || w.y < 0 || w.x > this.worldWidth || w.y > this.worldHeight) return null;

    const approxRow = Math.round(((w.y / this.worldHeight) * (1.5 * this.heightRows + 0.5) - 1.0) / 1.5);
    const approxCol = Math.round((w.x / this.worldWidth) * (this.widthCols + 0.5) - 0.5);

    let bestKey = null;
    let bestDistSq = Infinity;
    for (let r = Math.max(0, approxRow - 2); r <= Math.min(this.heightRows - 1, approxRow + 2); r++) {
      for (let c = Math.max(0, approxCol - 2); c <= Math.min(this.widthCols - 1, approxCol + 2); c++) {
        const p = this.hexToWorld(c, r);
        const dx = w.x - p.x;
        const dy = w.y - p.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestKey = `${c},${r}`;
        }
      }
    }
    return bestKey;
  }

  clampCamera() {
    if (!this.cssWidth || !this.cssHeight) return;
    const scaledW = this.worldWidth * this.scale;
    const scaledH = this.worldHeight * this.scale;
    const margin = 120;
    if (scaledW < this.cssWidth) {
      this.offsetX = (this.cssWidth - scaledW) / 2;
    } else {
      this.offsetX = Math.min(margin, Math.max(this.cssWidth - scaledW - margin, this.offsetX));
    }
    if (scaledH < this.cssHeight) {
      this.offsetY = (this.cssHeight - scaledH) / 2;
    } else {
      this.offsetY = Math.min(margin, Math.max(this.cssHeight - scaledH - margin, this.offsetY));
    }
  }

  bindEvents() {
    this.canvas.addEventListener("mousedown", (e) => {
      this.isDragging = true;
      this.dragMoved = false;
      this.lastMouse = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener("mousemove", (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.lastMouse.x;
      const dy = e.clientY - this.lastMouse.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) this.dragMoved = true;
      this.offsetX += dx;
      this.offsetY += dy;
      this.clampCamera();
      this.lastMouse = { x: e.clientX, y: e.clientY };
      this.render();
    });

    window.addEventListener("mouseup", (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      if (!this.dragMoved) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
          const picked = this.pickHexAtScreen(sx, sy);
          if (picked) {
            this.selectedHexKey = picked;
            this.render();
            if (typeof this.onHexClick === "function") this.onHexClick(picked);
          }
        }
      }
    });

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        this.zoomAt(mx, my, factor);
      },
      { passive: false }
    );
  }

  zoomAt(cx, cy, factor) {
    const minScale = Math.min(
      (this.cssWidth || 700) / this.worldWidth,
      (this.cssHeight || 500) / this.worldHeight
    ) * 0.92;
    const newScale = Math.max(Math.max(0.22, minScale), Math.min(1.65, this.scale * factor));
    const ratio = newScale / this.scale;
    this.offsetX = cx - (cx - this.offsetX) * ratio;
    this.offsetY = cy - (cy - this.offsetY) * ratio;
    this.scale = newScale;
    this.clampCamera();
    this.render();
  }

  zoomBy(factor) {
    this.zoomAt((this.cssWidth || 680) / 2, (this.cssHeight || 480) / 2, factor);
  }

  centerOnHex(hexKey, desiredScale = null) {
    if (!hexKey) return;
    const p = this.hexKeyToWorld(hexKey);
    if (desiredScale !== null) this.scale = desiredScale;
    else this.scale = Math.max(this.scale, 0.58);
    this.offsetX = (this.cssWidth || 680) / 2 - p.x * this.scale;
    this.offsetY = (this.cssHeight || 480) / 2 - p.y * this.scale;
    this.clampCamera();
    this.render();
  }

  fitAll() {
    const sw = (this.cssWidth || 680) - 16;
    const sh = (this.cssHeight || 480) - 56;
    this.scale = Math.max(0.22, Math.min(sw / this.worldWidth, sh / this.worldHeight));
    this.offsetX = ((this.cssWidth || 680) - this.worldWidth * this.scale) / 2;
    this.offsetY = ((this.cssHeight || 480) - this.worldHeight * this.scale) / 2 - 14;
    this.render();
  }

  setData(staticData, view) {
    const firstLoad = !this.staticData && !!staticData;
    if (staticData) {
      this.staticData = staticData;
      this.widthCols = staticData.width;
      this.heightRows = staticData.height;
    }
    this.view = view;
    this.rebuildFogMaskIfNeeded();
    if (firstLoad && view?.hqHex) {
      this.resize();
      this.centerOnHex(view.hqHex, 0.56);
    } else {
      this.render();
    }
  }

  // 부드러운 원형 안개 마스크 재계산 (육각 격자 흔적 0%)
  rebuildFogMaskIfNeeded() {
    if (!this.view) return;
    const exploredKeys = Object.keys(this.view.exploredHexes || {});
    const liveUnits = Object.values(this.view.liveFriendlyUnits || {});
    const sig = `${exploredKeys.length}|${liveUnits.map((u) => u.hexKey).join(",")}`;
    if (sig === this.lastFogSignature) return;
    this.lastFogSignature = sig;

    const fctx = this.fogCtx;
    const fw = this.fogCanvas.width;
    const fh = this.fogCanvas.height;
    const sx = fw / this.worldWidth;
    const sy = fh / this.worldHeight;

    fctx.globalCompositeOperation = "source-over";
    fctx.clearRect(0, 0, fw, fh);
    // 미탐색 구역: 실사 지형의 어두운 실루엣만 은은하게 비치는 군막 전장의 안개
    fctx.fillStyle = "rgba(8, 11, 15, 0.74)";
    fctx.fillRect(0, 0, fw, fh);

    // 탐색된 구역 & 아군 부대 주변을 부드러운 원형 그라데이션으로 안개 걷어냄
    fctx.globalCompositeOperation = "destination-out";

    const punchCircle = (wx, wy, radiusWorld, strength = 1.0) => {
      const cx = wx * sx;
      const cy = wy * sy;
      const r = radiusWorld * sx;
      const grad = fctx.createRadialGradient(cx, cy, r * 0.25, cx, cy, r);
      grad.addColorStop(0, `rgba(0,0,0,${strength})`);
      grad.addColorStop(0.65, `rgba(0,0,0,${strength * 0.65})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      fctx.fillStyle = grad;
      fctx.beginPath();
      fctx.arc(cx, cy, r, 0, Math.PI * 2);
      fctx.fill();
    };

    // 탐색된 헥스들 (성능을 위해 2칸 간격 샘플 + 성채 전부)
    for (let i = 0; i < exploredKeys.length; i++) {
      const intel = this.view.exploredHexes[exploredKeys[i]];
      if (!intel) continue;
      if (!intel.castleId && ((intel.col + intel.row) & 1) === 1) continue;
      const p = this.hexToWorld(intel.col, intel.row);
      const age = Math.max(0, (this.view.gameDay || 1) - (intel.reportedAtDay || 1));
      const strength = age > 2.2 ? 0.62 : 0.94;
      punchCircle(p.x, p.y, intel.castleId ? 135 : 85, strength);
    }

    // 실시간 이동 중인 아군 부대 주변 시야 원형 클리어
    for (const u of liveUnits) {
      const p = this.getInterpolatedUnitPos(u);
      punchCircle(p.x, p.y, 175, 1.0);
    }

    fctx.globalCompositeOperation = "source-over";
  }

  getInterpolatedUnitPos(u) {
    const cur = this.hexKeyToWorld(u.hexKey);
    if (u.isMoving && u.nextHex && u.nextHex !== u.hexKey) {
      const nxt = this.hexKeyToWorld(u.nextHex);
      const t = Math.min(1, Math.max(0, u.moveProgress || 0));
      return {
        x: cur.x + (nxt.x - cur.x) * t,
        y: cur.y + (nxt.y - cur.y) * t
      };
    }
    return cur;
  }

  startAnimLoop() {
    const loop = () => {
      if (this.view && this.bgLoaded) {
        this.render();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  drawSmoothPolyline(ctx, points) {
    if (points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length - 1; i++) {
      const midX = (points[i].x + points[i + 1].x) / 2;
      const midY = (points[i].y + points[i + 1].y) / 2;
      ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  render() {
    const ctx = this.ctx;
    if (!ctx || !this.cssWidth) return;

    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    ctx.fillStyle = "#080b0f";
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    if (!this.view || !this.staticData) return;

    const explored = this.view.exploredHexes || {};
    const supplySet = new Set(this.view.knownSupplyHexes || []);
    const nowMs = Date.now();
    const pulse = (Math.sin(nowMs / 280) + 1) * 0.5;
    const invScale = 1 / Math.max(0.32, this.scale);

    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    // 1. 초대형 실사 위성 지형도 배경 (육각 격자 전혀 없음!)
    if (this.bgLoaded) {
      ctx.drawImage(this.bgImage, 0, 0, this.worldWidth, this.worldHeight);
      // 군막 작전도 느낌의 은은한 대비/톤 정리
      ctx.fillStyle = "rgba(10, 14, 18, 0.14)";
      ctx.fillRect(0, 0, this.worldWidth, this.worldHeight);
    }

    // 2. 탐색된 구간의 실제 역사 도로 간선망 & 활성 최적 보급선
    const dashOffset = -(nowMs / 45) % 24;
    for (const edge of this.staticData.roadEdges || []) {
      const pts = edge.hexPath;
      // 탐색된 연속 구간들만 부드러운 곡선으로 렌더링
      let seg = [];
      let segSupply = true;

      const flushSeg = () => {
        if (seg.length >= 2) {
          this.drawSmoothPolyline(ctx, seg);
          if (segSupply) {
            ctx.strokeStyle = "rgba(15, 22, 18, 0.65)";
            ctx.lineWidth = Math.max(4.5, 4 * invScale);
            ctx.setLineDash([]);
            ctx.stroke();

            ctx.strokeStyle = "rgba(82, 214, 148, 0.88)";
            ctx.lineWidth = Math.max(2.6, 2.4 * invScale);
            ctx.setLineDash([12, 8]);
            ctx.lineDashOffset = dashOffset;
            ctx.stroke();
            ctx.setLineDash([]);
          } else {
            ctx.strokeStyle = "rgba(218, 190, 140, 0.42)";
            ctx.lineWidth = Math.max(2.0, 1.8 * invScale);
            ctx.setLineDash([]);
            ctx.stroke();
          }
        }
        seg = [];
        segSupply = true;
      };

      for (let i = 0; i < pts.length; i++) {
        const k = pts[i];
        if (explored[k]) {
          const isSup = supplySet.has(k);
          if (seg.length > 0 && isSup !== segSupply) {
            seg.push(this.hexKeyToWorld(k));
            flushSeg();
            seg.push(this.hexKeyToWorld(k));
            segSupply = isSup;
          } else {
            if (seg.length === 0) segSupply = isSup;
            seg.push(this.hexKeyToWorld(k));
          }
        } else {
          flushSeg();
        }
      }
      flushSeg();
    }

    // 3. 부드러운 원형 전장의 안개 오버레이 (육각 경계 없음)
    ctx.drawImage(this.fogCanvas, 0, 0, this.worldWidth, this.worldHeight);

    // 4. 차단된 보급 간선 경고 X
    for (const blk of this.view.knownBlockedEdges || []) {
      if (!blk.blockingHex || !explored[blk.blockingHex]) continue;
      const p = this.hexKeyToWorld(blk.blockingHex);
      const r = 12 * invScale;
      ctx.strokeStyle = "#ff6b66";
      ctx.lineWidth = 3 * invScale;
      ctx.beginPath();
      ctx.moveTo(p.x - r, p.y - r);
      ctx.lineTo(p.x + r, p.y + r);
      ctx.moveTo(p.x + r, p.y - r);
      ctx.lineTo(p.x - r, p.y + r);
      ctx.stroke();
    }

    // 5. 화공 불길 VFX (탐색된 구역만)
    for (const intel of Object.values(explored)) {
      if (!intel.fireIntensity || intel.fireIntensity <= 0) continue;
      const p = this.hexToWorld(intel.col, intel.row);
      const r = (28 + pulse * 10) * Math.min(1.4, invScale);
      const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r);
      grad.addColorStop(0, "rgba(255, 200, 90, 0.85)");
      grad.addColorStop(0.5, "rgba(240, 92, 34, 0.55)");
      grad.addColorStop(1, "rgba(240, 92, 34, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. 역사 거점(성채·관문) 표식
    // 미탐색 대도시/주요 지명은 고지도 희미한 지명으로만 표시, 탐색된 거점은 진영 깃발과 수비도 표시
    for (const cMeta of this.staticData.castlesMeta || []) {
      const p = this.hexToWorld(cMeta.col, cMeta.row);
      const intel = explored[cMeta.hexKey];

      if (!intel) {
        // 미탐색 주요 전략 요충지만 희미한 고지도 지명으로 방향감 제공 (소유/병력 완전 비공개)
        if (cMeta.weight >= 90 || cMeta.id === "xiabian" || cMeta.id === "shangyong" || cMeta.id === "bazhong") {
          ctx.font = `600 ${Math.round(11 * invScale)}px 'Noto Serif KR', serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(210, 198, 174, 0.36)";
          ctx.fillText(cMeta.name, p.x, p.y);
        }
        continue;
      }

      const color =
        intel.owner === "SHU"
          ? "#49c085"
          : intel.owner === "WEI"
          ? "#5d9ce6"
          : "#c4cad4";

      const box = (cMeta.isHQ ? 10 : 7.5) * invScale;
      ctx.fillStyle = "rgba(14, 18, 24, 0.9)";
      ctx.strokeStyle = color;
      ctx.lineWidth = (cMeta.isHQ ? 2.6 : 1.8) * invScale;
      ctx.beginPath();
      ctx.rect(p.x - box, p.y - box, box * 2, box * 2);
      ctx.fill();
      ctx.stroke();

      // 성벽 수비도 바
      if (intel.maxDefense > 0) {
        const bw = 28 * invScale;
        const bh = 3.5 * invScale;
        const pct = Math.max(0, Math.min(1, intel.defense / intel.maxDefense));
        ctx.fillStyle = "rgba(10, 12, 16, 0.85)";
        ctx.fillRect(p.x - bw / 2, p.y + box + 3 * invScale, bw, bh);
        ctx.fillStyle = color;
        ctx.fillRect(p.x - bw / 2, p.y + box + 3 * invScale, bw * pct, bh);
      }

      // 성채 이름표
      const fontSize = Math.round((cMeta.isHQ ? 12.5 : 10.5) * invScale);
      ctx.font = `700 ${fontSize}px 'Noto Serif KR', serif`;
      ctx.textAlign = "center";
      ctx.lineWidth = 3 * invScale;
      ctx.strokeStyle = "rgba(8, 10, 14, 0.88)";
      ctx.strokeText(cMeta.name, p.x, p.y - box - 5 * invScale);
      ctx.fillStyle = cMeta.isHQ ? "#f4cc82" : "#f0ece2";
      ctx.fillText(cMeta.name, p.x, p.y - box - 5 * invScale);
    }

    // 7. 전령 보고로 목격된 적군 정찰 핀 (실시간 이동 X, 마지막 목격 위치만 표시)
    for (const en of Object.values(this.view.knownEnemyUnits || {})) {
      if (!en.hexKey) continue;
      const p = this.hexKeyToWorld(en.hexKey);
      const staleAge = Math.max(0, (this.view.gameDay || 1) - (en.spottedAtDay || 1));
      const alpha = Math.max(0.28, 1 - staleAge * 0.14);
      const r = 9 * invScale;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x + 12 * invScale, p.y - 6 * invScale);
      ctx.fillStyle = "#b83532";
      ctx.strokeStyle = "#ffd4d0";
      ctx.lineWidth = 1.6 * invScale;
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r, 0);
      ctx.lineTo(0, r);
      ctx.lineTo(-r, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.font = `700 ${Math.round(9 * invScale)}px 'Noto Sans KR', sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.fillText(`?${(en.commanderName || "적").slice(0, 2)}`, 0, 3 * invScale);
      ctx.restore();
    }

    // 8. 아군 유닛 부드러운 실시간 이동 렌더링 ("아군 유닛이 움직이는 거만 보이게")
    const liveUnits = Object.values(this.view.liveFriendlyUnits || {});
    for (const u of liveUnits) {
      const pos = this.getInterpolatedUnitPos(u);
      const isSelected = u.unitId === this.selectedUnitId;

      // 행군 예정 경로 (부드러운 곡선 점선)
      if (u.pathPreview && u.pathPreview.length > 0) {
        const pts = [pos, ...u.pathPreview.map((k) => this.hexKeyToWorld(k))];
        this.drawSmoothPolyline(ctx, pts);
        ctx.strokeStyle = isSelected ? "rgba(246, 202, 115, 0.85)" : "rgba(230, 224, 200, 0.35)";
        ctx.lineWidth = (isSelected ? 2.4 : 1.5) * invScale;
        ctx.setLineDash([6 * invScale, 5 * invScale]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 유닛 마커 (군기 방패 형태)
      const rad = (isSelected ? 12.5 : 10.5) * invScale;
      const fill = u.faction === "SHU" ? "#267d52" : "#285896";
      const border = isSelected ? "#f6ca73" : u.supplyConnected ? "#f1f6f3" : "#f0716c";

      // 이동 중 펄스 링
      if (u.isMoving) {
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, rad + (3 + pulse * 4) * invScale, 0, Math.PI * 2);
        ctx.strokeStyle = u.faction === "SHU" ? "rgba(73, 192, 133, 0.45)" : "rgba(93, 156, 230, 0.45)";
        ctx.lineWidth = 1.6 * invScale;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(pos.x, pos.y, rad, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = border;
      ctx.lineWidth = (isSelected ? 2.8 : 2.0) * invScale;
      ctx.stroke();

      // 장수 이름
      ctx.font = `700 ${Math.round(9.5 * invScale)}px 'Noto Sans KR', sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.fillText((u.commanderName || "").slice(0, 2), pos.x, pos.y + 3.5 * invScale);

      // 하단 병력 수 뱃지
      const kTroops = `${(u.totalTroops / 1000).toFixed(1)}k`;
      const pillW = 30 * invScale;
      const pillH = 11 * invScale;
      ctx.fillStyle = "rgba(10, 14, 18, 0.82)";
      ctx.fillRect(pos.x - pillW / 2, pos.y + rad + 2 * invScale, pillW, pillH);
      ctx.font = `600 ${Math.round(8.2 * invScale)}px 'Noto Sans KR', sans-serif`;
      ctx.fillStyle = u.supplyConnected ? "#e6eaf2" : "#ff8580";
      ctx.fillText(kTroops, pos.x, pos.y + rad + 10.5 * invScale);
    }

    // 9. 최근 전투/공성 펄스
    for (const ev of this.view.combatEvents || []) {
      const p = this.hexKeyToWorld(ev.hexKey);
      ctx.beginPath();
      ctx.arc(p.x, p.y, (16 + pulse * 8) * invScale, 0, Math.PI * 2);
      ctx.strokeStyle = ev.type === "FIRE" ? "rgba(255,140,66,0.9)" : "rgba(235,88,83,0.9)";
      ctx.lineWidth = 2.4 * invScale;
      ctx.stroke();
    }

    // 10. 이동 중인 파발 전령 (부드럽게 보간 이동)
    for (const m of this.view.messengers || []) {
      if (!m.currentHex) continue;
      const p1 = this.hexKeyToWorld(m.currentHex);
      const p2 = m.nextHex ? this.hexKeyToWorld(m.nextHex) : p1;
      const t = Math.min(1, Math.max(0, m.stepProgress || 0));
      const mx = p1.x + (p2.x - p1.x) * t;
      const my = p1.y + (p2.y - p1.y) * t;
      const isReport = m.kind === "REPORT";

      ctx.beginPath();
      ctx.arc(mx, my, (4.5 + pulse * 1.4) * invScale, 0, Math.PI * 2);
      ctx.fillStyle = isReport ? "#59d999" : "#f4c55c";
      ctx.fill();
      ctx.strokeStyle = "#0e1217";
      ctx.lineWidth = 1.4 * invScale;
      ctx.stroke();
    }

    // 11. 클릭한 작전 목표 지점 표적 링 (육각 테두리 대신 전술 십자 표적 링!)
    if (this.selectedHexKey) {
      const sp = this.hexKeyToWorld(this.selectedHexKey);
      const r = 17 * invScale;
      ctx.strokeStyle = "#f4c55c";
      ctx.lineWidth = 2.0 * invScale;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sp.x - r - 5 * invScale, sp.y);
      ctx.lineTo(sp.x - r + 4 * invScale, sp.y);
      ctx.moveTo(sp.x + r - 4 * invScale, sp.y);
      ctx.lineTo(sp.x + r + 5 * invScale, sp.y);
      ctx.moveTo(sp.x, sp.y - r - 5 * invScale);
      ctx.lineTo(sp.x, sp.y - r + 4 * invScale);
      ctx.moveTo(sp.x, sp.y + r - 4 * invScale);
      ctx.lineTo(sp.x, sp.y + r + 5 * invScale);
      ctx.stroke();
    }

    ctx.restore();
  }
}

window.HexMapRenderer = HexMapRenderer;
