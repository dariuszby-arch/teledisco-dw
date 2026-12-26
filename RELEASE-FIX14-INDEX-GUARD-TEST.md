# TeleDisco DW1 PL FIX14 – test ochrony indeksu

Baza: zachowana wersja FIX12-INTEGRITY-TEST. Nie wykorzystuje FIX13.

- Ochrona tylko działań ingerujących w indeks: kontrola indeksu, synchronizacja, pobranie zmian, ręczny zapis indeksu i przywracanie folderów z synchronizacji.
- Zapis automatyczny odkładany podczas aktywnego wysyłania; ponawiany po ustaniu transferów. Zmiany lokalne są nadal zapisywane.
- Stan aktywnej kolejki rclone odczytywany co 1,5 s z lokalnego, uwierzytelnionego API (losowy port i hasło). Stare odłączone foldery cache oraz odczyty podglądów nie blokują operacji.
- Trwające mutacje WebDAV unieważniają operacje na zdalnym indeksie, także jeżeli zapis rozpoczął się i zakończył w trakcie zapytania. Nie blokujemy nowych operacji WebDAV.
- Montowanie, odmontowanie, zamykanie aplikacji, kopiowanie i pobieranie plików oraz ustawienia zachowują dotychczasowe działanie. Nie zmieniono trybów cache, przesyłania GramJS ani wznawiania transferów. Nie dodano anulowania kolejki ani kosza.
- W razie braku odczytu stanu aktywnej kolejki chronione operacje indeksu czekają; pozostałe funkcje działają.

Testy na sztucznym magazynie i lokalnym rclone nie zastępują próby z rzeczywistym kontem Telegram. Ochrona działa lokalnie; nie jest blokadą rozproszoną dla jednoczesnych zapisów z dwóch komputerów. Zachowaj FIX12 i lokalne oryginały na czas prób.
