# Kobalt 16

Pełnoekranowy edytor terminalowy oparty na Code - OSS. Katalog projektu otwiera się w drzewie po lewej. Kod i karty zajmują główny panel. F7, F8 i F9 otwierają poniżej powłokę, Codex CLI lub Claude Code.

## Uruchomienie

    kobalt .
    kobalt ./projekt ./projekt/main.c
    kobalt szkic.pas

W drzewie strzałki rozwijają katalogi, a Enter otwiera plik. Drzewo, karty, menu i dolny pasek reagują również na kliknięcia. Przy małej szerokości F3 przełącza między drzewem a kodem.

## Klawiatura

| Klawisz | Działanie |
| --- | --- |
| F1 / F10 | Pomoc / menu |
| F2 / Ctrl+S | Zapisz plik |
| F3 / Ctrl+P | Drzewo / otwórz plik po ścieżce |
| F4 / Ctrl+G | Znajdź w pliku / następne wystąpienie |
| F5 / F12 | Przenieś fokus między edytorem i terminalem / powiększ aktywny panel |
| F6 / Ctrl+W | Następna karta / zamknij kartę |
| F7 / F8 / F9 | Powłoka / Codex CLI / Claude Code |
| Ctrl+N / Ctrl+L | Nowy plik / przejdź do wiersza |
| Ctrl+Z / Ctrl+Y | Cofnij / ponów |
| Shift + strzałki | Zaznacz tekst |
| Ctrl+A / Ctrl+C / Ctrl+X / Ctrl+V | Zaznacz wszystko / kopiuj / wytnij / wklej |
| Ctrl+Q | Zakończ sesję |

Na Macu klawisze funkcyjne mogą wymagać Fn. Aby przejść z Codexa do Claude, naciśnij F5, a następnie F9. Każdy z programów zachowuje swoją sesję po przełączeniu. Aby zostawić całą sesję w tle, naciśnij Ctrl+B, potem D. Po odłączeniu Kobalt wypisuje polecenie powrotu.

## Pliki i agenci

Powłoka i oba programy startują w katalogu projektu. Korzystają z istniejących instalacji CLI, kont i ustawień uprawnień użytkownika. Przy zmianie aktywnego pliku na dysku czysty bufor wczytuje nową treść. Jeśli masz również lokalne zmiany, wybierz **Plik → Zapisz jako** lub **Wczytaj ponownie**.

Edytor obsługuje UTF-8, BOM i końce wierszy LF oraz CRLF. Używa bufora Piece Tree z Code - OSS i gramatyk TextMate z katalogu extensions; dołączona jest również gramatyka Pascala. Wydanie 0.1 ma własny interfejs TTY. Funkcje desktopowego hosta rozszerzeń, w tym IntelliSense i debugowanie, są poza zakresem tego wydania.

## Budowanie

Wymagane są Node.js 22 lub nowszy, pnpm i tmux. Z katalogu kobalt wykonaj poniższe polecenia. Wystarczą zależności tego katalogu.

    pnpm install --frozen-lockfile
    pnpm run build
    pnpm test
    ./kobalt .

Źródłem forka jest [microsoft/vscode w wersji 1.150.0](https://github.com/microsoft/vscode/tree/1.150.0). Kod terminalowego interfejsu znajduje się w katalogu kobalt/src.
