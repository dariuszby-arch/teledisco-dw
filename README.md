# TeleDisco DW1 PL FIX3 — Windows

Nieoficjalna polska wersja programu Xerife TeleDisco 0.10.0, autor: Xerife Tech. Zachowano oryginalną licencję, autorstwo oraz format danych. Nie jest to oficjalne wydanie autora.

## Przesyłanie plików

- **Z pamięcią podręczną na dysku (zalecane)** — rclone `full`, jak w Xerife 0.9.2.
- **Pamięć podręczna tylko zapisu** — rclone `writes`. Zapisy są buforowane lokalnie i przesyłane w tle; zwykłe odczyty nie trafiają do pamięci podręcznej rclone.
- Oba tryby wymagają wolnego miejsca na zapisywane pliki. Osobna pamięć miniatur działa zgodnie z jej ustawieniami.
- Zachowano identyfikator ustawienia `direto`, który w FIX3 oznacza tryb `writes`, zamiast wcześniejszego trybu bez pamięci podręcznej.

Poczekaj na zakończenie wysyłania do Telegrama przed zmianą trybu lub zamknięciem programu. Przechowuj ważne pliki także w niezależnej kopii zapasowej.

## Budowanie

Wersje Windows są pakowane jako instalator i wersja przenośna. Kompilację z danymi Telegram API należy wykonywać wyłącznie w prywatnym repozytorium i nie udostępniać osadzonych danych API.

## Autorstwo i licencja

Oryginalny autor: Xerife Tech. Licencję zachowano w pliku `LICENCA.txt`. Oryginalna dokumentacja pozostaje w pliku `LEIA-ME.md`. Polska lokalizacja, modyfikacje ustawień oraz testy: TeleDisco DW.
