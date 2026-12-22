# TeleDisco DW1 PL FIX4 — MX Linux (x86_64)
Oddzielna gałąź portu MX Linux z kontrolą indeksu FIX4. Na podstawie Xerife TeleDisco (Xerife Tech), nie jest to oryginalne wydanie autora. Zasady licencji pozostają w LICENCA.txt.

## Instalacja
Najwygodniejszy jest pakiet **TeleDisco-DW1-PL-FIX4-MX-Linux-x64.deb**. Otwórz go w instalatorze pakietów lub użyj w katalogu pobranego pliku:
```sh
sudo apt install ./TeleDisco-DW1-PL-FIX4-MX-Linux-x64.deb
```
APT pobiera wymagane biblioteki i fuse3. W pakiecie jest już rclone, bez konieczności jego osobnej instalacji. Program uruchamiaj jako zwykły użytkownik, nie przez sudo.

Alternatywnie: **TeleDisco-DW1-PL-FIX4-MX-Linux-x64.AppImage**. Nadaj prawo uruchamiania (`chmod +x`) i uruchom. AppImage może wymagać zainstalowania fuse3 (do montowania dysku) i libfuse2 (do uruchomienia pliku AppImage), jeśli system ich nie zawiera:
```sh
sudo apt install fuse3 libfuse2
chmod +x TeleDisco-DW1-PL-FIX4-MX-Linux-x64.AppImage
./TeleDisco-DW1-PL-FIX4-MX-Linux-x64.AppImage
```
Oba pakiety korzystają z lokalnego profilu aplikacji; AppImage nie zawiera zapisanej sesji użytkownika. Nie uruchamiaj z wyłączonym sandboxem.

## Użytkowanie
- Zeskanuj QR z aplikacji Telegram w telefonie; alternatywnie zaloguj się numerem telefonu.
- Po zalogowaniu program montuje FUSE w katalogu `~/TeleDisco`. Przycisk otwiera folder w domyślnym menedżerze plików (na MX Xfce zazwyczaj Thunar).
- Katalog musi być pusty i należeć do użytkownika; program nie nadpisuje lokalnych plików. Nie używa WinFsp ani uprawnień root do montowania.
- Używa tego samego kanału, formatu indeksu, nazw i powiązań plików co Windows. Logowanie na to samo konto daje dostęp do tych samych danych, a nie do nowego konta.
- Zachowano tryb bezpośredni i opcjonalną pamięć podręczną. Przed zamknięciem programu poczekaj na zakończenie wysyłania, szczególnie w trybie z pamięcią podręczną.
- Miniatury generuje Thunar/system; zamiast Windowsowego mechanizmu PowerShell działa istniejący cache fragmentów podglądu. Funkcja pre-generowania miniatur całego dysku nie jest dostępna na tej gałęzi.
- Autostart jest opcjonalny przez XDG. Jeśli przeniesiesz AppImage, wyłącz i włącz autostart ponownie.
- Komunikaty o wersji testowej oraz odnośniki promocyjne nie są obecne w interfejsie.
- Ręczny i automatyczny zapis indeksu działają tak samo jak w Windows FIX1; nie zmieniono obsługi FLOOD.

## Kontrola indeksu (FIX4)

W zakładce Dysk wybierz **Sprawdź i zaktualizuj indeks plików**. Zakończ kopiowanie przed uruchomieniem kontroli. Nie trzeba zaznaczać rozmów. Program sprawdza istniejące odnośniki w głównym kanale TeleDisco, własnych kanałach folderów i zapisanych wiadomościach. Zewnętrzne rozmowy i niepewne odnośniki są pomijane. Potwierdza brak wiadomości dwukrotnie i dopiero po poprawnym zakończeniu całej kontroli usuwa nieaktualne wpisy z indeksu. Nie kasuje plików z Telegrama. Przed zmianą zapisuje lokalną kopię `indice-przed-kontrola-*.json` w folderze danych. Błąd sieci, limit Telegrama (FLOOD), brak dostępu lub zmiana indeksu w trakcie kontroli wstrzymuje czyszczenie.

Licznik pokazuje logiczny rozmiar plików w indeksie, nie rzeczywiste zużycie przestrzeni na serwerze Telegrama. Kontrola nie opróżnia pamięci podręcznej ani nie odzyskuje miejsca na dysku fizycznym.

## Kompilacja prywatna
Użytkownik może budować z własną parą kluczy aplikacji Telegram. Nie umieszczaj `src/chave-api.dat`, sesji ani profilu w publicznym repozytorium. Klucze osadzone w binarium mogą być odzyskane — nie publikuj prywatnej kompilacji.

Do kompilacji potrzebne są Node.js 24, npm, zależności Electron oraz plik wykonywalny Linux x64 `vendor/rclone` z oficjalnego wydania. `npm ci`, `npm test`, `npm run dist`. Testy nie łączą się z prywatnym kontem Telegram. Test montowania FUSE wymaga dostępnego /dev/fuse; bez niego wykonywane są rzeczywiste testy WebDAV/rclone na danych sztucznych.
