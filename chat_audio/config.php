<?php
$_SESSION[$chatAudioSession]['chat_audio_csrf'] ??= bin2hex(random_bytes(32));
?>
<div id="chatAudioConfig" hidden
  data-url="<?= htmlspecialchars(url('chat_audio'), ENT_QUOTES, 'UTF-8'); ?>"
  data-tenant-id="<?= htmlspecialchars((string) $chatAudioTenantId, ENT_QUOTES, 'UTF-8'); ?>"
  data-csrf="<?= htmlspecialchars($_SESSION[$chatAudioSession]['chat_audio_csrf'], ENT_QUOTES, 'UTF-8'); ?>"></div>
<script src="/manager_assets/chat_audio/helpers/chat-audio.js?v=1"></script>
