(() => {
  "use strict";
  const config = () => document.getElementById("chatAudioConfig");
  const maxBytes = 4 * 1024 * 1024;
  let activeRecorder = null;
  const escape = (text) => String(text || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[c]));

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

  function create({ form, context, send }) {
    const panel = document.createElement("div");
    panel.className = "chat-audio-recorder mt-2";
    panel.innerHTML = `<button type="button" class="btn btn-outline-primary btn-sm" data-record aria-label="Gravar mensagem de áudio"><i class="bi bi-mic" aria-hidden="true"></i> Gravar áudio</button>
      <button type="button" class="btn btn-danger btn-sm" data-stop hidden>Parar gravação</button>
      <audio class="chat-audio-player" data-preview controls preload="metadata" aria-label="Ouvir gravação antes de enviar" hidden></audio>
      <button type="button" class="btn btn-outline-secondary btn-sm" data-discard hidden>Descartar</button>
      <button type="button" class="btn btn-primary btn-sm" data-send hidden>Enviar áudio</button>
      <span role="status" aria-live="polite" aria-atomic="true"></span>`;
    form.append(panel);
    const record = panel.querySelector("[data-record]");
    const stop = panel.querySelector("[data-stop]");
    const discard = panel.querySelector("[data-discard]");
    const submit = panel.querySelector("[data-send]");
    const preview = panel.querySelector("audio");
    const status = panel.querySelector("[role=status]");
    const supported = Boolean(window.isSecureContext && window.MediaRecorder && navigator.mediaDevices?.getUserMedia);
    let recorder, stream, blob, objectUrl, timer, captured, audioToken;
    let phase = "idle";
    let generation = 0;
    let elapsed = 0;

    const release = () => {
      clearInterval(timer);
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
      status.textContent = "";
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
      if (!supported) status.textContent = "Para gravar áudio, abra o sistema por HTTPS e use um navegador compatível.";
      stop.hidden = phase !== "recording";
      preview.hidden = !blob;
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
      status.textContent = "Aguardando o microfone...";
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
            status.textContent = "A gravação está vazia ou ultrapassou 4 MB. Grave novamente.";
            return;
          }
          objectUrl = URL.createObjectURL(blob);
          preview.src = objectUrl;
          phase = "preview";
          status.textContent = "Ouça a gravação e envie quando estiver pronta.";
          update();
          submit.focus();
        });
        recorder.addEventListener("error", () => {
          reset();
          status.textContent = "A gravação foi interrompida. Tente novamente.";
        });
        recorder.start(1000);
        phase = "recording";
        elapsed = 0;
        const startedAt = Date.now();
        const tick = () => {
          elapsed = Math.floor((Date.now() - startedAt) / 1000);
          status.textContent = `Gravando ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")} · limite de 3 minutos`;
          if ((elapsed >= 180 || !form.getClientRects().length) && recorder.state === "recording") recorder.stop();
        };
        tick();
        timer = setInterval(tick, 250);
        update();
        stop.focus();
      } catch (error) {
        if (generation !== attempt) return;
        reset();
        status.textContent = error.name === "NotAllowedError" ? "Permita o acesso ao microfone para gravar áudio."
          : error.name === "NotFoundError" ? "Nenhum microfone foi encontrado." : (error.message || "Não foi possível iniciar a gravação.");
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
      status.textContent = "Enviando áudio...";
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
        status.textContent = "Áudio enviado.";
      } catch (error) {
        phase = "preview";
        status.textContent = `${error.message || "Falha ao enviar."} Sua gravação continua disponível para tentar novamente.`;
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
  window.ManagerChatAudio = { create, body, socketSend };
})();
