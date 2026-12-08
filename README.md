# Dependências compartilhadas

Este diretório centraliza as dependências compartilhadas por `manager` e `manager_main`.

- `vendor/` contém as bibliotecas PHP privadas, carregadas somente pelo servidor.
- `bootstrap/` contém os arquivos estáticos públicos do Bootstrap e Bootstrap Icons.
- `fullcalendar/` contém os arquivos JavaScript públicos do FullCalendar.
- `autocomplete/`, `helpers/`, `masks/`, `richtexteditor/` e `viacep/` contêm bibliotecas JavaScript públicas compartilhadas.

O servidor web deve liberar somente os arquivos estáticos necessários dentro de `/assets/bootstrap/` e os arquivos JavaScript de `/assets/fullcalendar/`, `/assets/autocomplete/`, `/assets/helpers/`, `/assets/masks/`, `/assets/richtexteditor/` e `/assets/viacep/`. Todos os demais caminhos de `/assets`, incluindo `vendor`, `composer.json` e `composer.lock`, devem permanecer bloqueados.

## Atualização

Atualizações devem ser feitas neste diretório e testadas nos dois sistemas antes da publicação:

```sh
composer update
```

O arquivo `composer.lock` é a única fonte das versões utilizadas pelos dois sistemas e deve permanecer versionado. O diretório `vendor` é gerado pelo Composer e não deve ser versionado.
