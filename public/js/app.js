(function () {
  let staticData = null;
  let latestView = null;
  let currentMatchId = "";
  let selectedFaction = "SHU";
  let myFaction = "SHU";
  let selectedHexKey = null;
  let selectedUnitId = "";

  const mapRenderer = new window.HexMapRenderer("hex-map-canvas");

  function getOrCreatePlayerId() {
    let pid = localStorage.getItem("hanzhong_player_id");
    if (!pid) {
      pid = "cmd_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
      localStorage.setItem("hanzhong_player_id", pid);
    }
    return pid;
  }

  const myPlayerId = getOrCreatePlayerId();
  let myNickname = localStorage.getItem("hanzhong_nickname") || "";

  async function checkServerHealth() {
    try {
      const res = await fetch("/api/health");
      const info = await res.json();
      const statusEl = document.getElementById("lobby-status");
      if (info.ok) {
        statusEl.textContent = info.geminiConfigured
          ? `서버 정상 가동 중 · Gemini API(${info.model}) 서버 연동 완료 · 기본 1일=${info.defaultRealSecondsPerDay}초`
          : `서버 정상 가동 중 · 기본 1일=${info.defaultRealSecondsPerDay}초 (Gemini 키 미입력 시 내장 전술 AI로 즉시 플레이 가능)`;
      }
    } catch {
      document.getElementById("lobby-status").textContent = "서버 응답 대기 중...";
    }
  }

  function updateMessengerEtaPreview() {
    const etaEl = document.getElementById("messenger-eta-preview");
    const capEl = document.getElementById("supply-cap-preview");
    if (!latestView) return;

    const unit = latestView.knownFriendlyUnits?.[selectedUnitId];
    if (!unit) {
      etaEl.textContent = "전령 예상 도달: -";
      capEl.textContent = "0";
      return;
    }

    capEl.textContent =
      unit.stats.convoyCapacity > 0
        ? unit.stats.convoyCapacity.toLocaleString()
        : "불가(보급병 0)";

    const liveU = latestView.liveFriendlyUnits?.[selectedUnitId];
    const dist = window.calcHexDistance(latestView.hqHex, liveU?.hexKey || unit.hexKey);
    if (dist === 0) {
      etaEl.textContent = "전령 예상 도달: 즉시 (본영 직할)";
      return;
    }
    const estDays = Number((dist / 26.0).toFixed(2));
    const estSec = Math.max(1, Math.round(estDays * latestView.realSecondsPerGameDay));
    etaEl.textContent = `전령 예상 도달: 약 ${estDays}일 (현실 ${estSec}초)`;
  }

  function selectUnit(unitId) {
    selectedUnitId = unitId;
    document.getElementById("order-target-select").value = unitId;
    mapRenderer.selectedUnitId = unitId;
    const u = latestView?.liveFriendlyUnits?.[unitId] || latestView?.knownFriendlyUnits?.[unitId];
    if (u?.hexKey) {
      mapRenderer.centerOnHex(u.hexKey, Math.max(mapRenderer.scale, 0.58));
    }
    updateMessengerEtaPreview();
    syncUI();
  }

  function setTargetHex(hexKey) {
    selectedHexKey = hexKey;
    mapRenderer.selectedHexKey = hexKey;
    const labelEl = document.getElementById("order-target-hex-label");
    if (!hexKey) {
      labelEl.textContent = "미지정 (지도 클릭)";
    } else {
      const intel = latestView?.exploredHexes?.[hexKey];
      labelEl.textContent = intel?.castleName ? `${intel.castleName} (${hexKey})` : `(${hexKey})`;
    }
    if (hexKey && latestView) {
      window.updateSelectedHexCard(hexKey, latestView);
    }
    mapRenderer.render();
  }

  mapRenderer.onHexClick = (hexKey) => {
    setTargetHex(hexKey);
    // 해당 헥스에 아군 부대가 있고 아직 선택된 부대가 없으면 자동 선택
    if (latestView && !selectedUnitId) {
      const friendly = Object.values(latestView.knownFriendlyUnits || {}).find((u) => u.hexKey === hexKey);
      if (friendly) selectUnit(friendly.unitId);
    }
  };

  function syncUI() {
    if (!latestView) return;
    window.updateWorldUI(latestView, {
      myFaction,
      myNickname,
      selectedUnitId,
      selectedHexKey,
      onSelectUnit: selectUnit
    });
    mapRenderer.setData(staticData, latestView);
    updateMessengerEtaPreview();
  }

  // === 로비 이벤트 ===
  window.addEventListener("DOMContentLoaded", () => {
    const nickInput = document.getElementById("nickname-input");
    if (nickInput && myNickname) nickInput.value = myNickname;

    try {
      const saved = JSON.parse(sessionStorage.getItem("hanzhong_active_session") || "null");
      if (saved && saved.matchId) {
        document.getElementById("match-id-input").value = saved.matchId;
        if (saved.mode) document.getElementById("mode-select").value = saved.mode;
        if (saved.faction) {
          selectedFaction = saved.faction;
          document.querySelectorAll(".faction-btn").forEach((b) => {
            b.classList.toggle("active", b.dataset.faction === saved.faction);
          });
        }
      }
    } catch {}

    checkServerHealth();
    updateFormUnitPreview();
  });

  document.querySelectorAll(".faction-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".faction-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedFaction = btn.dataset.faction;
    });
  });

  document.getElementById("join-match-btn").addEventListener("click", () => {
    const matchId = document.getElementById("match-id-input").value.trim() || "hanzhong-01";
    const nickname = document.getElementById("nickname-input").value.trim() || "무명 지휘관";
    const mode = document.getElementById("mode-select").value;
    const realSecondsPerGameDay = Number(document.getElementById("timescale-select").value || 60);
    const geminiApiKey = document.getElementById("gemini-key-input").value.trim();

    currentMatchId = matchId;
    currentMode = mode;
    myFaction = selectedFaction;
    myNickname = nickname;
    localStorage.setItem("hanzhong_nickname", myNickname);

    document.getElementById("lobby-status").textContent = "사령부 서버 접속 중...";

    window.rtsWS.connect(() => {
      const conn = document.getElementById("hud-connection-status");
      if (conn) {
        conn.textContent = "● 실시간 연결됨";
        conn.style.color = "#49c085";
      }
      window.rtsWS.send({
        action: "JOIN_MATCH",
        matchId,
        faction: myFaction,
        playerId: myPlayerId,
        nickname: myNickname,
        mode,
        realSecondsPerGameDay,
        geminiApiKey
      });
    });
  });

  // === WebSocket 핸들러 ===
  window.rtsWS.on("WAITING_OPPONENT", (msg) => {
    document.getElementById("lobby-status").textContent =
      `[${msg.matchId}] 방 개설 완료 (1일=${msg.realSecondsPerGameDay}초). 상대 ${
        msg.faction === "SHU" ? "조위(조조)" : "촉한(유비)"
      } 지휘관 접속 대기 중...`;
  });

  window.rtsWS.on("JOIN_REJECTED", (msg) => {
    document.getElementById("lobby-status").textContent = `입장 불가: ${msg.reason}`;
    alert(`[입장 거부]\n${msg.reason}`);
  });

  let inActiveMatch = false;
  let currentMode = "PVP";
  let reconnectTimer = null;

  function saveActiveSession() {
    if (!currentMatchId) return;
    sessionStorage.setItem(
      "hanzhong_active_session",
      JSON.stringify({
        matchId: currentMatchId,
        faction: myFaction,
        nickname: myNickname,
        mode: currentMode
      })
    );
  }

  function clearActiveSession() {
    inActiveMatch = false;
    sessionStorage.removeItem("hanzhong_active_session");
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  // 브라우저/모바일 뒤로가기(popstate) 시 튕김 방지: 모달이 열려 있으면 모달만 닫고, 대전 중이면 페이지 이탈 차단
  window.addEventListener("popstate", () => {
    const tModal = document.getElementById("solo-tutorial-modal");
    const fModal = document.getElementById("form-unit-modal");
    const aModal = document.getElementById("api-modal");
    if (tModal && !tModal.classList.contains("hidden")) {
      closeTutorialModal();
      return;
    }
    if (fModal && !fModal.classList.contains("hidden")) {
      fModal.classList.add("hidden");
      return;
    }
    if (aModal && !aModal.classList.contains("hidden")) {
      aModal.classList.add("hidden");
      return;
    }
    if (inActiveMatch) {
      history.pushState({ hanzhongUi: "in_game" }, "", window.location.href);
      window.appendReportLog({
        day: latestView?.gameDay || 1,
        origin: "사령부 안내",
        text: "대전 중 뒤로가기가 방지되었습니다. 부대 창을 닫으려면 [닫기/✕], 대전을 끝내려면 상단 [대전 종료]를 눌러주세요.",
        urgent: false
      });
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const tModal = document.getElementById("solo-tutorial-modal");
      if (tModal && !tModal.classList.contains("hidden")) closeTutorialModal();
      document.getElementById("form-unit-modal")?.classList.add("hidden");
      document.getElementById("api-modal")?.classList.add("hidden");
      return;
    }
    // 1인 대전(SOLO_AI) 전용 스페이스바 일시정지/재개 (입력창 포커스 중엔 제외)
    if (
      e.code === "Space" &&
      inActiveMatch &&
      latestView?.mode === "SOLO_AI" &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault();
      toggleSoloPause();
    }
  });

  let tutorialShownThisMatch = false;

  function enterBattlefield(msg) {
    staticData = msg.staticData;
    latestView = msg.view;
    myFaction = msg.faction;
    currentMode = msg.view?.mode || currentMode;
    inActiveMatch = true;
    saveActiveSession();

    try {
      history.pushState({ hanzhongUi: "in_game" }, "", window.location.href);
    } catch {}

    document.getElementById("lobby-overlay").classList.add("hidden");
    document.getElementById("game-container").classList.remove("hidden");

    const feed = document.getElementById("report-log-list");
    feed.innerHTML = "";
    const hist = [...(msg.reportHistory || [])].reverse();
    hist.forEach((rep) => window.appendReportLog(rep));

    const firstUnit = Object.values(latestView.knownFriendlyUnits || {})[0];
    if (firstUnit && !selectedUnitId) selectedUnitId = firstUnit.unitId;
    mapRenderer.selectedUnitId = selectedUnitId;

    syncUI();
    setTimeout(() => {
      mapRenderer.resize();
      mapRenderer.centerOnHex(latestView.hqHex, 0.56);
    }, 60);

    // 1인 대전 첫 진입 시 자동 튜토리얼 브리핑 (자동 일시정지 포함)
    if (
      latestView.mode === "SOLO_AI" &&
      !tutorialShownThisMatch &&
      localStorage.getItem("hanzhong_hide_tutorial") !== "1"
    ) {
      tutorialShownThisMatch = true;
      openTutorialModal(true);
    }
  }

  window.rtsWS.on("MATCH_STARTED", enterBattlefield);
  window.rtsWS.on("REJOIN_SUCCESS", enterBattlefield);

  window.rtsWS.on("STATE_UPDATE", (msg) => {
    latestView = msg.view;
    if (latestView.newReports && latestView.newReports.length > 0) {
      latestView.newReports.forEach((rep) => window.appendReportLog(rep));
    }
    syncUI();
  });

  window.rtsWS.on("ACTION_ERROR", (msg) => {
    alert(`[군령 반려]\n${msg.reason}`);
  });

  window.rtsWS.on("SYSTEM_NOTICE", (msg) => {
    window.appendReportLog({
      day: latestView?.gameDay || 1,
      origin: "사령부 시스템",
      text: msg.text,
      urgent: false
    });
  });

  window.rtsWS.on("MATCH_ENDED", (msg) => {
    clearActiveSession();
    const title =
      msg.winner === "NONE"
        ? "대전 종료"
        : `전쟁 종료 — 승리: ${msg.winner === "SHU" ? "촉한 (유비)" : "조위 (조조)"}`;
    alert(`[${title}]\n${msg.reason}`);
    document.getElementById("game-container").classList.add("hidden");
    document.getElementById("lobby-overlay").classList.remove("hidden");
    document.getElementById("lobby-status").textContent = "대전이 종료되었습니다. 새 방을 개설해 다시 플레이하세요.";
  });

  window.rtsWS.on("DISCONNECTED", () => {
    const conn = document.getElementById("hud-connection-status");
    if (conn) {
      conn.textContent = "● 재연결 시도 중...";
      conn.style.color = "#e09f3e";
    }
    // 대전 중 일시적 연결 끊김 시 자동 재접속 및 방 자동 복귀
    if (inActiveMatch && currentMatchId && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!inActiveMatch) return;
        window.rtsWS.connect(() => {
          const c = document.getElementById("hud-connection-status");
          if (c) {
            c.textContent = "● 실시간 연결됨";
            c.style.color = "#49c085";
          }
          window.rtsWS.send({
            action: "JOIN_MATCH",
            matchId: currentMatchId,
            faction: myFaction,
            playerId: myPlayerId,
            nickname: myNickname,
            mode: currentMode
          });
        });
      }, 2000);
    }
  });

  // === 맵 도구 버튼 ===
  document.getElementById("map-zoom-in-btn").addEventListener("click", () => mapRenderer.zoomBy(1.22));
  document.getElementById("map-zoom-out-btn").addEventListener("click", () => mapRenderer.zoomBy(0.82));
  document.getElementById("map-center-hq-btn").addEventListener("click", () => {
    if (latestView?.hqHex) mapRenderer.centerOnHex(latestView.hqHex, 0.56);
  });
  document.getElementById("map-center-hanzhong-btn").addEventListener("click", () => {
    mapRenderer.centerOnHex("36,29", 0.56);
  });
  document.getElementById("map-fit-btn").addEventListener("click", () => mapRenderer.fitAll());

  // === 대전략 & 명령 하달 ===
  document.getElementById("set-gs-btn").addEventListener("click", () => {
    const input = document.getElementById("gs-input");
    const directive = input.value.trim();
    if (!directive) return alert("전군에 포고할 대전략을 입력하세요.");
    window.rtsWS.send({
      action: "SET_GRAND_STRATEGY",
      matchId: currentMatchId,
      directive
    });
    input.value = "";
  });

  document.getElementById("gs-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("set-gs-btn").click();
  });

  document.getElementById("order-target-select").addEventListener("change", (e) => {
    selectedUnitId = e.target.value;
    mapRenderer.selectedUnitId = selectedUnitId;
    updateMessengerEtaPreview();
    syncUI();
  });

  document.getElementById("clear-target-hex-btn").addEventListener("click", () => setTargetHex(null));

  document.querySelectorAll(".tactic-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const input = document.getElementById("order-text-input");
      input.value = chip.dataset.tactic;
      input.focus();
    });
  });

  function sendOrder() {
    const unitId = document.getElementById("order-target-select").value;
    const commandMode = document.querySelector('input[name="commandMode"]:checked').value;
    const input = document.getElementById("order-text-input");
    const orderText = input.value.trim();

    if (!unitId) return alert("명령을 하달할 아군 부대를 선택하세요.");
    if (!orderText) return alert("현지 지휘관에게 전달할 작전 지침을 입력하세요.");

    window.rtsWS.send({
      action: "DISPATCH_ORDER",
      matchId: currentMatchId,
      unitId,
      targetHex: selectedHexKey || null,
      commandMode,
      orderText
    });
    input.value = "";
  }

  document.getElementById("send-order-btn").addEventListener("click", sendOrder);
  document.getElementById("order-text-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendOrder();
  });

  // === 보급 수송 ===
  document.getElementById("dispatch-supply-btn").addEventListener("click", () => {
    if (!latestView) return;
    const unitId = document.getElementById("order-target-select").value;
    if (!unitId) return alert("보급 수송을 수행할 부대를 선택하세요.");
    if (!selectedHexKey) return alert("군량을 보급할 목표 육각 헥스를 지도에서 클릭하세요.");

    const unit = latestView.knownFriendlyUnits?.[unitId];
    const maxCap = unit?.stats?.convoyCapacity || 0;
    if (maxCap <= 0) {
      return alert("[수송 불가]\n보급병이 편성된 부대만 군량 수송을 수행할 수 있습니다.");
    }

    const ans = prompt(
      `[${unit.unitName}] 보급병 ${unit.composition.supplyTroops.toLocaleString()}명\n1회 최대 수송량: ${maxCap.toLocaleString()} 군량\n목표 좌표 (${selectedHexKey})로 수송할 군량을 입력하세요:`,
      String(maxCap)
    );
    if (ans === null) return;
    const amount = Math.floor(Number(ans));
    if (isNaN(amount) || amount <= 0 || amount > maxCap) {
      return alert(`1 ~ ${maxCap.toLocaleString()} 사이의 군량 수치를 입력하세요.`);
    }

    window.rtsWS.send({
      action: "DISPATCH_SUPPLY_CONVOY",
      matchId: currentMatchId,
      unitId,
      targetHex: selectedHexKey,
      requestedAmount: amount
    });
  });

  document.getElementById("clear-reports-btn").addEventListener("click", () => {
    document.getElementById("report-log-list").innerHTML = '<div class="empty-msg">보고록을 비웠습니다.</div>';
  });

  document.getElementById("force-end-btn").addEventListener("click", () => {
    if (!confirm("현재 대전을 종료하시겠습니까?")) return;
    window.rtsWS.send({ action: "FORCE_END_MATCH", matchId: currentMatchId });
  });

  // === 신규 부대 편성 모달 ===
  const formModal = document.getElementById("form-unit-modal");
  const TROOP_IDS = [
    "cavalry",
    "eliteCavalry",
    "infantry",
    "eliteInfantry",
    "archers",
    "eliteArchers",
    "supplyTroops"
  ];

  function populateFormModal() {
    if (!latestView) return;
    const originSel = document.getElementById("form-origin-castle");
    originSel.innerHTML = "";
    (latestView.knownFriendlyCastles || []).forEach((c) => {
      originSel.add(new Option(`${c.name} (비축 군량 ${c.supplies.toLocaleString()})`, c.id));
    });

    const cmdSel = document.getElementById("form-commander-select");
    const depSel = document.getElementById("form-deputy-select");
    cmdSel.innerHTML = "";
    depSel.innerHTML = '<option value="">없음</option>';

    const avail = latestView.availableGenerals || [];
    if (avail.length === 0) {
      cmdSel.add(new Option("가용 대기 장수 없음 (전원 야전 지휘 중)", ""));
    } else {
      avail.forEach((g) => {
        cmdSel.add(new Option(`${g.name} (통솔:${g.stats.leadership} 무력:${g.stats.might} 지력:${g.stats.intelligence})`, g.id));
        depSel.add(new Option(`${g.name} (지력:${g.stats.intelligence})`, g.id));
      });
    }

    const pool = latestView.hqReserves || {};
    TROOP_IDS.forEach((k) => {
      const availCnt = pool[k] || 0;
      const poolEl = document.getElementById(`pool-${k}`);
      const slider = document.getElementById(`input-${k}`);
      if (poolEl) poolEl.textContent = availCnt.toLocaleString();
      if (slider) {
        slider.max = availCnt;
        if (Number(slider.value) > availCnt) slider.value = availCnt;
      }
    });

    document.getElementById("form-target-hex").value = selectedHexKey || "";
    updateFormUnitPreview();
  }

  function updateFormUnitPreview() {
    const comp = {};
    TROOP_IDS.forEach((k) => {
      const el = document.getElementById(`input-${k}`);
      const v = el ? Number(el.value) : 0;
      comp[k] = v;
      const valEl = document.getElementById(`val-${k}`);
      if (valEl) valEl.textContent = v.toLocaleString();
    });
    const daysEl = document.getElementById("input-supplyDays");
    const days = daysEl ? Number(daysEl.value) : 15;
    document.getElementById("val-supplyDays").textContent = days;

    const st = window.calcUnitCombatStats(comp);
    const reqSupply = st.dailySupplyUse * days;
    const prevEl = document.getElementById("unit-stats-preview");
    if (prevEl) {
      prevEl.innerHTML = `
        <span>총원: <strong>${st.totalTroops.toLocaleString()}명</strong> (정예 ${st.eliteRatio}%)</span>
        <span>이속: ${st.speedFactor}x · 공 ${st.attackPower.toLocaleString()} · 방 ${st.defensePower.toLocaleString()}</span>
        <span>필요 군량: ${reqSupply.toLocaleString()} · 수송 한도: ${st.convoyCapacity.toLocaleString()}</span>
      `;
    }
  }

  function openModalSafely(modalEl) {
    modalEl.classList.remove("hidden");
    try {
      history.pushState({ hanzhongUi: "modal" }, "", window.location.href);
    } catch {}
  }

  function closeModalSafely(modalEl) {
    modalEl.classList.add("hidden");
  }

  document.getElementById("open-form-unit-btn").addEventListener("click", () => {
    populateFormModal();
    openModalSafely(formModal);
  });
  document.getElementById("close-modal-btn").addEventListener("click", () => closeModalSafely(formModal));
  document.getElementById("cancel-form-unit-btn")?.addEventListener("click", () => closeModalSafely(formModal));
  formModal.addEventListener("click", (e) => {
    if (e.target === formModal) closeModalSafely(formModal);
  });

  TROOP_IDS.forEach((k) => {
    const el = document.getElementById(`input-${k}`);
    if (el) el.addEventListener("input", updateFormUnitPreview);
  });
  document.getElementById("input-supplyDays").addEventListener("input", updateFormUnitPreview);

  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = window.UNIT_PRESETS[btn.dataset.preset];
      if (!p) return;
      const pool = latestView?.hqReserves || {};
      TROOP_IDS.forEach((k) => {
        const el = document.getElementById(`input-${k}`);
        if (el) el.value = Math.min(pool[k] ?? 99999, p[k] || 0);
      });
      document.getElementById("input-supplyDays").value = p.days || 15;
      updateFormUnitPreview();
    });
  });

  document.getElementById("submit-form-unit-btn").addEventListener("click", () => {
    const commanderId = document.getElementById("form-commander-select").value;
    if (!commanderId) return alert("가용 대기 장수가 없습니다.");
    const deputyId = document.getElementById("form-deputy-select").value || null;
    if (deputyId && deputyId === commanderId) return alert("주장과 부장은 서로 다른 장수여야 합니다.");

    const composition = {};
    TROOP_IDS.forEach((k) => {
      composition[k] = Number(document.getElementById(`input-${k}`).value || 0);
    });

    window.rtsWS.send({
      action: "FORM_AND_DISPATCH_UNIT",
      matchId: currentMatchId,
      originCastleId: document.getElementById("form-origin-castle").value,
      targetHex: document.getElementById("form-target-hex").value.trim() || null,
      commanderId,
      deputyId,
      composition,
      supplyDays: Number(document.getElementById("input-supplyDays").value || 15),
      commandMode: document.getElementById("form-command-mode").value,
      standingOrder: document.getElementById("form-standing-order").value.trim()
    });
    formModal.classList.add("hidden");
  });

  // === 1인 대전(SOLO_AI) 전용 일시정지 & 5단계 튜토리얼 ===
  const tutorialModal = document.getElementById("solo-tutorial-modal");
  let tutStep = 0;
  let autoPausedByTutorial = false;

  const TUTORIAL_STEPS = [
    {
      title: "1. 한중 공방전 구도와 120일 원정",
      html: `
        <ul>
          <li><strong>초반 비대칭 구도</strong>: 촉한(유비)은 <strong>총 8만 공세군</strong>으로 시작하고, 조위(조조)는 <strong>총 5만 한중 주둔군</strong>으로 양평관·정군산·남정을 방어합니다.</li>
          <li><strong>중후반 대반전</strong>: <strong>제 60일</strong>(또는 하후연 전사·남정 함락 시 조기 남하)에 <strong>조조 친정 본대 10만 명</strong>이 장안·동관에 추가 합류합니다!</li>
          <li><strong>일시정지 (1인 대전 전용)</strong>: 상단 <strong>[⏸ 일시정지]</strong> 버튼이나 <strong>스페이스바(Space)</strong>로 언제든 시간을 멈추고 작전을 구상할 수 있습니다. (2인 대전은 실시간 고정)</li>
        </ul>`
    },
    {
      title: "2. 전장의 안개 & 파발 전령 왕복 지연",
      html: `
        <ul>
          <li>플레이어는 후방 <strong>총지휘부 본영</strong>(가맹관 / 장안)에서 전쟁을 총괄합니다.</li>
          <li>지도 위에서 <strong>아군 부대가 움직이는 모습</strong>은 실시간으로 보이지만, <strong>적군 목격·성채 수비도·화재·미탐색 지형</strong>은 현지 지휘관이 보낸 <strong>보고 전령</strong>이 본영에 도착해야 작전도에 갱신됩니다.</li>
          <li>명령을 내리면 <strong>명령 전령</strong>이 거리에 따라 이동해 현지에 도착해야 비로소 지휘관이 명령을 실행합니다.</li>
        </ul>`
    },
    {
      title: "3. 길(보급로) vs 산악·숲·강 험지 자유 기동",
      html: `
        <ul>
          <li><strong>길(도로)은 보급로입니다</strong>: 본영에서 성채·전선으로 군량이 흐르는 최적 보급선이며, 가장 빠르게 이동하고 추가 소모가 없습니다.</li>
          <li><strong>산악·숲·강으로도 어디든 기동 가능합니다!</strong> 길이 없는 산맥이나 밀림을 클릭해 직접 우회 기동하거나 하단 <strong>[험지우회]</strong> 버튼을 누르세요.</li>
          <li><strong>험지 기동 디버프</strong>: 비도로 산악(이속↓↓ · 군량 소모 +60% · 피로↑ · 기병 약화), 숲(이속↓ · 군량 +25%), 무교량 강 도하(이속↓↓ · 공격 -28%) 페널티를 감수하는 대신 <strong>적 보급선 후방 기습·매복</strong>이 가능합니다!</li>
        </ul>`
    },
    {
      title: "4. 지형 전술 & 보급로 차단 / 치중 수송",
      html: `
        <ul>
          <li><strong>공성전</strong>: 적 성채·관문은 보병·궁병으로 성벽 수비도를 깎아 함락시킵니다.</li>
          <li><strong>화공</strong>: 숲이나 적 진지에 화공을 펼치면 병력·군량을 태우고 인접 숲으로 번지며, 불타는 도로 보급선을 끊습니다.</li>
          <li><strong>보급로 차단</strong>: 적 도로 간선 위를 아군 기병대가 점거하면 적 전선 부대의 보급선이 끊겨 사기와 전투력이 급락합니다.</li>
          <li><strong>보급병 & 치중 수송</strong>: 보급병은 일반 보병보다 전투력이 약하지만, 하단 <strong>[보급 수송]</strong>으로 거점 군량을 전선 부대에 직접 수송할 수 있습니다.</li>
        </ul>`
    },
    {
      title: "5. 명령 하달 & 현지 AI 지휘관 자율 판단",
      html: `
        <ul>
          <li><strong>1단계 (대전략)</strong>: 우측 상단에서 전군에 공유할 <strong>대전략</strong>을 간결하게 포고하세요. (지나치게 장황하면 복잡도 디버프 발생)</li>
          <li><strong>2단계 (개별 명령)</strong>: 좌측 부대 클릭 → 실사 지도에서 목표 클릭 → 하단 작전 입력(또는 빠른 칩 클릭) 후 <strong>[전령 급파]</strong>!</li>
          <li><strong>3단계 (AI 자율 판단)</strong>: 제때 명령이 안 닿거나 적을 조우하면, 현지 <strong>Gemini AI 지휘관</strong>이 자신의 보급·적정·거점 가중치·대전략을 보고 스스로 공격·화공·매복·보급로 차단을 결단합니다.</li>
        </ul>`
    }
  ];

  function toggleSoloPause(forceState) {
    if (!inActiveMatch || latestView?.mode !== "SOLO_AI") return;
    const nextPaused = typeof forceState === "boolean" ? forceState : !latestView.paused;
    window.rtsWS.send({
      action: "TOGGLE_PAUSE",
      matchId: currentMatchId,
      paused: nextPaused
    });
  }

  function renderTutorialStep() {
    const step = TUTORIAL_STEPS[tutStep];
    document.getElementById("tut-step-indicator").textContent = `${tutStep + 1} / ${TUTORIAL_STEPS.length}`;
    document.getElementById("tut-content-box").innerHTML = `<h3>${step.title}</h3>${step.html}`;

    const dotsEl = document.getElementById("tut-dots");
    dotsEl.innerHTML = TUTORIAL_STEPS.map(
      (_, i) => `<span class="tut-dot ${i === tutStep ? "active" : ""}" data-idx="${i}"></span>`
    ).join("");
    dotsEl.querySelectorAll(".tut-dot").forEach((d) => {
      d.addEventListener("click", () => {
        tutStep = Number(d.dataset.idx);
        renderTutorialStep();
      });
    });

    const prevBtn = document.getElementById("tut-prev-btn");
    const nextBtn = document.getElementById("tut-next-btn");
    prevBtn.style.visibility = tutStep === 0 ? "hidden" : "visible";
    nextBtn.textContent = tutStep === TUTORIAL_STEPS.length - 1 ? "전장 지휘 시작!" : "다음 단계 →";
  }

  function openTutorialModal(shouldAutoPause = false) {
    if (!tutorialModal) return;
    tutStep = 0;
    const chk = document.getElementById("tut-dont-show-again");
    if (chk) chk.checked = localStorage.getItem("hanzhong_hide_tutorial") === "1";
    renderTutorialStep();
    openModalSafely(tutorialModal);
    if (shouldAutoPause && latestView?.mode === "SOLO_AI" && !latestView.paused) {
      autoPausedByTutorial = true;
      toggleSoloPause(true);
    }
  }

  function closeTutorialModal() {
    if (!tutorialModal) return;
    const chk = document.getElementById("tut-dont-show-again");
    if (chk && chk.checked) localStorage.setItem("hanzhong_hide_tutorial", "1");
    else if (chk) localStorage.removeItem("hanzhong_hide_tutorial");
    closeModalSafely(tutorialModal);
    if (autoPausedByTutorial && latestView?.mode === "SOLO_AI" && latestView.paused) {
      autoPausedByTutorial = false;
      toggleSoloPause(false);
    }
  }

  document.getElementById("solo-pause-btn")?.addEventListener("click", () => {
    autoPausedByTutorial = false;
    toggleSoloPause();
  });
  document.getElementById("solo-tutorial-btn")?.addEventListener("click", () => openTutorialModal(true));
  document.getElementById("close-tutorial-btn")?.addEventListener("click", closeTutorialModal);
  tutorialModal?.addEventListener("click", (e) => {
    if (e.target === tutorialModal) closeTutorialModal();
  });
  document.getElementById("tut-prev-btn")?.addEventListener("click", () => {
    if (tutStep > 0) {
      tutStep -= 1;
      renderTutorialStep();
    }
  });
  document.getElementById("tut-next-btn")?.addEventListener("click", () => {
    if (tutStep < TUTORIAL_STEPS.length - 1) {
      tutStep += 1;
      renderTutorialStep();
    } else {
      closeTutorialModal();
    }
  });

  // === 런타임 Gemini API 키 설정 모달 ===
  const apiModal = document.getElementById("api-modal");
  document.getElementById("open-api-modal-btn").addEventListener("click", () => openModalSafely(apiModal));
  document.getElementById("close-api-modal-btn").addEventListener("click", () => closeModalSafely(apiModal));
  apiModal.addEventListener("click", (e) => {
    if (e.target === apiModal) closeModalSafely(apiModal);
  });
  document.getElementById("save-gemini-key-btn").addEventListener("click", () => {
    const key = document.getElementById("runtime-gemini-key").value.trim();
    if (!key) return alert("Gemini API 키를 입력하세요.");
    window.rtsWS.send({
      action: "UPDATE_GEMINI_KEY",
      matchId: currentMatchId,
      geminiApiKey: key
    });
    document.getElementById("runtime-gemini-key").value = "";
    closeModalSafely(apiModal);
  });
})();
