# Symulator Konsultanta

### For humans
- Lokalna aplikacja webowa do ćwiczenia rozmów z interesariuszami: postacie grane przez AI mają jawne role, ukryte cele i politykę.
- Konsultant rozmawia na spotkaniach (wspólny czat), w rozmowach 1:1 i na kanale własnego zespołu, który sam z siebie wywiera presję.
- Każda postać to folder z kartą w markdownie. Odpowiedzi generuje `claude -p` (twoje logowanie do Claude Code, bez klucza API).
- Rozmowy zapisują się do plików w `sessions/<id>/channels/*.jsonl`, a strona je odczytuje.
- Czas płynie: 10 dni roboczych do zarządu. Ludzie mają kalendarze (także losowe sprawy i spotkania między sobą), spotkania umawiasz w ich wolnych godzinach, a czat kosztuje czas.
- Prowadzisz projekt: zespół developerów kosztuje co dzień, zlecasz mu zadania z briefem, decydujesz, gdy trafi na problem, a klient płaci za odebrane kamienie milowe. Skończą się pieniądze albo nie będzie odbioru dashboardu: przegrana.
- Spotkania zużywają punkty aktywności. Gdy się skończą, twój dzień się kończy.
- Na koniec coach (opus) ocenia sesję: kto cię popiera, które ukryte cele odkryłeś, co ci umknęło.

![Kick-off z klientem: spotkanie z Anną i Markiem](docs/spotkanie.png)

![Widok projektu: budżet, kamienie milowe i zadania zespołu](docs/projekt.png)

## Uruchomienie

