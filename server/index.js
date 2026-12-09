require("dotenv").config();
const http = require("http");
const path = require("path");
const express = require("express");
const { WebSocketServer } = require("ws");
const { MatchSimulation } = require("./engine/simulation");
const { getGeminiStats } = require("./engine/geminiAI");

const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin";

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "../public")));

app.get("/admin", (_req, res) => {
  res.sendFile(path.join(__dirname, "../public/admin.html"));
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: !!process.env.GEMINI_API_KEY,
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    defaultRealSecondsPerDay: Number(process.env.DEFAULT_REAL_SECONDS_PER_DAY || 60),
    activeMatches: matches.size,
    geminiStats: getGeminiStats()
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// matchId -> { sim: MatchSimulation, sockets: Map<ws, { faction, playerId }>, adminSockets: Set<ws> }
const matches = new Map();
// 인증된 관리자 소켓 Set
const adminClients = new Set();

function sendJSON(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function getMatchesSummary() {
  const list = [];
  for (const [matchId, room] of matches.entries()) {
    const sim = room.sim;
    list.push({
      matchId,
      status: sim.status,
      mode: sim.mode,
      gameDay: Number(sim.world.gameDay.toFixed(1)),
      durationDays: sim.world.durationDays,
      realSecondsPerGameDay: sim.realSecondsPerGameDay,
      players: sim.players,
      connectedClients: room.sockets.size,
      geminiEnabled: !!sim.geminiApiKey,
      caoCaoExpedition: sim.world.caoCaoExpedition,
      scoreEstimate: sim.computeCampaignScore()
    });
  }
  return list;
}

function broadcastMatchEvent(matchId, eventType, extraPayload = null) {
  const room = matches.get(matchId);
  if (!room) return;

  for (const [ws, meta] of room.sockets.entries()) {
    if (ws.readyState !== 1) continue;
    if (eventType === "STATE_UPDATE") {
      sendJSON(ws, {
        type: "STATE_UPDATE",
        view: room.sim.getFactionView(meta.faction)
      });
    } else if (eventType === "MATCH_ENDED") {
      sendJSON(ws, {
        type: "MATCH_ENDED",
        ...(extraPayload || {})
      });
    }
  }

  // 해당 방을 관전 중인 관리자 소켓에도 실시간 브로드캐스트
  if (room.adminSockets && room.adminSockets.size > 0) {
    const adminView = eventType === "STATE_UPDATE" ? room.sim.getAdminView() : null;
    const gStats = getGeminiStats();
    for (const aws of room.adminSockets) {
      if (aws.readyState !== 1) continue;
      if (eventType === "STATE_UPDATE") {
        sendJSON(aws, {
          type: "ADMIN_STATE_UPDATE",
          view: adminView,
          geminiStats: gStats,
          matches: getMatchesSummary()
        });
      } else if (eventType === "MATCH_ENDED") {
        sendJSON(aws, {
          type: "ADMIN_MATCH_ENDED",
          ...(extraPayload || {}),
          matches: getMatchesSummary()
        });
      }
    }
  }
}

wss.on("connection", (ws) => {
  let boundMatchId = null;
  let isAdminAuthed = false;
  let watchedMatchId = null;

  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    const action = msg.action;

    if (action === "PING") {
      sendJSON(ws, { type: "PONG", ts: Date.now() });
      return;
    }

    // === 관리자 관전(God View) 프로토콜 ===
    if (action === "ADMIN_AUTH") {
      const pw = String(msg.password || "").trim();
      if (pw !== ADMIN_PASSWORD) {
        sendJSON(ws, { type: "ADMIN_AUTH_FAILED", reason: "관리자 비밀번호가 일치하지 않습니다." });
        return;
      }
      isAdminAuthed = true;
      adminClients.add(ws);
      sendJSON(ws, {
        type: "ADMIN_AUTH_OK",
        matches: getMatchesSummary(),
        geminiStats: getGeminiStats(),
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"
      });
      return;
    }

    if (action === "ADMIN_LIST_MATCHES") {
      if (!isAdminAuthed) return;
      sendJSON(ws, {
        type: "ADMIN_MATCH_LIST",
        matches: getMatchesSummary(),
        geminiStats: getGeminiStats()
      });
      return;
    }

    if (action === "ADMIN_WATCH_MATCH") {
      if (!isAdminAuthed) return;
      const targetId = String(msg.matchId || "").trim();
      if (watchedMatchId && matches.has(watchedMatchId)) {
        matches.get(watchedMatchId).adminSockets.delete(ws);
      }
      const room = matches.get(targetId);
      if (!room) {
        sendJSON(ws, { type: "ACTION_ERROR", reason: "해당 대전 방을 찾을 수 없습니다." });
        return;
      }
      watchedMatchId = targetId;
      room.adminSockets.add(ws);
      sendJSON(ws, {
        type: "ADMIN_WATCH_STARTED",
        matchId: targetId,
        staticData: room.sim.getStaticPayload(),
        view: room.sim.getAdminView(),
        geminiStats: getGeminiStats(),
        matches: getMatchesSummary()
      });
      return;
    }

    if (action === "ADMIN_FORCE_END") {
      if (!isAdminAuthed) return;
      const targetId = String(msg.matchId || "").trim();
      const room = matches.get(targetId);
      if (room) {
        room.sim.stop("NONE", "관리자에 의해 대전 방이 종료되었습니다.");
        matches.delete(targetId);
      }
      sendJSON(ws, {
        type: "ADMIN_MATCH_LIST",
        matches: getMatchesSummary(),
        geminiStats: getGeminiStats()
      });
      return;
    }

    // === 일반 플레이어 프로토콜 ===
    if (action === "JOIN_MATCH") {
      const matchId = String(msg.matchId || "hanzhong-01").trim().slice(0, 40);
      const faction = msg.faction === "WEI" ? "WEI" : "SHU";
      const playerId = String(msg.playerId || `p_${Date.now()}`);
      const nickname = String(msg.nickname || "무명 지휘관").trim().slice(0, 24);
      const mode = msg.mode === "SOLO_AI" ? "SOLO_AI" : "PVP";
      const realSecondsPerGameDay = Math.max(
        5,
        Math.min(180, Number(msg.realSecondsPerGameDay || process.env.DEFAULT_REAL_SECONDS_PER_DAY || 60))
      );
      const geminiApiKey = String(msg.geminiApiKey || "").trim();

      let room = matches.get(matchId);
      if (!room || room.sim.status === "ENDED") {
        const sim = new MatchSimulation(matchId, {
          mode,
          realSecondsPerGameDay,
          geminiApiKey: geminiApiKey || process.env.GEMINI_API_KEY || "",
          onBroadcast: (evType, extra) => broadcastMatchEvent(matchId, evType, extra)
        });
        room = { sim, sockets: new Map(), adminSockets: new Set() };
        matches.set(matchId, room);
      } else if (geminiApiKey && !room.sim.geminiApiKey) {
        room.sim.geminiApiKey = geminiApiKey;
      }

      const res = room.sim.joinPlayer(faction, playerId, nickname);
      if (!res.ok) {
        sendJSON(ws, { type: "JOIN_REJECTED", reason: res.reason });
        return;
      }

      boundMatchId = matchId;
      room.sockets.set(ws, { faction, playerId });

      // 인증된 관리자들에게 방 목록 즉시 알림
      const summary = getMatchesSummary();
      const gStats = getGeminiStats();
      for (const aws of adminClients) {
        sendJSON(aws, { type: "ADMIN_MATCH_LIST", matches: summary, geminiStats: gStats });
      }

      if (res.waiting) {
        sendJSON(ws, {
          type: "WAITING_OPPONENT",
          matchId,
          faction,
          realSecondsPerGameDay: room.sim.realSecondsPerGameDay
        });
        return;
      }

      const staticData = room.sim.getStaticPayload();

      if (res.started) {
        for (const [clientWs, meta] of room.sockets.entries()) {
          sendJSON(clientWs, {
            type: "MATCH_STARTED",
            matchId,
            faction: meta.faction,
            staticData,
            view: room.sim.getFactionView(meta.faction),
            reportHistory: room.sim.reportLogs[meta.faction]
          });
        }
      } else if (res.rejoin) {
        sendJSON(ws, {
          type: "REJOIN_SUCCESS",
          matchId,
          faction,
          staticData,
          view: room.sim.getFactionView(faction),
          reportHistory: room.sim.reportLogs[faction]
        });
      }
      return;
    }

    const room = matches.get(msg.matchId || boundMatchId);
    if (!room) return;
    const meta = room.sockets.get(ws);
    if (!meta) return;
    const { faction } = meta;

    if (action === "SET_GRAND_STRATEGY") {
      await room.sim.setGrandStrategy(faction, msg.directive);
      sendJSON(ws, { type: "STATE_UPDATE", view: room.sim.getFactionView(faction) });
      return;
    }

    if (action === "DISPATCH_ORDER") {
      const r = room.sim.dispatchPlayerOrder(faction, {
        unitId: msg.unitId,
        targetHex: msg.targetHex,
        commandMode: msg.commandMode,
        orderText: msg.orderText
      });
      if (!r.ok) {
        sendJSON(ws, { type: "ACTION_ERROR", reason: r.reason });
      } else {
        sendJSON(ws, { type: "STATE_UPDATE", view: room.sim.getFactionView(faction) });
      }
      return;
    }

    if (action === "DISPATCH_SUPPLY_CONVOY") {
      const r = room.sim.dispatchSupplyConvoyOrder(faction, {
        unitId: msg.unitId,
        targetHex: msg.targetHex,
        requestedAmount: msg.requestedAmount
      });
      if (!r.ok) {
        sendJSON(ws, { type: "ACTION_ERROR", reason: r.reason });
      } else {
        sendJSON(ws, { type: "STATE_UPDATE", view: room.sim.getFactionView(faction) });
      }
      return;
    }

    if (action === "FORM_AND_DISPATCH_UNIT") {
      const r = room.sim.formAndDispatchUnit(faction, msg);
      if (!r.ok) {
        sendJSON(ws, { type: "ACTION_ERROR", reason: r.reason });
      } else {
        sendJSON(ws, { type: "STATE_UPDATE", view: room.sim.getFactionView(faction) });
      }
      return;
    }

    if (action === "UPDATE_GEMINI_KEY") {
      const key = String(msg.geminiApiKey || "").trim();
      if (key) {
        room.sim.geminiApiKey = key;
        sendJSON(ws, {
          type: "SYSTEM_NOTICE",
          text: "Google Gemini API 키가 이번 대전에 적용되었습니다. 이후 현지 AI 지휘관과 참모 평가가 Gemini 모델로 구동됩니다."
        });
        sendJSON(ws, { type: "STATE_UPDATE", view: room.sim.getFactionView(faction) });
      }
      return;
    }

    if (action === "TOGGLE_PAUSE") {
      const nextPaused = typeof msg.paused === "boolean" ? msg.paused : !room.sim.paused;
      const r = room.sim.setPaused(nextPaused);
      if (!r.ok) {
        sendJSON(ws, { type: "ACTION_ERROR", reason: r.reason });
      } else {
        broadcastMatchEvent(room.sim.matchId, "STATE_UPDATE");
      }
      return;
    }

    if (action === "FORCE_END_MATCH") {
      room.sim.stop("NONE", `${faction === "SHU" ? "촉한" : "조위"} 사령관의 요청으로 대전이 종료되었습니다.`);
      matches.delete(room.sim.matchId);
      return;
    }
  });

  ws.on("close", () => {
    if (boundMatchId && matches.has(boundMatchId)) {
      matches.get(boundMatchId).sockets.delete(ws);
    }
    if (watchedMatchId && matches.has(watchedMatchId)) {
      matches.get(watchedMatchId).adminSockets.delete(ws);
    }
    adminClients.delete(ws);
  });
});

server.listen(PORT, () => {
  console.log(`[한중 공방전 RTS] 서버 실행 중: http://localhost:${PORT}`);
  console.log(
    `[설정] 기본 시간 비율: 1일 = ${process.env.DEFAULT_REAL_SECONDS_PER_DAY || 60}초 | Gemini 모델: ${
      process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"
    } | 관리자 관전: /admin`
  );
});
