# Kobalt 16

Kobalt to edytor działający w całości w terminalu, inspirowany środowiskami Turbo Pascal i Turbo C. Korzysta z bufora tekstowego i gramatyk składni z Code - OSS. Pod edytowanym plikiem możesz otworzyć powłokę albo rozmawiać z Codexem i Claude Code.

![Kobalt w terminalu. U góry drzewo projektu i plik kolory.pas, u dołu rozmowa z Codexem po zmianie stałej w kodzie.](kobalt/docs/editor.png)

## Szybki start

Potrzebujesz Gita, Node.js 22 lub nowszego, pnpm i tmux. W terminalu wykonaj poniższe polecenia. Ostatnie otworzy kod Kobalta w edytorze.

```sh
git clone --depth 1 https://github.com/PBA77/kobalt-16.git
cd kobalt-16/kobalt
pnpm install --frozen-lockfile
pnpm run build
./kobalt . src/main.js
```

Aby otworzyć własny projekt, z tego samego katalogu uruchom `./kobalt /ścieżka/do/projektu`. **F2** zapisuje plik, **F7** otwiera powłokę, a **Ctrl+Q** zamyka edytor. Na Macu klawisze funkcyjne mogą wymagać przytrzymania **Fn**.

## Logowanie do usług

Sam edytor działa bez konta. Jeśli korzystasz z którejś z poniższych usług, zainstaluj jej CLI. Kobalt używa sesji zapisanej na tym komputerze. Aby się zalogować, otwórz powłokę klawiszem **F7**, wpisz polecenie i dokończ logowanie w przeglądarce.

| Usługa | Logowanie | Sprawdzenie sesji |
| --- | --- | --- |
| GitHub CLI | `gh auth login --web` | `gh auth status` |
| Codex CLI (konto ChatGPT) | `codex login` | `codex login status` |
| Claude Code (konto Claude) | `claude auth login` | `claude auth status` |

Z powłoki wróć do edytora klawiszem **F5**. **F8** otwiera rozmowę z Codexem, a **F9** z Claude’em.

[Pełna instrukcja i skróty klawiaturowe](kobalt/README.md) · [Źródła Code - OSS](https://github.com/microsoft/vscode) · [Licencja MIT](LICENSE.txt)
