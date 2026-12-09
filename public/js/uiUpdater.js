const ACTION_LABELS = {
  MARCH: "행군",
  ATTACK: "교전/공격",
  SIEGE: "공성전",
  FIRE_ATTACK: "화공 전개",
  AMBUSH: "매복 잠복",
  DEFEND: "방어/수성",
  RAID_SUPPLY: "보급로 차단",
  RESUPPLY: "보급 수송/보충",
  RETREAT: "회군/후퇴"
};

const TERRAIN_KR = {
  ROAD: "길(보급로 · 최고 이속 · 보급선 연결 · 소모 정상)",
  PLAIN: "평지(비도로 야지 기동 가능 · 보급로 이탈 · 군량+10%)",
  FOREST: "숲(비도로 기동 가능 · 이속↓ · 군량+25% · 매복/화공↑)",
  MOUNTAIN: "산악(비도로 험지 기동 가능 · 이속↓↓ · 군량+60% · 피로↑ / 방어·궁병↑)",
  RIVER: "강(무교량 도하 가능 · 이속↓↓ · 공격-28% · 군량+45% · 화공 차단)",
  CASTLE: "성(관문 · 보급 거점 · 공성전 필요)"
};

window.appendReportLog = function (rep) {
  const feed = document.getElementById("report-log-list");
  if (!feed) return;
  const empty = feed.querySelector(".empty-msg");
  if (empty) empty.remove();

  const div = document.createElement("div");
  div.className = `report-item ${rep.urgent ? "urgent" : ""}`;
  div.innerHTML = `
    <div class="report-header">
      <span>[${rep.origin || "전선 급보"}]</span>
      <span>제 ${Number(rep.day || 1).toFixed(1)} 일</span>
    </div>
    <div>${rep.text}</div>
  `;
  feed.prepend(div);
};

window.updateSelectedHexCard = function (hexKey, view) {
  const titleEl = document.getElementById("hex-card-title");
  const ageEl = document.getElementById("hex-card-age");
  const bodyEl = document.getElementById("hex-card-body");
  if (!titleEl || !view || !hexKey) return;

  const intel = view.exploredHexes?.[hexKey];
  if (!intel) {
    titleEl.textContent = `좌표 (${hexKey}) · 미탐색 전장의 안개`;
    ageEl.textContent = "지형·적정 미확인";
    bodyEl.innerHTML = `아군 정찰이나 보고 전령이 도달하지 않은 구역입니다. 이 좌표를 지정해 진격·정찰 명령을 내릴 수 있습니다.`;
    return;
  }

  const age = Math.max(0, (view.gameDay || 1) - (intel.reportedAtDay || 1));
  const terrainText = TERRAIN_KR[intel.terrain] || intel.terrain;
  const ownerText =
    intel.owner === "SHU" ? "촉한 점령" : intel.owner === "WEI" ? "조위 점령" : intel.castleId ? "중립 거점" : "";

  titleEl.textContent = intel.castleName
    ? `${intel.castleName} (${hexKey}) · ${ownerText} · 가중치 ${intel.weight}`
    : `좌표 (${hexKey}) · ${terrainText}${intel.hasBridge ? " [교량]" : ""}`;

  ageEl.textContent =
    age < 0.25 ? "실시간 보고" : `제 ${intel.reportedAtDay.toFixed(1)}일 기준 (${age.toFixed(1)}일 전 보고)`;

  const lines = [];
  if (intel.castleId) {
    lines.push(
      `성벽 수비도: <strong>${intel.defense}/${intel.maxDefense}</strong> · 비축 군량: <strong>${(
        intel.supplies || 0
      ).toLocaleString()}</strong>`
    );
  }
  if (intel.fireIntensity > 0) {
    lines.push(`<strong style="color:#f06529;">화공 불길 진행 중 (강도 ${intel.fireIntensity}) — 보급선 통행 차단</strong>`);
  }

  const friendlyHere = Object.values(view.knownFriendlyUnits || {}).filter((u) => u.hexKey === hexKey);
  if (friendlyHere.length > 0) {
    const str = friendlyHere
      .map((u) => `${u.unitName}(${u.stats.totalTroops.toLocaleString()}명, ${ACTION_LABELS[u.action] || u.action})`)
      .join(", ");
    lines.push(`아군 주둔: <strong style="color:#49c085;">${str}</strong>`);
  }

  const enemyHere = Object.values(view.knownEnemyUnits || {}).filter((e) => e.hexKey === hexKey);
  if (enemyHere.length > 0) {
    const str = enemyHere
      .map(
        (e) =>
          `${e.unitName} [지휘:${e.commanderName}, 추정 ${e.estimatedTroops.toLocaleString()}명, 제 ${e.spottedAtDay}일 관측]`
      )
      .join(", ");
    lines.push(`적군 목격: <strong style="color:#eb7a77;">${str}</strong>`);
  }

  if (lines.length === 0) {
    lines.push(`전략 가중치: ${intel.weight} · 보고된 주둔 부대 없음.`);
  }

  bodyEl.innerHTML = lines.join("<br/>");
};

