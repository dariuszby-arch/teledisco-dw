# TeleDisco DW1 PL FIX11 — wydanie stabilne

Polska, nieoficjalna rozbudowa Xerife TeleDisco 0.10.0 (autor: Xerife Tech). Windows x64 i MX Linux x64. Oryginalna licencja: `LICENCA.txt`; oryginalna dokumentacja: `LEIA-ME.md`.

## Co zmieniono w FIX11

- Klasyczny upload GramJS: 8 równoległych fragmentów pliku, 2 równoległe transfery. Użytkownik potwierdził znaczną poprawę szybkości pod Windows względem FIX10; nie ustalono liczbowego przyspieszenia.
- Pełna pamięć podręczna VFS (`full`) domyślnie, także na MX Linux; alternatywa `writes`. Identyfikator `direto` pozostaje zgodny z dotychczasową konfiguracją.
- Przygotowanie fragmentów w lokalnych plikach tymczasowych; przy włączonym szyfrowaniu są szyfrowane przed zapisaniem. Pliki tymczasowe są sprzątane po wysłaniu, błędzie lub anulowaniu; potrzeba dodatkowego miejsca na dysku.
- Zachowano format indeksu, nazwy kanałów, szyfrowanie AES-256-CTR, logowanie QR/telefon, synchronizację, kontrolę indeksu i kompaktowy interfejs. Aktywny kosz usunięto; starsze wpisy kosza pozostają chronione i dostępne warunkowo w odzyskiwaniu danych.
- Testy automatyczne Windows i MX Linux przeszły pomyślnie w prywatnym CI. Test szybkości na rzeczywistym łączu MX Linux nie został jeszcze potwierdzony.

## Pobieranie i instalacja

[Strona stabilnego wydania FIX11](https://github.com/dariuszby-arch/teledisco-dw/releases/tag/dw1-pl-fix11)

**Publiczne pliki z końcówką PUBLIC nie zawierają prywatnych danych Telegram API.** Przed pierwszym uruchomieniem potrzebujesz własnych `api_id` i `api_hash`, które można uzyskać w [my.telegram.org](https://my.telegram.org) (API development tools). Nie publikuj tych wartości ani zapisanej sesji. Program obsługuje zmienne środowiskowe `TELEDISCO_API_ID` i `TELEDISCO_API_HASH`. Po ich podaniu użyj QR lub numeru telefonu. W przypadku ponownego uruchomienia bez osadzonego klucza podaj je ponownie. Nie trzeba zmieniać danych programu ani indeksu.

### Windows x64

- `TeleDisco-DW1-PL-FIX11-Windows-x64-Setup-PUBLIC.exe` — instalator z WinFsp.
- `TeleDisco-DW1-PL-FIX11-Windows-x64-Portable-PUBLIC.exe` — wersja przenośna.

Przykład uruchomienia wersji Portable z PowerShell w katalogu pobranego pliku (podaj własne wartości po wyświetleniu pytania):
```powershell
$env:TELEDISCO_API_ID = Read-Host "API ID"
$env:TELEDISCO_API_HASH = Read-Host "API hash"
& ".\TeleDisco-DW1-PL-FIX11-Windows-x64-Portable-PUBLIC.exe"
```
W wersji zainstalowanej uruchom z tego samego środowiska plik wykonywalny aplikacji. Zakończ poprzednią instancję przed otwarciem nowej.

### MX Linux x64

```sh
sudo apt install ./TeleDisco-DW1-PL-FIX11-MX-Linux-x64-PUBLIC.deb
```
Pakiet zawiera rclone; APT instaluje potrzebne biblioteki i fuse3. Dla AppImage można zainstalować pakiety fuse3 i libfuse2, jeśli ich brakuje. Przykład uruchomienia AppImage:
```bash
read -r -p "API ID: " TELEDISCO_API_ID
read -r -s -p "API hash: " TELEDISCO_API_HASH; echo
export TELEDISCO_API_ID TELEDISCO_API_HASH
chmod +x TeleDisco-DW1-PL-FIX11-MX-Linux-x64-PUBLIC.AppImage
./TeleDisco-DW1-PL-FIX11-MX-Linux-x64-PUBLIC.AppImage
```
Po instalacji DEB zamiast AppImage uruchom polecenie `teledisco-dw` z tego samego terminala. Program montuje dysk w pustym katalogu `~/TeleDisco`. Nie uruchamiaj go jako root.

## Wskazówki

Poczekaj na zakończenie wysyłania przed zamknięciem programu, zmianą pamięci podręcznej lub odmontowaniem dysku. Przechowuj ważne pliki również w niezależnej kopii zapasowej. Kontrola indeksu usuwa potwierdzone nieaktualne odnośniki, a nie wiadomości Telegrama; licznik zajętości pokazuje logiczny rozmiar plików w indeksie.

Przed instalacją możesz porównać sumy SHA-256 z plikiem `SHA256SUMS.txt`.

## Kod źródłowy

- [Windows — stabilna gałąź main](https://github.com/dariuszby-arch/teledisco-dw/tree/main) (sprawdzony kod: [cd5d7ab](https://github.com/dariuszby-arch/teledisco-dw/tree/cd5d7ab40757f369a603c9425877e5e77306264d)).
- [MX Linux — stabilna gałąź dw1-mx-linux](https://github.com/dariuszby-arch/teledisco-dw/tree/dw1-mx-linux) (sprawdzony kod: [a2b299b](https://github.com/dariuszby-arch/teledisco-dw/tree/a2b299b2ab75cbe44e7090d6e9e559709cc82afc)).

Prywatną kompilację z danymi API należy przechowywać wyłącznie w prywatnym repozytorium: klucze osadzone w pliku wykonywalnym mogą zostać odzyskane. Publiczne pakiety są budowane z tego samego kodu aplikacji bez osadzania kluczy.
