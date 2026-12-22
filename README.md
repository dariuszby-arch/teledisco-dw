# TeleDisco DW1 PL FIX4 — Windows

Nieoficjalna polska wersja programu Xerife TeleDisco 0.10.0, autor: Xerife Tech. Zachowano oryginalną licencję, autorstwo oraz format danych. Nie jest to oficjalne wydanie autora.

## Przesyłanie plików

- **Z pamięcią podręczną na dysku (zalecane)** — rclone `full`, jak w Xerife 0.9.2.
- **Pamięć podręczna tylko zapisu** — rclone `writes`. Zapisy są buforowane lokalnie i przesyłane w tle; zwykłe odczyty nie trafiają do pamięci podręcznej rclone.
- Oba tryby wymagają wolnego miejsca na zapisywane pliki. Osobna pamięć miniatur działa zgodnie z jej ustawieniami.
- Zachowano identyfikator ustawienia `direto`, który w FIX3 oznacza tryb `writes`, zamiast wcześniejszego trybu bez pamięci podręcznej.

Poczekaj na zakończenie wysyłania do Telegrama przed zmianą trybu lub zamknięciem programu. Przechowuj ważne pliki także w niezależnej kopii zapasowej.

## Kontrola indeksu (FIX4)

W zakładce Dysk wybierz **Sprawdź i zaktualizuj indeks plików**. Zakończ kopiowanie przed uruchomieniem kontroli. Nie trzeba zaznaczać rozmów. Program sprawdza istniejące odnośniki w głównym kanale TeleDisco, własnych kanałach folderów i zapisanych wiadomościach. Zewnętrzne rozmowy i niepewne odnośniki są pomijane. Potwierdza brak wiadomości dwukrotnie i dopiero po poprawnym zakończeniu całej kontroli usuwa nieaktualne wpisy z indeksu. Nie kasuje plików z Telegrama. Przed zmianą zapisuje lokalną kopię `indice-przed-kontrola-*.json` w folderze danych. Błąd sieci, limit Telegrama (FLOOD), brak dostępu lub zmiana indeksu w trakcie kontroli wstrzymuje czyszczenie.

Licznik pokazuje logiczny rozmiar plików w indeksie, nie rzeczywiste zużycie przestrzeni na serwerze Telegrama. Kontrola nie opróżnia pamięci podręcznej ani nie odzyskuje miejsca na dysku fizycznym.

## Budowanie

Wersje Windows są pakowane jako instalator i wersja przenośna. Kompilację z danymi Telegram API należy wykonywać wyłącznie w prywatnym repozytorium i nie udostępniać osadzonych danych API.

## Autorstwo i licencja

Oryginalny autor: Xerife Tech. Licencję zachowano w pliku `LICENCA.txt`. Oryginalna dokumentacja pozostaje w pliku `LEIA-ME.md`. Polska lokalizacja, modyfikacje ustawień oraz testy: TeleDisco DW.
