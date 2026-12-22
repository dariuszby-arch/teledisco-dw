# TeleDisco DW1 PL FIX12 INTEGRITY TEST – MX Linux x64

Port testowego silnika Windows z c93ee001f18bb231f58f329586b16d2b42cc6614 na bazę MX FIX11 a2b299b2ab75cbe44e7090d6e9e559709cc82afc. Zachowano montowanie FUSE i ustawienia MX.

- Kolejny zapis indeksu po zmianach w trakcie wysyłania; odrzucanie starszych indeksów i konfliktów grożących utratą lokalnych wpisów.
- Równoległe wysyłanie do niezależnych ścieżek, blokady konfliktowego PUT/MOVE/DELETE.
- W trybie testowym zachowane wcześniejsze kopie indeksu i wiadomości, wyłączone automatyczne przenoszenie między kanałami oraz fizyczne kasowanie wiadomości.
- Nowe testy: 120 równoległych operacji w sześciu folderach, SHA-256, kolizje; test wyścigu zapisu indeksu.

Używaj jednego klienta podczas testu; zachowaj lokalne oryginały. Testy z symulowanym Telegramem nie zastępują prób z prawdziwym kontem. Prywatne klucze wstrzykiwane wyłącznie w prywatnym CI; nie dołączone do źródeł. Nie publikuj prywatnych plików wykonywalnych zawierających klucze.
