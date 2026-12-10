(function () {
  const ACTION_KR = {
    MARCH: "행군",
    ATTACK: "공격",
    SIEGE: "공성",
    FIRE_ATTACK: "화공",
    AMBUSH: "매복",
    DEFEND: "방어",
    RAID_SUPPLY: "보급차단",
    RESUPPLY: "보급",
    RETREAT: "후퇴"
  };

  let staticData = null;
  let adminView = null;
  let watchedMatchId = null;

  // === 전지적 실사 지도 렌더러 (전장의 안개 없음, 양 진영 전부 실시간 표시) ===
  class AdminMapRenderer {
    constructor(canvasId) {
      this.canvas = document.getElementById(canvasId);
      this.ctx = this.canvas.getContext("2d");
      this.widthCols = 76;
      this.heightRows = 66;
      this.worldWidth = 3456;
      this.worldHeight = 2592;
      this.offsetX = 0;
      this.offsetY = 0;
      this.scale = 0.32;
      this.isDragging = false;
      this.lastMouse = { x: 0, y: 0 };

      this.bgImage = new Image();
      this.bgLoaded = false;
      this.bgImage.onload = () => {
        this.bgLoaded = true;
        this.render();
      };
      this.bgImage.src = "./assets/hanzhong_satellite.jpg";

      this.bindEvents();
      this.resize();
      window.addEventListener("resize", () => this.resize());
      const loop = () => {
        if (adminView && this.bgLoaded) this.render();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = parent.getBoundingClientRect();
      this.canvas.width = Math.max(300, Math.floor(rect.width * dpr));
      this.canvas.height = Math.max(240, Math.floor(rect.height * dpr));
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.cssWidth = rect.width;
      this.cssHeight = rect.height;
      this.render();
    }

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

    bindEvents() {
      this.canvas.addEventListener("mousedown", (e) => {
        this.isDragging = true;
        this.lastMouse = { x: e.clientX, y: e.clientY };
      });
      window.addEventListener("mousemove", (e) => {
        if (!this.isDragging) return;
        this.offsetX += e.clientX - this.lastMouse.x;
        this.offsetY += e.clientY - this.lastMouse.y;
        this.lastMouse = { x: e.clientX, y: e.clientY };
        this.render();
      });
      window.addEventListener("mouseup", () => {
        this.isDragging = false;
      });
      this.canvas.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const rect = this.canvas.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          const f = e.deltaY < 0 ? 1.15 : 0.87;
          this.zoomAt(mx, my, f);
        },
        { passive: false }
      );
    }

    zoomAt(cx, cy, f) {
      const ns = Math.max(0.2, Math.min(1.6, this.scale * f));
      const r = ns / this.scale;
      this.offsetX = cx - (cx - this.offsetX) * r;
      this.offsetY = cy - (cy - this.offsetY) * r;
      this.scale = ns;
      this.render();
    }

    centerOn(hexKey, desiredScale = 0.55) {
      const p = this.hexKeyToWorld(hexKey);
      this.scale = desiredScale;
      this.offsetX = (this.cssWidth || 640) / 2 - p.x * this.scale;
      this.offsetY = (this.cssHeight || 440) / 2 - p.y * this.scale;
      this.render();
    }

    fitAll() {
      const sw = (this.cssWidth || 640) - 12;
      const sh = (this.cssHeight || 440) - 12;
      this.scale = Math.max(0.2, Math.min(sw / this.worldWidth, sh / this.worldHeight));
      this.offsetX = ((this.cssWidth || 640) - this.worldWidth * this.scale) / 2;
      this.offsetY = ((this.cssHeight || 440) - this.worldHeight * this.scale) / 2;
      this.render();
    }

    drawPolyline(ctx, pts) {
      if (pts.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
    }

    render() {
      const ctx = this.ctx;
      if (!ctx || !this.cssWidth) return;
      ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
      ctx.fillStyle = "#080b0f";
      ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

      if (!adminView || !staticData) return;

      const inv = 1 / Math.max(0.3, this.scale);
      const nowMs = Date.now();
      const pulse = (Math.sin(nowMs / 280) + 1) * 0.5;
      const dashOffset = -(nowMs / 45) % 24;

      const shuSup = new Set(adminView.supplyNetworks?.SHU?.activeSupplyHexes || []);
      const weiSup = new Set(adminView.supplyNetworks?.WEI?.activeSupplyHexes || []);

      ctx.save();
      ctx.translate(this.offsetX, this.offsetY);
      ctx.scale(this.scale, this.scale);

      // 1. 실사 위성 지도 (안개 전혀 없음!)
      if (this.bgLoaded) {
        ctx.drawImage(this.bgImage, 0, 0, this.worldWidth, this.worldHeight);
        ctx.fillStyle = "rgba(8, 12, 16, 0.16)";
        ctx.fillRect(0, 0, this.worldWidth, this.worldHeight);
      }

      // 2. 전체 도로 간선망 + 촉한(초록)/조위(파랑) 보급선
      for (const edge of staticData.roadEdges || []) {
        const pts = edge.hexPath.map((k) => this.hexKeyToWorld(k));
        const allShu = edge.hexPath.every((k) => shuSup.has(k));
        const allWei = edge.hexPath.every((k) => weiSup.has(k));

        this.drawPolyline(ctx, pts);
        if (allShu || allWei) {
          ctx.strokeStyle = allShu ? "rgba(73, 192, 133, 0.85)" : "rgba(93, 156, 230, 0.85)";
          ctx.lineWidth = Math.max(2.5, 2.2 * inv);
          ctx.setLineDash([12, 7]);
          ctx.lineDashOffset = dashOffset;
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.strokeStyle = "rgba(218, 192, 144, 0.32)";
          ctx.lineWidth = Math.max(1.5, 1.4 * inv);
          ctx.stroke();
        }
      }

      // 3. 화공 불길
      for (const [hk, inten] of Object.entries(adminView.fires || {})) {
        const p = this.hexKeyToWorld(hk);
        const r = (28 + pulse * 10) * Math.min(1.4, inv);
        const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r);
        grad.addColorStop(0, "rgba(255, 200, 90, 0.9)");
        grad.addColorStop(0.55, "rgba(240, 92, 34, 0.55)");
        grad.addColorStop(1, "rgba(240, 92, 34, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4. 25개 전체 성채
      for (const c of Object.values(adminView.castles || {})) {
        const p = this.hexToWorld(c.col, c.row);
        const color = c.faction === "SHU" ? "#49c085" : c.faction === "WEI" ? "#5d9ce6" : "#b8c0cc";
        const box = (c.isHQ ? 10 : 7) * inv;

        ctx.fillStyle = "rgba(12, 16, 22, 0.9)";
        ctx.strokeStyle = color;
        ctx.lineWidth = (c.isHQ ? 2.5 : 1.7) * inv;
        ctx.beginPath();
        ctx.rect(p.x - box, p.y - box, box * 2, box * 2);
        ctx.fill();
        ctx.stroke();

        const pct = c.maxDefense > 0 ? Math.max(0, Math.min(1, c.defense / c.maxDefense)) : 1;
        const bw = 26 * inv;
        ctx.fillStyle = "#0a0d12";
        ctx.fillRect(p.x - bw / 2, p.y + box + 2.5 * inv, bw, 3 * inv);
        ctx.fillStyle = color;
        ctx.fillRect(p.x - bw / 2, p.y + box + 2.5 * inv, bw * pct, 3 * inv);

        ctx.font = `700 ${Math.round((c.isHQ ? 12 : 10) * inv)}px 'Noto Serif KR', serif`;
        ctx.textAlign = "center";
        ctx.lineWidth = 3 * inv;
        ctx.strokeStyle = "rgba(8,10,14,0.88)";
        ctx.strokeText(c.name, p.x, p.y - box - 4 * inv);
        ctx.fillStyle = c.isHQ ? "#f4cc82" : "#f0ece2";
        ctx.fillText(c.name, p.x, p.y - box - 4 * inv);
      }

      // 5. 양 진영 모든 부대 실시간 이동
      for (const u of Object.values(adminView.units || {})) {
        const cur = this.hexKeyToWorld(u.hexKey);
        const nxt = u.nextHex ? this.hexKeyToWorld(u.nextHex) : cur;
        const t = u.isMoving ? Math.min(1, Math.max(0, u.moveProgress || 0)) : 0;
        const pos = { x: cur.x + (nxt.x - cur.x) * t, y: cur.y + (nxt.y - cur.y) * t };

        if (u.pathPreview && u.pathPreview.length > 0) {
          const pts = [pos, ...u.pathPreview.map((k) => this.hexKeyToWorld(k))];
          this.drawPolyline(ctx, pts);
          ctx.strokeStyle = u.faction === "SHU" ? "rgba(73,192,133,0.45)" : "rgba(93,156,230,0.45)";
          ctx.lineWidth = 1.6 * inv;
          ctx.setLineDash([5 * inv, 4 * inv]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        const rad = 11 * inv;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, rad, 0, Math.PI * 2);
        ctx.fillStyle = u.faction === "SHU" ? "#267d52" : "#285896";
        ctx.fill();
        ctx.strokeStyle = u.supplyConnected ? "#f1f6f3" : "#ff706b";
        ctx.lineWidth = 2.0 * inv;
        ctx.stroke();

        ctx.font = `700 ${Math.round(9.5 * inv)}px 'Noto Sans KR', sans-serif`;
        ctx.fillStyle = "#fff";
        ctx.textAlign = "center";
        ctx.fillText((u.commanderName || "").slice(0, 2), pos.x, pos.y + 3.5 * inv);

        const kStr = `${(u.totalTroops / 1000).toFixed(1)}k`;
        const pw = 30 * inv;
        ctx.fillStyle = "rgba(10,14,18,0.85)";
        ctx.fillRect(pos.x - pw / 2, pos.y + rad + 2 * inv, pw, 11 * inv);
        ctx.font = `600 ${Math.round(8.2 * inv)}px 'Noto Sans KR', sans-serif`;
        ctx.fillStyle = u.supplyConnected ? "#e6eaf2" : "#ff8580";
        ctx.fillText(kStr, pos.x, pos.y + rad + 10 * inv);
      }

      // 6. 양 진영 전령
      for (const m of adminView.messengers || []) {
        const p1 = this.hexKeyToWorld(m.currentHex);
        const p2 = m.nextHex ? this.hexKeyToWorld(m.nextHex) : p1;
        const t = Math.min(1, Math.max(0, m.stepProgress || 0));
        ctx.beginPath();
        ctx.arc(p1.x + (p2.x - p1.x) * t, p1.y + (p2.y - p1.y) * t, 4.2 * inv, 0, Math.PI * 2);
        ctx.fillStyle = m.kind === "REPORT" ? "#59d999" : "#f4c55c";
        ctx.fill();
        ctx.strokeStyle = "#0e1217";
        ctx.lineWidth = 1.2 * inv;
        ctx.stroke();
      }

      // 7. 교전/공성 펄스
      for (const ev of adminView.combatEvents || []) {
        const p = this.hexKeyToWorld(ev.hexKey);
        ctx.beginPath();
        ctx.arc(p.x, p.y, (16 + pulse * 8) * inv, 0, Math.PI * 2);
        ctx.strokeStyle = ev.type === "FIRE" ? "rgba(255,140,66,0.9)" : "rgba(235,88,83,0.9)";
        ctx.lineWidth = 2.4 * inv;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  const renderer = new AdminMapRenderer("admin-map-canvas");

  function renderGeminiStats(st) {
    const box = document.getElementById("admin-gemini-box");
    if (!box || !st) return;
    const rate = st.totalCalls > 0 ? Math.round((st.successCalls / st.totalCalls) * 100) : 100;
    box.innerHTML = `
      <strong style="color:#d6a456;">Gemini API 실시간 통계 (${st.lastModel || "-"})</strong><br/>
      총 호출: <strong>${st.totalCalls}</strong>회 · 성공 <strong>${st.successCalls}</strong> (${rate}%) · 폴백 <strong style="color:${
        st.fallbackCalls > 0 ? "#f07b77" : "#49c085"
      };">${st.fallbackCalls}</strong><br/>
      ${st.lastError ? `<span style="color:#f07b77;">최근 오류: ${st.lastError.slice(0, 75)}</span>` : "최근 오류: 없음"}
    `;
  }

  function renderRoomList(list) {
    const el = document.getElementById("admin-rooms-list");
    document.getElementById("admin-room-count").textContent = `${(list || []).length}개`;
    if (!list || list.length === 0) {
      el.innerHTML = '<div class="empty-msg">현재 진행 중인 대전 방이 없습니다.<br/>플레이어가 방을 개설하면 자동으로 표시됩니다.</div>';
      return;
    }
    el.innerHTML = "";
    list.forEach((r) => {
      const card = document.createElement("div");
      card.className = `room-card ${r.matchId === watchedMatchId ? "active" : ""}`;
      const shuName = r.players?.SHU?.nickname || "대기 중";
      const weiName = r.players?.WEI?.nickname || "대기 중";
      const cleanupNote =
        r.connectedClients === 0 && typeof r.emptyCleanupInSec === "number"
          ? `<br/><span style="color:#e09f3e;">빈 방 감지 · ${r.emptyCleanupInSec}초 후 자동 정리</span>`
          : "";
      card.innerHTML = `
        <div class="room-top">
          <span style="color:#d6a456;">${r.matchId}</span>
          <span class="hint-text">${r.status} · 제 ${r.gameDay}일</span>
        </div>
        <div class="room-meta">
          모드: ${r.mode === "SOLO_AI" ? "1인 AI전" : "2인 PvP"} (접속 ${r.connectedClients}명)<br/>
          촉한: ${shuName} | 조위: ${weiName}<br/>
          승점: 촉 ${r.scoreEstimate?.SHU || 0} vs 위 ${r.scoreEstimate?.WEI || 0}${cleanupNote}
        </div>
      `;
      card.addEventListener("click", () => {
        window.rtsWS.send({ action: "ADMIN_WATCH_MATCH", matchId: r.matchId });
      });
      el.appendChild(card);
    });
  }

  function renderAdminView() {
    if (!adminView) return;
    document.getElementById("admin-room-badge").innerHTML = `관전 방: <strong>${adminView.matchId}</strong>`;
    document.getElementById("admin-game-day").textContent = `제 ${adminView.gameDay.toFixed(1)} 일 / ${adminView.durationDays}일`;

    const exp = adminView.caoCaoExpedition;
    document.getElementById("admin-expedition-badge").textContent = exp.arrived
      ? `조조 친정 10만 합류 완료(제 ${exp.arrivedDay}일)`
      : `조조 친정 10만: 제 ${exp.scheduledDay}일 예정`;

    document.getElementById("admin-score-badge").innerHTML =
      `승점: <strong style="color:#49c085;">촉 ${adminView.scoreEstimate.SHU}</strong> vs <strong style="color:#5d9ce6;">위 ${adminView.scoreEstimate.WEI}</strong>`;

    const units = Object.values(adminView.units || {});
    const shuUnits = units.filter((u) => u.faction === "SHU");
    const weiUnits = units.filter((u) => u.faction === "WEI");
    const shuField = shuUnits.reduce((s, u) => s + u.totalTroops, 0);
    const weiField = weiUnits.reduce((s, u) => s + u.totalTroops, 0);
    const shuTotal = shuField + (adminView.reserveTotals?.SHU || 0);
    const weiTotal = weiField + (adminView.reserveTotals?.WEI || 0);

    document.getElementById("admin-shu-summary").innerHTML = `
      <strong style="color:#49c085;">촉한 · ${adminView.players?.SHU?.nickname || "유비"}</strong><br/>
      총 병력: <strong>${shuTotal.toLocaleString()}</strong> (야전 ${(shuField / 1000).toFixed(1)}k)<br/>
      가맹관 군량: ${(adminView.hqSupplies?.SHU || 0).toLocaleString()}
    `;
    document.getElementById("admin-wei-summary").innerHTML = `
      <strong style="color:#5d9ce6;">조위 · ${adminView.players?.WEI?.nickname || "조조"}</strong><br/>
      총 병력: <strong>${weiTotal.toLocaleString()}</strong> (야전 ${(weiField / 1000).toFixed(1)}k)<br/>
      장안 군량: ${(adminView.hqSupplies?.WEI || 0).toLocaleString()}
    `;

    const logsPane = document.getElementById("admin-logs-pane");
    logsPane.innerHTML = (adminView.combinedLogs || [])
      .map(
        (rep) => `
      <div class="report-item ${rep.urgent ? "urgent" : ""}" style="border-left-color:${
          rep.faction === "SHU" ? "#49c085" : "#5d9ce6"
        };">
        <div class="report-header">
          <span>[${rep.faction === "SHU" ? "촉" : "위"} · ${rep.origin}]</span>
          <span>제 ${Number(rep.day || 1).toFixed(1)}일</span>
        </div>
        <div>${rep.text}</div>
      </div>`
      )
      .join("");

    const unitsPane = document.getElementById("admin-units-pane");
    unitsPane.innerHTML = units
      .sort((a, b) => (a.faction === b.faction ? b.totalTroops - a.totalTroops : a.faction === "SHU" ? -1 : 1))
      .map(
        (u) => `
      <div class="unit-mini ${u.faction.toLowerCase()}">
        <div style="display:flex;justify-content:space-between;">
          <strong>${u.unitName} (${u.commanderName})</strong>
          <span style="color:#d6a456;">${ACTION_KR[u.action] || u.action}</span>
        </div>
        병력 ${u.totalTroops.toLocaleString()}명(정예 ${u.eliteRatio}%) · 사기 ${u.morale} · 군량 ${u.supplies.toLocaleString()}<br/>
        좌표 (${u.hexKey}) · <span class="${u.supplyConnected ? "supply-ok" : "supply-cut"}">${
          u.supplyConnected ? "보급 연결" : "보급 단절"
        }</span>
      </div>`
      )
      .join("");

    renderer.render();
  }

  // === 로그인 & WS 바인딩 ===
  document.getElementById("admin-login-btn").addEventListener("click", () => {
    const password = document.getElementById("admin-pw-input").value;
    document.getElementById("admin-auth-status").textContent = "인증 중...";
    window.rtsWS.connect(() => {
      window.rtsWS.send({ action: "ADMIN_AUTH", password });
    });
  });

  document.getElementById("admin-pw-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("admin-login-btn").click();
  });

  window.rtsWS.on("ADMIN_AUTH_FAILED", (msg) => {
    document.getElementById("admin-auth-status").textContent = msg.reason;
  });

  window.rtsWS.on("ADMIN_AUTH_OK", (msg) => {
    document.getElementById("admin-auth-overlay").classList.add("hidden");
    document.getElementById("admin-container").classList.remove("hidden");
    renderRoomList(msg.matches);
    renderGeminiStats(msg.geminiStats);
    // 진행 중인 방이 있으면 첫 번째 방 자동 관전!
    if (msg.matches && msg.matches.length > 0) {
      window.rtsWS.send({ action: "ADMIN_WATCH_MATCH", matchId: msg.matches[0].matchId });
    }
  });

  window.rtsWS.on("ADMIN_MATCH_LIST", (msg) => {
    renderRoomList(msg.matches);
    renderGeminiStats(msg.geminiStats);
  });

  window.rtsWS.on("ADMIN_WATCH_STARTED", (msg) => {
    watchedMatchId = msg.matchId;
    staticData = msg.staticData;
    adminView = msg.view;
    renderer.widthCols = staticData.width;
    renderer.heightRows = staticData.height;
    renderRoomList(msg.matches);
    renderGeminiStats(msg.geminiStats);
    renderAdminView();
    setTimeout(() => {
      renderer.resize();
      renderer.fitAll();
    }, 60);
  });

  window.rtsWS.on("ADMIN_STATE_UPDATE", (msg) => {
    adminView = msg.view;
    renderGeminiStats(msg.geminiStats);
    renderRoomList(msg.matches);
    renderAdminView();
  });

  window.rtsWS.on("ADMIN_MATCH_ENDED", (msg) => {
    renderRoomList(msg.matches);
    alert(`[관전 방 종료] ${msg.reason || ""}`);
  });

  document.getElementById("admin-refresh-btn").addEventListener("click", () => {
    window.rtsWS.send({ action: "ADMIN_LIST_MATCHES" });
  });

  document.getElementById("admin-end-room-btn").addEventListener("click", () => {
    if (!watchedMatchId) return alert("종료할 방을 먼저 선택하세요.");
    if (!confirm(`[${watchedMatchId}] 방을 강제 종료하시겠습니까?`)) return;
    window.rtsWS.send({ action: "ADMIN_FORCE_END", matchId: watchedMatchId });
    watchedMatchId = null;
  });

  document.getElementById("adm-zoom-in").addEventListener("click", () => renderer.zoomAt(renderer.cssWidth / 2, renderer.cssHeight / 2, 1.22));
  document.getElementById("adm-zoom-out").addEventListener("click", () => renderer.zoomAt(renderer.cssWidth / 2, renderer.cssHeight / 2, 0.82));
  document.getElementById("adm-center-hz").addEventListener("click", () => renderer.centerOn("36,29", 0.52));
  document.getElementById("adm-fit-all").addEventListener("click", () => renderer.fitAll());

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.dataset.tab;
      document.getElementById("admin-logs-pane").classList.toggle("hidden", tab !== "logs");
      document.getElementById("admin-units-pane").classList.toggle("hidden", tab !== "units");
    });
  });
})();
