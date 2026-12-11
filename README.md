# Dependências compartilhadas

Este diretório centraliza as dependências compartilhadas por `manager` e `manager_main`.

- `vendor/` contém as bibliotecas PHP privadas, carregadas somente pelo servidor.
- `bootstrap/` contém os arquivos estáticos públicos do Bootstrap e Bootstrap Icons.
- `fullcalendar/` contém os arquivos JavaScript públicos do FullCalendar.
- `autocomplete/`, `chat_audio/helpers/`, `masks/`, `richtexteditor/` e `viacep/` contêm bibliotecas JavaScript públicas compartilhadas.

O servidor web deve liberar somente os arquivos estáticos necessários dentro de `/assets/bootstrap/` e os arquivos JavaScript de `/assets/fullcalendar/`, `/assets/autocomplete/`, `/assets/masks/`, `/assets/richtexteditor/` e `/assets/viacep/`. Os arquivos JavaScript e CSS de `/manager_assets/chat_audio/helpers/` também devem ser liberados. Todos os demais caminhos de `/assets`, incluindo `vendor`, `composer.json` e `composer.lock`, devem permanecer bloqueados.

## Atualização

Atualizações devem ser feitas neste diretório e testadas nos dois sistemas antes da publicação:

```sh
composer update
```

O arquivo `composer.lock` é a única fonte das versões utilizadas pelos dois sistemas e deve permanecer versionado. O diretório `vendor` é gerado pelo Composer e não deve ser versionado.

### Mensagens de áudio

`chat_audio/AudioMessage.php` compartilha a validação, o armazenamento central e
a autorização dos áudios entre Manager, Manager Main e o servidor de suporte.
`chat_audio/Endpoint.php` recebe o upload autenticado com CSRF e serve o áudio
com suporte a intervalos HTTP. `chat_audio/config.php` fornece a configuração do
navegador e carrega `chat_audio/helpers/chat-audio.js` (gravador e player).

A migração central está em
`manager_main/public/database/migrations/20261211_chat_message_audio.sql`.
O upload retorna um `audio_token`; os envios existentes de chat recebem esse
campo opcional e retornam `audio_id` na mensagem persistida. Texto e áudios
compartilham o histórico e as notificações. As chamadas WebRTC foram removidas.
