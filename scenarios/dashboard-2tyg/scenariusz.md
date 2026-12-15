---
tytul: Dashboard w 2 tygodnie
dni_robocze: 10
data_startu: 1
start: d1 12:00
budzet_startowy: 25000
punkty_dzienne: 8
koszt_spotkania: 3
koszt_rozmowy: 2
---

## Brief dla konsultanta

Jesteś konsultantem i prowadzisz mały projekt dla firmy Nordis (dystrybutor części przemysłowych, ok. 400 osób). Dziś zarząd dostaje liczby z kilku Exceli sklejanych ręcznie. Sponsorka projektu, Anna (dyrektor sprzedaży), chce na posiedzenie zarządu 15-go prosty dashboard. Dane i ich znaczenie zna Marek, kontroler finansowy, który jest business ownerem.

Projekt ma pięć kroków: inwentaryzacja Exceli, rozpoznanie i zdefiniowanie KPI, model danych, przeniesienie danych do prostej bazy i dashboard. Twój zespół to Bartek (tech lead), Ewa (data engineer) i Kuba (BI developer). Zlecasz im zadania, oni je wyceniają i realizują.

Pieniądze: zaczynasz z budżetem 25 000 zł, a zespół kosztuje 4 600 zł za każdy dzień, w którym jest na projekcie. Klient płaci za odebrane kamienie milowe: listę KPI (Marek), dane w bazie (Marek) i dashboard (Anna). Jeśli pieniądze się skończą albo do zarządu Anna nie odbierze dashboardu, przegrywasz. Wygrywasz, jeśli dashboard zostanie odebrany, a projekt zarobi.

Czas: 10 dni roboczych, od poniedziałku 1-go do piątku 12-go. Zarząd zbiera się w poniedziałek 15-go o 9:00 i wtedy sesja się kończy. Ludzie mają kalendarze, w tym losowe sprawy i spotkania między sobą. Spotkania z tobą zużywają punkty aktywności (spotkanie 3 pkt, rozmowa w cztery oczy 2 pkt, prośba o odbiór 2 pkt). Masz 8 pkt dziennie, a gdy się skończą, kończy się twój dzień. Czat kosztuje tylko czas.

Zaczynasz w poniedziałek o 12:00, na kick-offie z Anną i Markiem.

## Cel konsultanta

Doprowadź do odbioru dashboardu przez Annę przed zarządem, z zyskiem dla projektu. Po drodze rozpoznaj z Markiem, które KPI są naprawdę potrzebne i jak je liczyć, podejmuj decyzje, gdy zespół trafi na problemy, i nie spal zespołu.

## Wspólny kontekst

- Nordis: dystrybucja części przemysłowych, 400 osób, trzy regiony (Północ, Centrum, Południe).
- Dziś raport dla zarządu powstaje w Excelu. Składa go Marek z kilku plików od sprzedaży i z eksportu z CRM.
- Projekt startuje w poniedziałek 1-go. Posiedzenie zarządu jest w poniedziałek 15-go o 9:00.
- Zespół konsultanta: Bartek (tech lead), Ewa (data engineer), Kuba (BI developer).
- Docelowo dane mają trafić do prostej bazy (PostgreSQL), a dashboard ma być jedną stroną z kilkoma KPI.

## Dane klienta

Prawda o plikach. W całości zna ją Marek, a zespół poznaje ją dopiero po inwentaryzacji.

- Sprzedaz_final.xlsx, Sprzedaz_final_v2.xlsx i Sprzedaz_final_MAREK.xlsx: trzy wersje tego samego zestawienia sprzedaży (faktury, region, klient, kwota netto, koszt). Właściwa jest tylko wersja Marka, bo w pozostałych brakuje grudniowych faktur korygujących.
- Raport_miesieczny.xlsx (Marek): arkusz „Korekty” z ręcznymi korektami przychodu, około 3–4% miesięcznie. Bez niego sumy nie zgadzają się z raportem dla zarządu.
- Klienci.xlsx: eksport z CRM, około 8% duplikatów klientów (różna pisownia nazw, te same NIP-y).
- Plan_2026.xlsx: plan sprzedaży per region i miesiąc.
- Naleznosci.xlsx: terminy płatności i daty wpływów. Nikt poza Markiem o nim nie wspomina.

## Zadania

- excel | Inwentaryzacja Exceli | 8h | ewa | | Lista plików, arkuszy, kolumn i problemów z jakością danych.
- kpi | Rozpoznanie i definicje KPI | 8h | bartek | excel | Lista KPI z definicją, źródłem danych i sposobem liczenia.
- model | Model danych | 8h | ewa | kpi | Tabele, klucze i relacje w bazie pod uzgodnione KPI.
- etl | Przeniesienie danych do bazy | 12h | ewa | model | Ładowanie Exceli do PostgreSQL z czyszczeniem i korektami.
- dash | Dashboard | 12h | kuba | kpi, etl | Jednostronicowy dashboard z KPI dla zarządu.

## Kamienie milowe

- kpi-ok | Lista KPI zaakceptowana | 12000 | marek | kpi
- dane-ok | Dane w bazie | 15000 | marek | model, etl
- dash-ok | Dashboard odebrany | 30000 | anna | dash

## Problemy

- wersje | excel | 0.8 | Są trzy wersje zestawienia „Sprzedaz_final” i różnią się sumami. Nie wiadomo, która jest właściwa.
  - Ustal z Markiem, która jest właściwa | rozmowa marek
  - Weź najnowszą wersję | jakosc -1
  - Scal wszystkie trzy i usuń duplikaty | czas +6h
- zakres | kpi | 0.6 | Anna przez Bartka dopisuje do zakresu „pipeline z CRM na żywo”.
  - Przyjmij do zakresu | czas +8h, zaufanie anna +1, zaufanie marek -1
  - Odmów, za mało czasu | zaufanie anna -1
  - Przenieś do fazy 2 i omów to z Anną | rozmowa anna
- korekty | etl | 0.7 | Suma przychodu w bazie różni się od raportu Marka o 3,5%.
  - Zapytaj Marka o różnicę | rozmowa marek
  - Zostaw, to drobna różnica | jakosc -2
  - Dopisz korektę ryczałtową, żeby się zgadzało | czas +2h, jakosc -1
- duplikaty | etl | 0.5 | W eksporcie klientów jest około 8% duplikatów.
  - Deduplikacja po NIP | czas +4h
  - Pomiń, to tylko liczba klientów | jakosc -1
- choroba | dash | 0.35 | Kuba jest chory i wypada na jeden dzień.
  - Poczekaj, aż Kuba wróci | czas +8h
  - Weź freelancera na jeden dzień | koszt 2500
  - Bartek przejmuje część pracy | czas +3h, zaufanie bartek -1

## Spotkania zakulisowe

- anna, marek | Budżet i zarząd | 0.35
- bartek, ewa, kuba | Sync zespołu | 0.5

## Spotkania startowe

- kickoff | Kick-off z klientem | anna, marek | d1 12:00

## Wiadomości otwierające

- kickoff | anna | Dzień dobry, dzięki, że jesteście. Krótko: 15-go mam zarząd i chcę tam pokazać prosty dashboard zamiast naszych Exceli. Marek wie, skąd się biorą liczby. Jak to zrobimy?
- zespol | bartek | Hej. Zanim cokolwiek obiecasz: nie widzieliśmy jeszcze ani jednego Excela. Zleć Ewie inwentaryzację, to będziemy wiedzieć, na czym stoimy.
- zespol | kuba | Ja jestem gotowy, jak tylko będą dane! 💪
