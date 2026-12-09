<?php
if (!isset($voiceCallSession) || !array_key_exists($voiceCallSession, $_SESSION)) {
    return;
}
$_SESSION[$voiceCallSession]['voice_call_csrf'] ??= bin2hex(random_bytes(32));
?>
<section class="voice-call-panel position-fixed start-50 translate-middle-x card shadow" id="voiceCallPanel"
  aria-label="Ligação de áudio" data-url="<?= htmlspecialchars(url('voice_call/signal'), ENT_QUOTES, 'UTF-8'); ?>"
  data-tenant-id="<?= (int) ($voiceCallTenantId ?? 0); ?>"
  data-csrf="<?= htmlspecialchars($_SESSION[$voiceCallSession]['voice_call_csrf'], ENT_QUOTES, 'UTF-8'); ?>" hidden>
  <div class="card-body p-3">
    <div class="fw-semibold d-flex align-items-center gap-2">
      <i class="bi bi-telephone" aria-hidden="true"></i>
      <span data-voice-call-title></span>
    </div>
    <p class="small text-body-secondary mb-2 mt-1" data-voice-call-status role="status" aria-atomic="true"></p>
    <div class="d-flex flex-wrap gap-2">
      <button class="btn btn-success btn-sm" type="button" data-voice-call-accept hidden>Aceitar</button>
      <button class="btn btn-outline-danger btn-sm" type="button" data-voice-call-decline hidden>Recusar</button>
      <button class="btn btn-outline-secondary btn-sm" type="button" aria-pressed="false" data-voice-call-mute hidden>Silenciar</button>
      <button class="btn btn-outline-primary btn-sm" type="button" data-voice-call-play hidden>Ativar som</button>
      <button class="btn btn-danger btn-sm" type="button" data-voice-call-end hidden></button>
      <button class="btn btn-outline-secondary btn-sm" type="button" data-voice-call-dismiss hidden>Fechar</button>
    </div>
    <audio data-voice-call-audio autoplay playsinline></audio>
  </div>
</section>
<script src="/manager_assets/helpers/voice-call.js?v=1"></script>
