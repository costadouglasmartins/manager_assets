(() => {
  "use strict";

  const panel = document.getElementById("voiceCallPanel");
  if (!panel) return;

  const field = (name) => panel.querySelector(`[data-voice-call-${name}]`);
  const title = field("title");
  const status = field("status");
  const accept = field("accept");
  const decline = field("decline");
  const mute = field("mute");
  const play = field("play");
  const end = field("end");
  const dismiss = field("dismiss");
  const audio = field("audio");
  const supported = Boolean(window.isSecureContext && window.RTCPeerConnection && navigator.mediaDevices?.getUserMedia);

  let current = null;
  let targetButton = null;
  let pollTimer;
  let polling = false;
  let stopped = false;
  let audioContext;
  let ringTimer;

  function identifier() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  const client = supported ? identifier() : null;
  const tenantId = Number(panel.dataset.tenantId) || null;

  async function request(action, data = {}, keepalive = false) {
    const abort = new AbortController();
    const timeout = window.setTimeout(() => abort.abort(), 9000);
    try {
      const response = await fetch(panel.dataset.url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Voice-Call-Csrf": panel.dataset.csrf,
        },
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        keepalive,
        signal: abort.signal,
        body: JSON.stringify({ action, client, tenantId, ...data }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(payload.message || "Não foi possível comunicar com o serviço de ligações.");
        error.status = response.status;
        throw error;
      }
      return payload;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function render(session, message, phase) {
    const channel = session?.channel === "internal" ? "Chat interno" : "Suporte";
    panel.hidden = false;
    title.textContent = session?.peer ? `${channel} · ${session.peer}` : "Ligação de áudio";
    status.textContent = message;
    accept.hidden = phase !== "incoming";
    decline.hidden = phase !== "incoming";
    mute.hidden = phase !== "connected";
    end.hidden = !["preparing", "ringing", "connecting", "connected"].includes(phase);
    end.textContent = phase === "connected" || phase === "connecting" ? "Desligar" : "Cancelar";
    dismiss.hidden = phase !== "notice";
    if (phase === "notice" || phase === "incoming" || phase === "preparing" || phase === "ringing") {
      play.hidden = true;
    }
  }

  function startRing() {
    if (ringTimer || audioContext?.state !== "running") return;
    const beep = () => {
      const frequency = audioContext.createOscillator();
      const volume = audioContext.createGain();
      const now = audioContext.currentTime;
      frequency.frequency.value = 520;
      volume.gain.setValueAtTime(0.075, now);
      volume.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      frequency.connect(volume).connect(audioContext.destination);
      frequency.start(now);
      frequency.stop(now + 0.35);
    };
    beep();
    ringTimer = window.setInterval(beep, 2000);
  }

  function stopRing() {
    window.clearInterval(ringTimer);
    ringTimer = null;
  }

  function unlockRing() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    audioContext ??= new AudioContext();
    audioContext.resume().then(() => {
      if (current?.phase === "incoming") startRing();
    }).catch(() => {});
  }

  function stopMedia(session) {
    stopRing();
    window.clearTimeout(session.connectionTimer);
    session.pc?.close();
    session.stream?.getTracks().forEach((track) => track.stop());
    audio.srcObject = null;
    mute.setAttribute("aria-pressed", "false");
    mute.textContent = "Silenciar";
    play.hidden = true;
  }

  function finish(session, message, notify = false) {
    if (current !== session) return;
    current = null;
    stopMedia(session);
    if (notify && session.started) request("end", { id: session.id }, true).catch(() => {});
    if (message) {
      const restoreFocus = panel.contains(document.activeElement);
      render(session, message, "notice");
      if (restoreFocus) dismiss.focus();
    } else {
      panel.hidden = true;
    }
    schedulePoll();
  }

  function state(session, phase, message) {
    session.phase = phase;
    if (phase !== "incoming") stopRing();
    render(session, message, phase);
  }

  function checkCurrent(session) {
    if (current !== session) throw new DOMException("Ligação cancelada", "AbortError");
  }

  async function connectMicrophone(session) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (current !== session) {
      stream.getTracks().forEach((track) => track.stop());
      checkCurrent(session);
    }
    session.stream = stream;
    const { iceServers } = await request("ice");
    checkCurrent(session);

    const pc = new RTCPeerConnection({ iceServers });
    session.pc = pc;
    stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

    pc.addEventListener("track", ({ track }) => {
      if (current !== session || track.kind !== "audio") return;
      audio.srcObject = new MediaStream([track]);
      audio.play().catch(() => {
        if (current === session) play.hidden = false;
      });
    });
    pc.addEventListener("connectionstatechange", () => {
      if (current !== session) return;
      if (pc.connectionState === "connected") {
        window.clearTimeout(session.connectionTimer);
        state(session, "connected", "Ligação em andamento.");
      } else if (pc.connectionState === "failed") {
        finish(session, "A rede impediu a conexão de áudio.", true);
      } else if (pc.connectionState === "disconnected" && session.phase === "connected") {
        window.clearTimeout(session.connectionTimer);
        state(session, "connecting", "Reconectando o áudio…");
        session.connectionTimer = window.setTimeout(() => finish(session, "A conexão de áudio foi perdida.", true), 15000);
      }
    });
    return pc;
  }

  async function localDescription(pc, description) {
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState !== "complete") {
      await new Promise((resolve) => {
        const done = () => {
          window.clearTimeout(timer);
          pc.removeEventListener("icegatheringstatechange", onChange);
          resolve();
        };
        const onChange = () => {
          if (pc.iceGatheringState === "complete") done();
        };
        const timer = window.setTimeout(done, 7500);
        pc.addEventListener("icegatheringstatechange", onChange);
      });
    }
    return pc.localDescription?.sdp;
  }

  function waitForConnection(session) {
    if (session.pc.connectionState === "connected") {
      state(session, "connected", "Ligação em andamento.");
      return;
    }
    state(session, "connecting", "Conectando o áudio…");
    session.connectionTimer = window.setTimeout(() => finish(session, "Não foi possível conectar o áudio nesta rede.", true), 23000);
  }

  function failure(session, error) {
    if (current !== session) return;
    const messages = {
      NotAllowedError: "Permita o acesso ao microfone no navegador para participar da ligação.",
      NotFoundError: "Nenhum microfone foi encontrado.",
      NotReadableError: "O navegador não conseguiu acessar o microfone.",
      AbortError: "O serviço de ligações demorou para responder.",
    };
    finish(session, messages[error.name] || error.message || "Não foi possível preparar a ligação.", true);
  }

  async function startCall(button) {
    if (current) return;
    targetButton = button;
    if (!supported) {
      render(null, "Abra o Manager em HTTPS em um navegador com suporte a ligações de áudio.", "notice");
      return;
    }
    const session = {
      id: identifier(),
      channel: button.dataset.voiceCallChannel,
      chatId: Number(button.dataset.voiceCallChatId),
      incoming: false,
      busy: true,
    };
    current = session;
    state(session, "preparing", "Preparando o microfone e a conexão…");
    end.focus();
    try {
      const pc = await connectMicrophone(session);
      const sdp = await localDescription(pc, await pc.createOffer());
      checkCurrent(session);
      session.started = true;
      const { call } = await request("invite", {
        id: session.id,
        channel: session.channel,
        chatId: session.chatId,
        sdp,
      });
      if (current !== session) {
        request("end", { id: session.id }, true).catch(() => {});
        return;
      }
      session.peer = call.peer;
      if (call.state === "ringing") {
        state(session, "ringing", "Aguardando atendimento…");
      } else {
        await applyUpdate(session, call);
      }
    } catch (error) {
      failure(session, error);
    } finally {
      session.busy = false;
      schedulePoll();
    }
  }

  async function acceptCall() {
    const session = current;
    if (session?.phase !== "incoming") return;
    session.busy = true;
    state(session, "preparing", "Preparando o microfone e a conexão…");
    end.focus();
    try {
      const pc = await connectMicrophone(session);
      await pc.setRemoteDescription({ type: "offer", sdp: session.sdp });
      delete session.sdp;
      const sdp = await localDescription(pc, await pc.createAnswer());
      checkCurrent(session);
      session.started = true;
      await request("accept", { id: session.id, sdp });
      if (current !== session) {
        request("end", { id: session.id }, true).catch(() => {});
        return;
      }
      waitForConnection(session);
    } catch (error) {
      failure(session, error);
    } finally {
      session.busy = false;
      schedulePoll();
    }
  }

  async function applyUpdate(session, call) {
    if (!call) {
      const message = session.phase === "ringing" ? "Ligação não atendida." : "Ligação encerrada.";
      finish(session, message);
    } else if (call.state === "declined" || call.state === "ended") {
      finish(session, call.state === "declined" ? "Ligação recusada." : "Ligação encerrada.");
    } else if (call.state === "active" && !session.incoming && session.phase === "ringing") {
      try {
        await session.pc.setRemoteDescription({ type: "answer", sdp: call.sdp });
        if (current === session) {
          session.answerReceived = true;
          waitForConnection(session);
        }
      } catch {
        finish(session, "Não foi possível negociar a conexão de áudio.", true);
      }
    }
  }

  async function poll() {
    if (polling || stopped || current?.busy) return;
    const session = current;
    polling = true;
    let retryDelay;
    try {
      const { call } = await request("poll", session ? { id: session.id, answerReceived: session.answerReceived } : {});
      if (session !== current || session?.busy) return;
      if (session) {
        session.lastPollFailure = null;
        await applyUpdate(session, call);
      } else if (call) {
        targetButton = null;
        current = call;
        state(call, "incoming", "Ligação de áudio recebida.");
        startRing();
      }
    } catch (error) {
      if (session === current && session) {
        session.lastPollFailure ??= Date.now();
        if ([401, 403, 409].includes(error.status) || Date.now() - session.lastPollFailure > 20000) {
          finish(session, "A conexão com o serviço de ligações foi perdida.", true);
        }
      }
      retryDelay = 6000;
      if ([401, 403, 409, 503].includes(error.status)) stopped = true;
    } finally {
      polling = false;
      schedulePoll(retryDelay);
    }
  }

  function schedulePoll(delay = current ? 1400 : document.hidden ? 9000 : 4500) {
    window.clearTimeout(pollTimer);
    if (supported && !stopped) pollTimer = window.setTimeout(poll, delay);
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-voice-call-channel]");
    if (button && button.dataset.voiceCallChatId) {
      if (current) {
        panel.querySelector("button:not([hidden])")?.focus();
      } else {
        startCall(button);
      }
    }
  });

  accept.addEventListener("click", acceptCall);
  decline.addEventListener("click", async () => {
    const session = current;
    if (session?.phase !== "incoming" || session.busy) return;
    session.busy = true;
    stopRing();
    decline.disabled = true;
    accept.disabled = true;
    try {
      await request("decline", { id: session.id });
      finish(session, "Ligação recusada.");
    } catch (error) {
      failure(session, error);
    } finally {
      decline.disabled = false;
      accept.disabled = false;
    }
  });
  end.addEventListener("click", () => {
    const session = current;
    if (!session) return;
    if (session.incoming && session.phase === "preparing") {
      request("decline", { id: session.id }, true).catch(() => {});
    }
    finish(session, "Ligação encerrada.", true);
  });
  mute.addEventListener("click", () => {
    const muted = mute.getAttribute("aria-pressed") === "true";
    current?.stream?.getAudioTracks().forEach((track) => { track.enabled = muted; });
    mute.setAttribute("aria-pressed", String(!muted));
    mute.textContent = muted ? "Silenciar" : "Reativar microfone";
  });
  play.addEventListener("click", () => {
    audio.play().then(() => { play.hidden = true; }).catch(() => {
      status.textContent = "O navegador bloqueou a reprodução do áudio.";
    });
  });
  dismiss.addEventListener("click", () => {
    panel.hidden = true;
    if (targetButton && !targetButton.hidden) targetButton.focus();
  });

  if (supported) {
    document.addEventListener("pointerdown", unlockRing, { once: true });
    document.addEventListener("keydown", unlockRing, { once: true });
    document.addEventListener("visibilitychange", () => schedulePoll(document.hidden ? undefined : 0));
    window.addEventListener("pagehide", () => {
      stopped = true;
      window.clearTimeout(pollTimer);
      if (current) finish(current, null, true);
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        stopped = false;
        schedulePoll(0);
      }
    });
    schedulePoll(0);
  }
})();