window.updateWorldUI = function (view, ctx) {
  if (!view) return;
  const { myFaction, myNickname, selectedUnitId, selectedHexKey, onSelectUnit } = ctx;

  // 1. 상단 HUD
  const badge = document.getElementById("hud-faction-badge");
  badge.textContent =
    myFaction === "SHU" ? `촉한 · 유비 (${myNickname})` : `조위 · 조조 (${myNickname})`;
  badge.className = `badge ${myFaction === "SHU" ? "shu" : "wei"}`;

  document.getElementById("hud-hq-location").innerHTML =
    `본영: <strong>${myFaction === "SHU" ? "가맹관" : "장안"}</strong>`;

  const aiBadge = document.getElementById("hud-ai-badge");
  if (view.geminiEnabled) {
    aiBadge.textContent = "AI: Gemini API 연동";
    aiBadge.classList.add("gemini-on");
  } else {
    aiBadge.textContent = "AI: 내장 전술엔진";
    aiBadge.classList.remove("gemini-on");
  }

  document.getElementById("hud-game-day").textContent =
    `제 ${Number(view.gameDay || 1).toFixed(1)} 일 / ${view.durationDays}일`;
  document.getElementById("hud-timescale-note").textContent = view.paused
    ? "일시정지"
    : `1일=${view.realSecondsPerGameDay}초`;
  const pct = Math.min(100, ((view.gameDay || 1) / (view.durationDays || 120)) * 100);
  document.getElementById("hud-day-progress").style.width = `${pct}%`;

  // 1-2. 1인 대전(SOLO_AI) 전용 일시정지·튜토리얼 UI (2인 PvP에서는 완전히 숨김)
  const isSolo = view.mode === "SOLO_AI";
  const pauseBtn = document.getElementById("solo-pause-btn");
  const tutBtn = document.getElementById("solo-tutorial-btn");
  const pauseRibbon = document.getElementById("map-paused-ribbon");
  if (pauseBtn) {
    pauseBtn.classList.toggle("hidden", !isSolo);
    pauseBtn.textContent = view.paused ? "▶ 재개" : "⏸ 일시정지";
    pauseBtn.style.borderColor = view.paused ? "#d6a456" : "";
    pauseBtn.style.color = view.paused ? "#d6a456" : "";
  }
  if (tutBtn) tutBtn.classList.toggle("hidden", !isSolo);
  if (pauseRibbon) pauseRibbon.classList.toggle("hidden", !(isSolo && view.paused));

  // 2. 대전략 패널
  if (view.grandStrategy) {
    const gs = view.grandStrategy;
    document.getElementById("gs-current-text").textContent = gs.directive;
    document.getElementById("gs-advisor-note").textContent =
      `참모 평가${gs.usedGemini ? " (Gemini)" : ""}: ${gs.advisorNote}`;
    const debuffEl = document.getElementById("gs-debuff-badge");
    debuffEl.textContent = `복잡도 디버프: -${gs.complexityDebuff}%`;
    debuffEl.style.color = gs.complexityDebuff >= 18 ? "#eb7a77" : "#d6a456";
  }

  // 3. 보급망 배너
  const banner = document.getElementById("supply-network-banner");
  const blockedCount = (view.knownBlockedEdges || []).length;
  const unitsArr = Object.values(view.knownFriendlyUnits || {});
  const cutUnits = unitsArr.filter((u) => !u.supplyConnected).length;
  if (cutUnits > 0 || blockedCount > 0) {
    banner.className = "sub-banner warn";
    banner.textContent = `경고: 보급 단절 부대 ${cutUnits}개 · 인지된 차단 도로 ${blockedCount}곳`;
  } else {
    const totalZones = view.totalHexCount || 5016;
    const expCnt = Object.keys(view.exploredHexes || {}).length;
    const expPct = Math.min(100, Math.round((expCnt / totalZones) * 100));
    banner.className = "sub-banner";
    banner.textContent = `도로 보급선 정상 · 전장 탐색률 ${expPct}%`;
  }

  // 3-2. 조조 친정 본대 10만 증원 상태 배너
  const expEl = document.getElementById("expedition-status-banner");
  if (expEl && view.caoCaoExpedition) {
    const exp = view.caoCaoExpedition;
    if (exp.arrived) {
      expEl.className = "sub-banner warn";
      expEl.textContent = `조조 친정 10만 대군 합류 완료 (제 ${exp.arrivedDay}일 관중 집결)`;
    } else {
      const remain = Math.max(0, exp.scheduledDay - (view.gameDay || 1)).toFixed(1);
      expEl.className = exp.accelerated ? "sub-banner warn" : "sub-banner";
      expEl.textContent = exp.accelerated
        ? `긴급! 조조 친정 10만 조기 남하: 제 ${exp.scheduledDay}일 (D-${remain}일)`
        : `조조 친정 10만 본대: 제 ${exp.scheduledDay}일 예정 (D-${remain}일)`;
    }
  }
  const unitsList = document.getElementById("units-list");
  const targetSelect = document.getElementById("order-target-select");
  const prevVal = selectedUnitId || targetSelect.value;

  unitsList.innerHTML = "";
  targetSelect.innerHTML = '<option value="">-- 대상 지휘관/부대 선택 --</option>';

  let totalTroops = 0;
  document.getElementById("units-count-badge").textContent = `${unitsArr.length}부대`;

  unitsArr.forEach((u) => {
    const comp = u.composition;
    const st = u.stats;
    totalTroops += st.totalTroops;

    const hexIntel = view.exploredHexes?.[u.hexKey];
    const locLabel = hexIntel?.castleName ? `${hexIntel.castleName}(${u.hexKey})` : `(${u.hexKey})`;
    const age = Math.max(0, (view.gameDay || 1) - (u.reportedAtDay || 1));

    targetSelect.add(new Option(`[${locLabel}] ${u.unitName} · ${u.commanderName}`, u.unitId));

    const liveU = view.liveFriendlyUnits?.[u.unitId];
    const tDebuff = liveU?.terrainDebuff || null;
    const debuffHtml = tDebuff ? `<div class="unit-debuff-pill">⚠ ${tDebuff}</div>` : "";

    const card = document.createElement("div");
    card.className = `unit-card ${u.unitId === prevVal ? "selected" : ""}`;
    card.innerHTML = `
      <div class="unit-card-top">
        <span class="unit-title">${u.unitName} (${u.commanderName}${u.deputyName ? "·" + u.deputyName : ""})</span>
        <span class="unit-action-badge">${ACTION_LABELS[u.action] || u.action}</span>
      </div>
      <div class="unit-meta">
        위치: <strong>${locLabel}</strong> | 병력: <strong>${st.totalTroops.toLocaleString()}명</strong> (정예 ${st.eliteRatio}%)<br/>
        <div class="unit-comp-line">
          기병 ${comp.cavalry + comp.eliteCavalry}(정예 ${comp.eliteCavalry}) ·
          보병 ${comp.infantry + comp.eliteInfantry}(정예 ${comp.eliteInfantry}) ·
          궁병 ${comp.archers + comp.eliteArchers}(정예 ${comp.eliteArchers}) ·
          보급병 ${comp.supplyTroops}
        </div>
        사기: <strong>${u.morale}</strong> | 군량: <strong>${u.supplies.toLocaleString()}</strong> |
        <span class="${u.supplyConnected ? "supply-ok" : "supply-cut"}">${
          u.supplyConnected ? "보급선 연결" : "보급선 단절!"
        }</span>
        ${debuffHtml}
      </div>
      <div class="unit-footer">
        <span>모드: ${u.commandMode} · 충성 ${u.loyalty}</span>
        <span>${age < 0.25 ? "실시간" : `${age.toFixed(1)}일 전 보고`}</span>
      </div>
    `;
    card.addEventListener("click", () => {
      if (typeof onSelectUnit === "function") onSelectUnit(u.unitId);
    });
    unitsList.appendChild(card);
  });

  if (prevVal && view.knownFriendlyUnits?.[prevVal]) {
    targetSelect.value = prevVal;
  }

  const reserveTroops = Number(view.reserveTroopsTotal || 0);
  const grandTotal = totalTroops + reserveTroops;
  document.getElementById("hud-total-troops").innerHTML =
    `총 병력: <strong>${grandTotal.toLocaleString()}</strong> <span style="font-size:0.72rem;color:#8c96a6;">(예비 ${(
      reserveTroops / 1000
    ).toFixed(1)}k)</span>`;
  document.getElementById("hud-hq-supplies").innerHTML =
    `본영 군량: <strong>${(view.hqSupplies || 0).toLocaleString()}</strong>`;

  // 5. 실시간 파발 전령 큐
  const queueList = document.getElementById("active-queue-list");
  const messengers = view.messengers || [];
  document.getElementById("messenger-count-badge").textContent = `${messengers.length}명 이동 중`;
  if (messengers.length === 0) {
    queueList.innerHTML = '<div class="empty-msg">현재 이동 중인 파발 전령이 없습니다.</div>';
  } else {
    queueList.innerHTML = messengers
      .map(
        (m) => `
        <div class="queue-item ${m.kind === "REPORT" ? "report" : ""}">
          <span>${m.label}</span>
          <strong>약 ${m.etaDays}일 (${m.etaRealSec}초)</strong>
        </div>
      `
      )
      .join("");
  }

  if (selectedHexKey) {
    window.updateSelectedHexCard(selectedHexKey, view);
  }
};
