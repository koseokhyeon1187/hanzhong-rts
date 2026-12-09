class RTSWebSocketClient {
  constructor() {
    this.socket = null;
    this.isConnected = false;
    this.handlers = {};
    this.pingTimer = null;
  }

  on(eventType, callback) {
    this.handlers[eventType] = callback;
  }

  getWsUrl() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}`;
  }

  startPing() {
    this.stopPing();
    // Render 무료 플랜 절전 방지용 25초 간격 WebSocket PING
    this.pingTimer = setInterval(() => {
      if (this.isConnected && this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ action: "PING", ts: Date.now() }));
      }
    }, 25000);
  }

  stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  connect(onOpenCallback) {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      if (onOpenCallback) onOpenCallback();
      return;
    }

    this.socket = new WebSocket(this.getWsUrl());

    this.socket.onopen = () => {
      this.isConnected = true;
      this.startPing();
      if (onOpenCallback) onOpenCallback();
    };

    this.socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "PONG") return;
        const handler = this.handlers[data.type];
        if (handler) handler(data);
      } catch (err) {
        console.error("[WS] Parse error:", err);
      }
    };

    this.socket.onclose = () => {
      this.isConnected = false;
      this.stopPing();
      if (this.handlers.DISCONNECTED) this.handlers.DISCONNECTED();
    };

    this.socket.onerror = (err) => {
      console.error("[WS] Connection error:", err);
    };
  }

  send(payload) {
    if (!this.isConnected || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      alert("서버와 실시간 연결이 끊어졌습니다. 페이지를 새로고침하여 복귀하세요.");
      return;
    }
    this.socket.send(JSON.stringify(payload));
  }
}

window.rtsWS = new RTSWebSocketClient();
