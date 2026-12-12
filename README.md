# Dependências compartilhadas

Este diretório centraliza as dependências compartilhadas por `manager` e `manager_main`.

Crie arquivos ou bibliotecas em `manager_assets/` somente quando forem utilizados pelos dois sistemas, `manager` e `manager_main`. Confirme os pontos de uso em ambas as aplicações; a possibilidade de reutilização futura não é suficiente. Código utilizado exclusivamente por um sistema deve permanecer na aplicação correspondente, mesmo que seja reutilizado em várias telas desse sistema.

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

Para verificar os controles do player sem autenticação, abra
`tests/chat_audio_player.html` no navegador e clique em **Executar testes**.
O teste usa áudio sintético para conferir o tempo restante, a navegação pela
barra, reprodução e pausa, velocidades de 1×, 1,5× e 2×, prévia e descarte,
erros de mídia e leiaute estreito.
A duração de gravações WebM também é verificada quando o navegador oferece
suporte a esse formato.
O mesmo teste confere a barra de ações nos chats de suporte, interno e no painel
central, além dos estados de gravação, prévia, descarte e nova tentativa de envio.
O microfone e o envio usam dados sintéticos, sem acessar dispositivos ou conversas.
Também verifica a rolagem ao montar os players, receber e enviar áudio, abrir e
fechar a prévia e reabrir a conversa, preservando a leitura de mensagens antigas.