Potrzebne:
- Node 20 lub nowszy. Projekt nie ma zależności npm, więc nie trzeba nic instalować.
- [Claude Code](https://claude.com/claude-code) zainstalowany i zalogowany (polecenie `claude` w PATH). Postacie odpowiadają przez `claude -p`, więc rozmowy zużywają limit twojego konta Claude. Bez tego działa tylko tryb testowy.

```bash
git clone https://github.com/Tomzonkal/consultant-sim.git
cd consultant-sim
npm start            # http://localhost:4317
npm run start:fake   # bez Claude, odpowiedzi testowe (do pracy nad UI)
npm test             # testy backendu, bez wywołań Claude
```

Serwer nasłuchuje tylko na `127.0.0.1`, więc aplikacja jest dostępna wyłącznie z twojego komputera. Sesje zapisują się w `sessions/` i nie trafiają do gita.

## Jak to działa

```
scenarios/<scenariusz>/
  scenariusz.md              brief, cel, wspólny kontekst, spotkania startowe, wiadomości otwierające
  agents/<postać>/karta.md   karta postaci (folder agenta)

sessions/<data>-<scenariusz>/  jedna sesja treningowa
  scenariusz.md, agents/       zamrożona kopia scenariusza (edycja kart nie zmienia trwającej sesji)
  agents/<postać>/ostatnie-wywolanie.md   co postać ostatnio „zobaczyła” i co odpowiedziała (do strojenia kart)
  channels/<kanał>.jsonl       czaty: jedna wiadomość na linię
  state.json                   ukryty stan gry: zaufanie -5…+5, ujawnione sekrety, notatki
  debrief.json, debrief.md     ocena coacha
```

Czas gry (`state.json` → `clock`):
- Sesja trwa `dni_robocze` dni (pon–pt, 9:00–17:00). Zarząd jest następnego dnia roboczego o 9:00. Wtedy sesja kończy się sama i coach ją ocenia.
- **Spotkania** (także 1:1 w cztery oczy) umawiasz w godzinach, w których wszyscy zaproszeni i ty jesteście wolni. Spotkanie trwa godzinę, maksymalnie 8 twoich wypowiedzi (każda to około 7 minut). Pisać można tylko w trakcie spotkania. Jeśli je opuścisz, uczestnicy tracą zaufanie.
- **Czat** (1:1 i kanał zespołu): każda twoja wiadomość to 10 minut. Zajęta osoba odpisuje w swoim najbliższym wolnym czasie.
- **Przesuń czas** (o godzinę, do jutra, do następnego spotkania): po drodze przychodzą zaległe odpowiedzi, a spotkania zaczynają się i kończą.
- Po każdym spotkaniu z klientem, na którym byłeś, ktoś z zespołu komentuje je na kanale zespołu.

Punkty aktywności: `punkty_dzienne` na dzień. Spotkanie kosztuje `koszt_spotkania`, a rozmowa w cztery oczy i prośba o odbiór kosztują `koszt_rozmowy`. Przy zerze dzień się kończy (zespół pracuje do 17:00). Jeśli kończysz dzień wcześniej, niewykorzystane punkty przechodzą na jutro, najwyżej jedna dzienna pula.

Projekt (sekcje w `scenariusz.md`, widok „Projekt” w sesji):
- **Pieniądze:** `budzet_startowy`. Każda osoba z zespołu na projekcie kosztuje `stawka` z karty za dzień roboczy, nawet bez zadania. Można ją zdjąć z projektu.
- **`## Zadania`:** `- id | tytuł | 8h | kto | zależności | opis`. Wycena zespołu to prawdziwy nakład ±20%. Praca postępuje tylko w wolnych godzinach osoby. Po skończeniu developer pisze wynik (tekst), oparty na briefie i tym, co zespół wie.
- **`## Kamienie milowe`:** `- id | tytuł | kwota | kto odbiera | zadania`. Odbierający ocenia wyniki wobec sekcji „Oczekiwania przy odbiorze” ze swojej karty i swojego zaufania. Akceptuje i płaci albo odrzuca, a wtedy zlecasz poprawki.
- **`## Problemy`:** `- id | zadanie | szansa | opis`, a pod spodem opcje `  - etykieta | efekty`. Efekty: `czas +6h`, `jakosc -1`, `koszt 2500`, `zaufanie marek +1`, `rozmowa marek` (zadanie czeka, aż porozmawiasz z tą osobą).
- **`## Dane klienta`:** prawda o plikach. Zespół widzi tylko to, co da się zobaczyć w plikach.
- **`## Spotkania zakulisowe`:** `- anna, marek | tytuł | szansa dziennie`. Po takim spotkaniu powstaje notatka, co sobie powiedzieli, i zmienia się ich zaufanie. W trybie trenera widać to w grupie „Zakulisie”.
- **Wynik:** sukces, gdy ostatni kamień milowy jest odebrany i projekt zarobił. Przegrana, gdy pieniądze spadną poniżej zera albo do zarządu nie będzie odbioru.

Na spotkaniu, po każdej twojej wypowiedzi:
1. „Reżyser” (haiku) wybiera 1–2 osoby, które zabiorą głos. Przy jednej osobie odpowiada ona.
2. Każda wybrana postać to osobne wywołanie `claude -p --safe-mode --tools ""` (sonnet) w jej folderze. Dostaje kartę, aktualną godzinę, swój kalendarz i tylko te rozmowy, w których brała udział. Członkowie twojego zespołu znają też przebieg spotkań z klientem.
3. Postać zwraca odpowiedź, zmianę zaufania, ujawnione sekrety i ukrytą myśl. Wszystko trafia do plików sesji.

Tryb trenera (przełącznik w sesji) pokazuje ukryte zaufanie, sekrety i myśli postaci. Służy do testowania kart. Po zakończeniu sesji wszystko jest odsłonięte.

## Ustawienia (zmienne środowiskowe)

| Zmienna | Domyślnie | Co robi |
|---|---|---|
| `PORT` | `4317` | port serwera |
| `SIM_MODEL_CHARACTER` | `sonnet` | model postaci |
| `SIM_MODEL_DIRECTOR` | `haiku` | model wybierający, kto mówi |
| `SIM_MODEL_COACH` | `opus` | model oceniający sesję |
| `SIM_CHARACTER_EFFORT` | `low` | ile postać „myśli” przed odpowiedzią |
| `SIM_FAKE_CLAUDE` | — | `1` = odpowiedzi testowe zamiast Claude |
| `CLAUDE_BIN` | `claude` | ścieżka do CLI |
| `SIM_NO_RANDOM` | — | `1` = bez losowych wpisów w kalendarzach i spotkań zakulisowych (testy) |

## Pisanie kart

Format i przykład są w edytorze w aplikacji (prawy panel) oraz w `scenarios/dashboard-2tyg/agents/*/karta.md`. Najważniejsze:
- `## Publicznie` to jedyne, co widzi konsultant.
- `## Sekrety`: każdy sekret ma postać `- [id] treść. Ujawni, gdy: warunek`. W warunku można odwołać się do zaufania (-5…+5) i do tego, czy rozmowa jest 1:1.
- `strona: zespol` oznacza osobę z twojego zespołu. Takie osoby trafiają na kanał „Zespół” i wywierają presję.
- `## Kalendarz`: wpisy w postaci `- pon-pt 9-12 | Tytuł` albo `- d3 13-15 | Tytuł | prywatne`. Wpisy prywatne konsultant widzi jako „Zajęte”, tytuły pozostałych są jawne, więc mogą być wskazówkami.
- W scenariuszu: `dni_robocze`, `data_startu` (dzień miesiąca dla dnia 1, który jest poniedziałkiem), `start: d1 12:00`, a w spotkaniach startowych opcjonalnie godzina: `- kickoff | Kick-off | anna, marek | d1 12:00`.
