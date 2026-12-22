# TeleDisco DW1 PL FIX12 – test integralności katalogów

Wersja testowa na bazie FIX11, bez zmiany mechanizmu wysyłania GramJS (8 workers), dwóch transferów rclone, szyfrowania ani formatów zapisanych części plików. Nie zastępuje wydania stabilnego FIX11.

- Zapisy PUT, MKCOL, MOVE, COPY, DELETE oraz inne operacje zmieniające WebDAV unieważniają trwającą pracę synchronizacyjną. Odczekanie 15 s bez lokalnych operacji przed automatyczną aktualizacją i ponowne sprawdzenie po odpowiedzi sieciowej.
- Brak wpisu w innym indeksie nie jest dowodem usunięcia. Jawne operacje kasowania/przenoszenia zachowują znaczniki usunięcia, również dla katalogów. Wadliwy indeks nie zastępuje częściowo lokalnego drzewa.
- Zmiana nazwy lub brak kanału w zwróconej liście nie przenosi i nie usuwa automatycznie istniejącego katalogu. Ścieżka w indeksie jest nadrzędna.
- Automatyczny import nie odtwarza ścieżek z opisów plików przesłanych przez dysk. Jawna funkcja przywrócenia odłączonego folderu nadal może odzyskiwać pojedyncze części z opisów.
- Tła przekierowania plików nie zmieniają odnośników w trakcie lokalnych zapisów, a kopie wiadomości źródłowych i poprzednie kopie indeksu pozostają w Telegramie w tym wydaniu testowym. Może zwiększyć zajętość w chmurze. Jawne kasowanie nadal działa jak FIX11.
- Zapis indeksu pozostawia w kolejce zmiany powstałe podczas przesyłania kopii. Starszy wynik wyszukiwania nie zastępuje potwierdzonego nowszego indeksu.

## Test użytkownika

Nie używaj jednocześnie starszych instancji na tym samym koncie podczas pierwszego testu. Zachowaj lokalne oryginały, również jeżeli pliki są widoczne na dysku T:. Skopiuj kilka katalogów z plikami testowymi, odczekaj na zakończenie wysyłania i porównaj drzewa oraz rozmiary/sumy kontrolne po odmontowaniu i ponownym zamontowaniu. Jeżeli wystąpią rozbieżności, zachowaj dziennik i nie uruchamiaj usuwania wpisów indeksu. Automatyczna synchronizacja może być opóźniona podczas wielu zapisów. Ten build nie naprawia automatycznie wcześniej uszkodzonych indeksów, nie gwarantuje synchronizacji jednocześnie aktywnych pisarzy na wielu komputerach i wymaga testu na rzeczywistym łączu.
