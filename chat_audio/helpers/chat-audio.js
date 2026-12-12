(() => {
  "use strict";
  const config = () => document.getElementById("chatAudioConfig");
  const maxBytes = 4 * 1024 * 1024;
  const playbackRates = [1, 1.5, 2];
  let activeRecorder = null;
  const escape = (text) => String(text || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[c]));

  const formatTime = (seconds) => {
    const total = Math.max(0, Math.ceil(seconds));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  };

  function enhancePlayer(audio) {
    if (audio.classList.contains("is-enhanced")) return;
    const player = document.createElement("span");
    player.className = "chat-audio-control";
    player.setAttribute("role", "group");
    player.setAttribute("aria-label", audio.getAttribute("aria-label") || "Mensagem de áudio");
    player.innerHTML = `<button type="button" class="chat-audio-toggle" aria-label="Reproduzir áudio" title="Reproduzir áudio"><i class="bi bi-play-fill" aria-hidden="true"></i></button>
      <input class="chat-audio-progress" type="range" min="0" max="100" step="0.1" value="0" aria-label="Posição do áudio" disabled>
      <span class="chat-audio-remaining" aria-label="Carregando tempo restante" title="Tempo restante">--:--</span>
      <button type="button" class="chat-audio-speed" aria-label="Velocidade de reprodução: 1×. Alterar para 1,5×" title="Alterar velocidade de reprodução">1×</button>
      <span class="chat-audio-error" role="status" hidden></span>`;
    const toggle = player.querySelector("button");
    const icon = toggle.querySelector("i");
    const progress = player.querySelector("input");
    const remaining = player.querySelector(".chat-audio-remaining");
    const speed = player.querySelector(".chat-audio-speed");
    const error = player.querySelector(".chat-audio-error");
    let decodedDuration = 0;
    let durationRequest = null;
    let source = audio.getAttribute("src");

    function update() {
      const hasSource = Boolean(audio.getAttribute("src"));
      const duration = hasSource && (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : decodedDuration);
      const current = hasSource ? Math.max(0, audio.currentTime || 0) : 0;
      const playing = !audio.paused && !audio.ended;
      player.hidden = audio.hidden;
      toggle.disabled = !hasSource;
      speed.disabled = !hasSource;
      const rateLabel = `${String(audio.playbackRate).replace(".", ",")}×`;
      const nextRate = playbackRates[(playbackRates.indexOf(audio.playbackRate) + 1) % playbackRates.length];
      speed.textContent = rateLabel;
      speed.setAttribute("aria-label", `Velocidade de reprodução: ${rateLabel}. Alterar para ${String(nextRate).replace(".", ",")}×`);
      const label = playing ? "Pausar áudio" : "Reproduzir áudio";
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
      icon.className = playing ? "bi bi-pause-fill" : "bi bi-play-fill";
      progress.disabled = !duration || Boolean(audio.error);
      progress.value = duration ? Math.min(100, current / duration * 100) : 0;
      progress.style.setProperty("--chat-audio-progress", `${progress.value}%`);
      progress.setAttribute("aria-valuetext", duration ? `${formatTime(current)} de ${formatTime(duration)}` : "Duração indisponível");
      remaining.textContent = duration ? `−${formatTime(Math.max(0, duration - current))}` : "--:--";
      remaining.setAttribute("aria-label", duration ? `Tempo restante: ${formatTime(Math.max(0, duration - current))}` : "Tempo restante indisponível");
    }

    // Some MediaRecorder WebM/Ogg files have no duration in their metadata.
    // Decode only those files, without seeking or interrupting playback.
    async function resolveDuration() {
      if ((Number.isFinite(audio.duration) && audio.duration > 0) || decodedDuration || durationRequest || !source) return;
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      const controller = new AbortController();
      durationRequest = controller;
      let decoder;
      try {
        const response = await fetch(source, { credentials: "same-origin", signal: controller.signal });
        if (!response.ok) return;
        const data = await response.arrayBuffer();
        if (controller.signal.aborted || !audio.isConnected || data.byteLength > maxBytes) return;
        decoder = new AudioContext();
        const decoded = await decoder.decodeAudioData(data);
        if (!controller.signal.aborted && Number.isFinite(decoded.duration)) {
          decodedDuration = decoded.duration;
          update();
        }
      } catch {
        // Playback remains available if duration cannot be determined.
      } finally {
        if (decoder) await decoder.close().catch(() => {});
        if (durationRequest === controller) durationRequest = null;
      }
    }

    toggle.addEventListener("click", async () => {
      error.hidden = true;
      if (!audio.paused) {
        audio.pause();
        return;
      }
      try {
        if (audio.ended) audio.currentTime = 0;
        await audio.play();
      } catch (playError) {
        if (playError.name === "AbortError") return;
        if (!audio.isConnected || audio.hidden || !audio.getAttribute("src")) return;
        error.textContent = "Não foi possível reproduzir o áudio. Tente novamente.";
        error.hidden = false;
        update();
      }
    });
    progress.addEventListener("input", () => {
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : decodedDuration;
      if (duration) audio.currentTime = Number(progress.value) / 100 * duration;
      update();
    });
    speed.addEventListener("click", () => {
      audio.playbackRate = playbackRates[(playbackRates.indexOf(audio.playbackRate) + 1) % playbackRates.length];
      update();
    });
    ["loadedmetadata", "durationchange"].forEach((event) => audio.addEventListener(event, () => { update(); resolveDuration(); }));
    ["timeupdate", "play", "pause", "ended", "emptied", "ratechange"].forEach((event) => audio.addEventListener(event, update));
    audio.addEventListener("error", () => {
      if (!audio.getAttribute("src")) return;
      error.textContent = "Não foi possível carregar o áudio. Tente novamente.";
      error.hidden = false;
      update();
    });
    new MutationObserver(() => {
      const nextSource = audio.getAttribute("src");
      if (source !== nextSource) {
        durationRequest?.abort();
        durationRequest = null;
        decodedDuration = 0;
        source = nextSource;
        error.hidden = true;
        if (!source) audio.load();
      }
      update();
    }).observe(audio, { attributes: true, attributeFilter: ["hidden", "src"] });
    audio.before(player);
    player.append(audio);
    audio.controls = false;
    audio.classList.add("is-enhanced");
    audio.preload = "metadata";
    update();
    if (audio.readyState >= 1) resolveDuration();
  }

  function enhancePlayers(root) {
    if (root.matches?.("audio.chat-audio-player")) enhancePlayer(root);
    root.querySelectorAll?.("audio.chat-audio-player").forEach(enhancePlayer);
  }

  function createMessageScroller(container, threshold = 60) {
    let following = true;
    const observed = new Set();
    const scrollToBottom = () => {
      following = true;
      container.scrollTop = container.scrollHeight;
    };
    const onScroll = () => {
      following = container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    // The recorder changes the viewport height; media and error messages can
    // also resize a bubble after rendering. Keep following only for readers
    // who were at the end before that change.
    const observer = new ResizeObserver(() => {
      if (following && container.clientHeight > 0) scrollToBottom();
    });
    observer.observe(container);
    return {
      render(content, force = false) {
        const shouldFollow = force || following;
        const previousTop = container.scrollTop;
        content();
        // Mount players before measuring: the native audio and the styled
        // controls have different heights.
        enhancePlayers(container);
        observed.forEach((child) => { if (!container.contains(child)) { observer.unobserve(child); observed.delete(child); } });
        Array.from(container.children).forEach((child) => {
          if (!observed.has(child)) { observer.observe(child); observed.add(child); }
        });
        if (shouldFollow) scrollToBottom();
        else container.scrollTop = previousTop;
      },
      scrollToBottom,
      destroy() { observer.disconnect(); container.removeEventListener("scroll", onScroll); },
    };
  }

  enhancePlayers(document);
  new MutationObserver((records) => {
    records.forEach((record) => record.addedNodes.forEach((node) => {
      if (node.isConnected) enhancePlayers(node);
    }));
  }).observe(document.documentElement, { childList: true, subtree: true });

  function body(message) {
    if (/^[0-9a-f]{32}$/.test(message.audio_id || "") && config()) {
      const url = new URL(config().dataset.url, location.href);
      url.searchParams.set("id", message.audio_id);
      return `<audio class="chat-audio-player" controls preload="none" aria-label="Mensagem de áudio" src="${escape(url.href)}"></audio>`;
    }
    return escape(message.message_text).replace(/\n/g, "<br>");
  }

  function socketSend(socket, payload) {
    return new Promise((resolve, reject) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        reject(new Error("Aguarde a conexão para enviar o áudio."));
        return;
      }
      const clean = () => {
        clearTimeout(timer);
        socket.removeEventListener("message", receive);
        socket.removeEventListener("close", closed);
      };
      const fail = (message) => { clean(); reject(new Error(message)); };
      const receive = (event) => {
        let result;
        try { result = JSON.parse(event.data); } catch { return; }
        if (result.type === "message_created" && result.message?.audio_id === payload.audio_token) {
          clean();
          resolve(result);
        } else if (result.type === "error" && result.code !== "support_unavailable") {
          fail(result.message || "Não foi possível enviar o áudio. Tente novamente.");
        }
      };
      const closed = () => fail("A conexão caiu. Reconecte e tente enviar o áudio novamente.");
      const timer = setTimeout(() => fail("O envio não foi confirmado. Tente novamente."), 20000);
      socket.addEventListener("message", receive);
      socket.addEventListener("close", closed);
      try { socket.send(JSON.stringify(payload)); } catch { closed(); }
    });
  }

  function activityText(users) {
    return [false, true].map((recording) => {
      const names = users.filter((user) => Boolean(user.is_recording) === recording)
        .map((user) => user.user_name || user.name || user.username || "Usuário");
      if (!names.length) return "";
      return `${names.join(", ")} ${names.length === 1 ? "está" : "estão"} ${recording ? "gravando áudio" : "digitando"}...`;
    }).filter(Boolean).join(" · ");
  }

  function createActivityIndicator(element) {
    let timer;
    return (users) => {
      clearTimeout(timer);
      element.textContent = activityText(users);
      if (users.length) timer = setTimeout(() => { element.textContent = ""; }, 5000);
    };
  }

  function create({ form, context, send, onRecordingChange = () => {} }) {
    const record = document.createElement("button");
    record.type = "button";
    record.className = "btn btn-outline-primary btn-sm";
    record.setAttribute("data-record", "");
    record.setAttribute("aria-label", "Gravar mensagem de áudio");
    record.innerHTML = '<i class="bi bi-mic" aria-hidden="true"></i><span>Gravar áudio</span>';
    let actions = form.querySelector("[data-chat-composer-actions]");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "chat-composer-actions";
      const textSubmit = form.querySelector('[type="submit"]');
      if (textSubmit) { textSubmit.before(actions); actions.append(textSubmit); }
      else form.append(actions);
    }
    actions.prepend(record);
    const panel = document.createElement("div");
    panel.className = "chat-audio-recorder";
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", "Gravação de áudio");
    panel.innerHTML = `<div class="chat-audio-recorder-info">
        <strong class="chat-audio-recorder-title">Mensagem de áudio</strong>
        <span class="chat-audio-recorder-status" role="status" aria-live="polite" aria-atomic="true"></span>
      </div>
      <div class="chat-audio-recorder-body">
        <div class="chat-audio-recorder-preview" hidden><audio class="chat-audio-player" data-preview controls preload="metadata" aria-label="Ouvir gravação antes de enviar" hidden></audio></div>
        <div class="chat-audio-recorder-actions">
          <button type="button" class="btn btn-danger btn-sm" data-stop hidden>Parar gravação</button>
          <button type="button" class="btn btn-outline-secondary btn-sm" data-discard hidden>Descartar</button>
          <button type="button" class="btn btn-primary btn-sm" data-send hidden>Enviar áudio</button>
        </div>
      </div>`;
    const footer = form.querySelector("[data-chat-composer-footer]");
    if (footer) footer.before(panel);
    else actions.before(panel);
    const stop = panel.querySelector("[data-stop]");
    const discard = panel.querySelector("[data-discard]");
    const submit = panel.querySelector("[data-send]");
    const preview = panel.querySelector("audio");
    const status = panel.querySelector(".chat-audio-recorder-status");
    const title = panel.querySelector(".chat-audio-recorder-title");
    const previewRegion = panel.querySelector(".chat-audio-recorder-preview");
    const supported = Boolean(window.isSecureContext && window.MediaRecorder && navigator.mediaDevices?.getUserMedia);
    let recorder, stream, blob, objectUrl, timer, captured, audioToken;
    let phase = "idle";
    let generation = 0;
    let elapsed = 0;
    let recordingAnnounced = false;
    let lastRecordingSentAt = 0;

    function announceRecording(isRecording) {
      if (!isRecording && !recordingAnnounced) return;
      recordingAnnounced = isRecording;
      lastRecordingSentAt = Date.now();
      onRecordingChange(isRecording, captured);
    }

    function setStatus(message) {
      status.textContent = message;
      panel.hidden = phase === "idle" && !message;
    }
    const release = () => {
      clearInterval(timer);
      announceRecording(false);
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      if (activeRecorder === reset) activeRecorder = null;
    };
    function reset() {
      generation++;
      if (recorder?.state !== "inactive") recorder?.stop();
      release();
      recorder = null;
      blob = null;
      audioToken = null;
      captured = null;
      preview.pause();
      preview.removeAttribute("src");
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      phase = "idle";
      setStatus("");
      update();
    }
    function update() {
      const current = context();
      // A recording belongs to the conversation in which it was started.
      if (captured && phase !== "sending" && (current.key !== captured.key || !current.writable)) {
        reset();
        return;
      }
      record.hidden = phase !== "idle";
      record.disabled = !supported || !current.writable || !current.connected;
      record.title = supported ? "Gravar mensagem de áudio" : "Use HTTPS e um navegador com suporte à gravação de áudio.";
      if (!supported) setStatus("Para gravar áudio, abra o sistema por HTTPS e use um navegador compatível.");
      panel.hidden = phase === "idle" && !status.textContent;
      title.textContent = ({ idle: "Mensagem de áudio", requesting: "Acesso ao microfone", recording: "Gravando áudio", preview: "Prévia do áudio", sending: "Enviando áudio" })[phase];
      stop.hidden = phase !== "recording";
      preview.hidden = !blob;
      previewRegion.hidden = !blob;
      discard.hidden = !["requesting", "recording", "preview"].includes(phase);
      submit.hidden = !blob;
      submit.disabled = phase !== "preview" || !current.connected || !current.writable;
      submit.textContent = phase === "sending" ? "Enviando áudio..." : "Enviar áudio";
      panel.classList.toggle("is-recording", phase === "recording");
    }
    record.addEventListener("click", async () => {
      if (!supported || phase !== "idle") return;
      activeRecorder?.();
      activeRecorder = reset;
      captured = { ...context() };
      phase = "requesting";
      setStatus("Aguardando o microfone...");
      update();
      const attempt = generation;
      try {
        const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        if (generation !== attempt) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        const mimeType = ["audio/mp4", "audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw new Error("Este navegador não oferece um formato de áudio compatível.");
        recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
        const chunks = [];
        let size = 0;
        recorder.addEventListener("dataavailable", (event) => {
          if (generation !== attempt || !event.data.size) return;
          chunks.push(event.data);
          size += event.data.size;
          if (size > maxBytes && recorder.state === "recording") recorder.stop();
        });
        recorder.addEventListener("stop", () => {
          if (generation !== attempt) return;
          release();
          blob = new Blob(chunks, { type: recorder.mimeType });
          if (!blob.size || blob.size > maxBytes) {
            reset();
            setStatus("A gravação está vazia ou ultrapassou 4 MB. Grave novamente.");
            return;
          }
          objectUrl = URL.createObjectURL(blob);
          preview.src = objectUrl;
          phase = "preview";
          setStatus("Ouça a gravação e envie quando estiver pronta.");
          update();
          submit.focus();
        });
        recorder.addEventListener("error", () => {
          reset();
          setStatus("A gravação foi interrompida. Tente novamente.");
        });
        recorder.start(1000);
        phase = "recording";
        announceRecording(true);
        elapsed = 0;
        const startedAt = Date.now();
        const tick = () => {
          elapsed = Math.floor((Date.now() - startedAt) / 1000);
          setStatus(`${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")} · limite de 3 minutos`);
          if ((elapsed >= 180 || !form.getClientRects().length) && recorder.state === "recording") recorder.stop();
          if (recorder.state === "recording" && Date.now() - lastRecordingSentAt >= 1500) announceRecording(true);
        };
        tick();
        timer = setInterval(tick, 250);
        update();
        stop.focus();
      } catch (error) {
        if (generation !== attempt) return;
        reset();
        setStatus(error.name === "NotAllowedError" ? "Permita o acesso ao microfone para gravar áudio."
          : error.name === "NotFoundError" ? "Nenhum microfone foi encontrado." : (error.message || "Não foi possível iniciar a gravação."));
      }
    });
    stop.addEventListener("click", () => { if (recorder?.state === "recording") recorder.stop(); });
    discard.addEventListener("click", () => { reset(); record.focus(); });
    submit.addEventListener("click", async () => {
      if (phase !== "preview" || !blob) return;
      const current = context();
      if (current.key !== captured.key || !current.writable || !current.connected) { update(); return; }
      phase = "sending";
      preview.pause();
      setStatus("Aguarde a confirmação do envio.");
      update();
      try {
        if (!audioToken) {
          const data = new FormData();
          data.append("audio", blob, "mensagem-audio");
          data.append("channel", captured.channel);
          data.append("chat_id", String(captured.chatId || 0));
          data.append("tenant_id", config().dataset.tenantId);
          const response = await fetch(config().dataset.url, { method: "POST", credentials: "same-origin", headers: { "Accept": "application/json", "X-Chat-Audio-Csrf": config().dataset.csrf }, body: data });
          const result = await response.json();
          if (!response.ok || !result.audio_token) throw new Error(result.message || "Falha ao enviar o áudio.");
          audioToken = result.audio_token;
        }
        const latest = context();
        if (latest.key !== captured.key || !latest.writable) throw new Error("A conversa mudou. Grave o áudio na conversa desejada.");
        await send(audioToken, captured.chatId);
        reset();
        setStatus("Áudio enviado.");
      } catch (error) {
        phase = "preview";
        setStatus(`${error.message || "Falha ao enviar."} Sua gravação continua disponível para tentar novamente.`);
        update();
      }
    });
    window.addEventListener("pagehide", reset);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && phase === "recording") recorder.stop();
    });
    update();
    return { update };
  }

  document.addEventListener("play", (event) => {
    if (event.target.matches?.(".chat-audio-player")) {
      document.querySelectorAll(".chat-audio-player").forEach((audio) => { if (audio !== event.target) audio.pause(); });
    }
  }, true);
  window.ManagerChatAudio = { create, body, socketSend, createMessageScroller, activityText, createActivityIndicator };
})();
