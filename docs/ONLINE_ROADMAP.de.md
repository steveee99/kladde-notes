# Roadmap: High-Performance-Online-Modus

Stand: 11.12.2026 (Version 2.42.0). Ziel: Kladde bekommt neben dem Offline-Modus einen vollwertigen Online-Modus. Der
Server ist dabei die Quelle der Wahrheit. Jede Funktion (Aufgaben, Suche, Tags, Kalender, Tickets, Datenbanken, Graph,
Abfragen, Plugins) arbeitet über **alle** Notizen, egal welche das Gerät gerade geladen hat. Bei 100.000 Notizen bleibt
sie trotzdem schnell.

## 1. Ausgangslage

`KLADDE_MODE=online` gibt es seit den Stufen 1–4 (siehe `docs/PERFORMANCE.md`), noch als *experimentell*
gekennzeichnet:

- Das Gerät hält einen **Katalog** (`GET /api/sync?light=1`: id, Pfad, Version, Zugriff, kein Text) und höchstens 300
  geöffnete Notizen (`MAX_CACHED`) sowie die Datenbank- und Variablenordner in voller Länge.
- Der Server hält pro Space einen `SpaceIndex` im Speicher: entschlüsselte Texte, `LinkIndex`, Suchtext, Aufgaben und
  Graph. Darüber laufen Suche, Backlinks, Aufgaben, Graph, Abfrageblöcke und die semantische Suche.

### Gefundene Probleme

Diese Probleme stammen aus einer Durchsicht des Codes. Wenn du andere Fehler im Betrieb siehst, ergänze sie hier.

**A. Funktionen, die nur die geladenen Notizen sehen.** Alles, was im Client über `vault.list()` liest und dabei
`n.content` braucht, bekommt für Katalogeinträge einen leeren Text:

| Stelle | Folge im Online-Modus |
| --- | --- |
| `views/NoteList.tsx` (Titel, Tags, Auszug, Sortierung nach Titel) | Titel aus dem Frontmatter fehlen, es wird der Dateiname angezeigt, der Auszug ist „leer“, die Sortierung stimmt nicht |
| `views/Tags.tsx` | Die Tag-Seite und „Tag umbenennen“ zählen und ändern nur geladene Notizen |
| `views/CalendarPlanner.tsx` (`tagMemo`) | Tags und Titel im Planer sind unvollständig |
| `views/DailyNoteBar.tsx` (`parseTasks` über `vault.list()`) | Offene Aufgaben früherer Tagesnotizen fehlen, wenn diese nicht geladen sind |
| `views/Home.tsx`, `views/Review.tsx` (`projectTitleOf`) | Projekttitel und der Wochenrückblick sind unvollständig |
| `views/Dialogs.tsx:298` (Web-Clip-Duplikatprüfung) | Duplikate werden nicht erkannt |
| `views/MemoryPanel.tsx`, `data/tickets.ts` außerhalb der Datenbankordner | Hängt davon ab, ob die Notiz geladen ist |

**B. Links.** `vault.catalogResolve` löst Links zu nicht geladenen Notizen nur über Dateiname und Pfad auf. Links über
Frontmatter-`title`, `aliases`, `id` oder das Zettel-id-Präfix zeigen auf nichts oder auf die falsche Notiz. Das
verletzt Regel 7 (Links nur über die Semantik des `LinkIndex`).

**C. Start und Speicher.**
- Der Katalog liegt nur im Speicher. Jeder Start lädt ihn neu (`since=0`): bei 100.000 Notizen 20 MB, gzip 2 MB,
  1,9–2,9 s bis der Ordnerbaum steht.
- Der Server baut einen Space beim ersten Zugriff synchron auf: etwa 3,5 s, in denen die Event-Loop blockiert. Ein
  kalter Light-Pull entschlüsselt jede Notiz (3 s). Nach 12 h ohne Anfragen wird der Index verworfen, und alles
  beginnt von vorn.
- Bei 100.000 Notizen braucht ein Space etwa 600 MB Heap. Es gibt keine Obergrenze und keine Verdrängung nach Speicher.

**D. Latenzen.**
- Eine Notiz öffnen dauert etwa 2,7 s. Die Zeit kostet nicht der Request (50 ms), sondern der `LinkIndex` über
  100.000 Titel und das Auto-Link-Muster im Client.
- Die Suche dauert etwa 0,6–1,1 s. Ein großer Teil davon geht auf das Filtern von 100.000 Katalogeinträgen im Browser.
  Auf dem Server ist die Suche ein linearer Scan über die Suchtexte, kein invertierter Index.
- Eine Aufgabe auf der Aufgabenseite abhaken lädt erst die ganze Notiz (`ensureFull`) und schickt sie dann zurück.
- Ordnerbaum und Notizliste sind nicht virtualisiert.

**E. Grenzen.** Abfrageblöcke liefern höchstens 2.000 Zeilen ohne Blättern. Die Betriebsart gilt für den ganzen
Server, nicht pro Space oder Gerät. Ohne Verbindung sind nur die zuletzt geöffneten 300 Notizen lesbar.

**F. Absicherung.** `e2e/online.spec.ts` deckt einen Ausschnitt ab. Die übrigen E2E-Tests laufen nur im
Offline-Modus. Deshalb fallen Lücken wie unter A nicht auf.

## 2. Zielbild

1. **Server-autoritativ.** Der Server weiß alles über alle Notizen: Metadaten, Links, Aufgaben, Suche und Abfragen.
   Der Client hält einen kompakten, **persistenten** Katalog mit Metadaten und einen Cache von Texten.
2. **Kein Code liest Text, den er nicht hat.** Im Online-Modus gibt die Vault-API Katalogeinträge mit Metadaten
   heraus. Text gibt es nur über einen expliziten, typisierten Ladeweg.
3. **Schreiben als Operationen.** Kleine Änderungen (Aufgabe abhaken, Ticketstatus, Tabellenzelle, Tag umbenennen)
   gehen als Operation an den Server, nicht als ganze Notiz.
4. **Push statt Ping.** Änderungen kommen als Delta über SSE: Katalogeinträge, Aufgaben, Index-Stempel.
5. **Messbar.** Feste Ziele (SLOs) in `npm run bench:e2e` mit `BENCH_ONLINE=1` und eine E2E-Suite, die vollständig
   auch im Online-Modus läuft.

### Zielwerte (100.000 Notizen, 200.000 Aufgaben, Produktions-Build)

| Schritt | Heute | Ziel (p95) |
| --- | ---: | ---: |
| Warmstart bis Ordnerbaum | 1,9–2,9 s | < 0,8 s |
| Erster Sync bis Startseite | 10,1 s | < 5 s |
| Notiz öffnen bis Text | 2,7 s | < 0,3 s (im Cache) / < 0,5 s (vom Server) |
| Suche, zwei Wörter | 0,6–1,1 s | < 0,3 s |
| Aufgabenseite bis erste Aufgabe | 0,47 s | < 0,4 s |
| Aufgabe abhaken bis bestätigt | Notiz laden + Push | < 150 ms (Operation) |
| Server: Space kalt aufbauen | 3,5 s blockierend | nicht blockierend (Worker), < 1 s aus Snapshot |
| Server-Heap pro 100.000 Notizen | ~600 MB | < 400 MB, mit konfigurierbarem Limit |

## 3. Phasen

Die Phasen bauen aufeinander auf. Phase 0 und 1 beheben die heutigen Fehler und kommen zuerst. Ab Phase 2 geht es um
Leistung. Jede Phase endet mit grünem `npm run lint`, `build` und `test`, einer grünen Online-E2E-Suite und neuen
Zahlen in `docs/PERFORMANCE.md`.

### Phase 0: Messen und absichern (klein, sofort)

- **0.1 Online-E2E-Projekt.** Die ganze Playwright-Suite läuft zusätzlich gegen einen Server mit
  `KLADDE_MODE=online`, als eigenes Projekt in `playwright.config`. Tests, die heute scheitern, werden markiert und
  dienen als Rückstand-Liste für Phase 1. Sie werden nicht stillgelegt.
- **0.2 Fixture mit nicht geladenen Notizen.** Ein Test-Helfer leert den Textcache des Geräts nach dem Seeden. So sehen
  die Tests wirklich Katalogeinträge.
- **0.3 Metriken.** Neue Werte auf `/metrics` (`metrics.ts`, Routengruppen ohne Nutzerdaten):
  `kladde_online_space_build_seconds`, `kladde_online_space_bytes`, `kladde_online_request_seconds{route}`,
  `kladde_online_spaces_loaded`. Dazu Kacheln in der Admin-Übersicht.
- **0.4 SLO-Prüfung in der Benchmark.** `bench:e2e` meldet Verstöße gegen die Zielwerte oben.

### Phase 1: Korrektheit, damit alles über alle Notizen funktioniert

- **1.1 Reicher Katalog.** Ein Katalogeintrag bekommt `NoteMeta` dazu: `title`, `aliases`, `id`/Zettel-id, `tags`,
  `type`/`kind`, `status`, `due`, Projektrolle, einen kurzen `excerpt` (≈160 Zeichen), Aufgabenzähler (offen/gesamt)
  und `updatedAt`.
  - Der Server berechnet die Metadaten beim Push, einmal pro Version, und speichert sie **verschlüsselt** in einer
    neuen Spalte `notes.meta` (Migration, `DataCipher`, AAD = Record-Id, Regel 1). Der Light-Pull entschlüsselt dann
    nur die kleinen Meta-Blobs, nicht den Text. Das beseitigt auch die 3 s beim kalten Pull.
  - Ein Backfill läuft einmalig im Hintergrund, wie die PDF-Textextraktion.
  - Gemeinsamer Code in `shared/catalog.ts` (`noteMeta(path, content)`), damit Client und Server dieselben Regeln
    haben.
- **1.2 Links über den Katalog.** `catalogResolve` wird ersetzt: Der `LinkIndex` lässt sich aus Katalogeinträgen
  bauen (Titel, Aliase, id, Zettel-Präfix). Damit gelten im Online-Modus dieselben Regeln wie im Offline-Modus.
  Unit-Tests vergleichen beide Modi mit denselben Notizen.
- **1.3 Typen trennen Katalog und Text.** `vault.list()` liefert im Online-Modus `CatalogNote` (mit `meta`, ohne
  `content`). Text gibt es nur über `vault.full(id)` bzw. `ensureFull`. Wer `content` braucht, fällt dann schon beim
  Typprüfen auf. Offline bleibt `CatalogNote` ⊂ `LocalNote` (`meta` wird lokal über `NoteMemo` berechnet). Die Views
  brauchen also nur einen Weg.
- **1.4 Views umstellen** (Liste aus 1.A): NoteList, Tags, CalendarPlanner, DailyNoteBar, Home, Review, Web-Clip,
  MemoryPanel und Tickets lesen `meta`. Wo echte Textarbeit nötig ist, fragen sie den Server:
  - „Offene Aufgaben früherer Tage“ läuft über die Aufgaben-Tupel (`onlineTasks`) mit Filter auf Tagesnotizen.
  - „Tag umbenennen“ wird zur Server-Operation `POST /api/online/tags/rename` (wie `relink`, ein Push pro Notiz,
    eigene Notizen und Gruppen mit Schreibrecht).
  - Die Web-Clip-Duplikatprüfung wird eine Suche nach `quelle:` auf dem Server.
- **1.5 Plugin-API prüfen.** Was `useKladde` an Notizen herausgibt, muss in beiden Modi dasselbe bedeuten. Bekommen
  Plugins dort heute `content`, braucht es einen dokumentierten Ladeweg. Das ist eine Minor-Erweiterung der
  Plugin-API, alte Felder werden erst als veraltet markiert (Regel 12).

**Fertig, wenn:** die Online-E2E-Suite aus Phase 0 ohne Ausnahmen grün ist.

### Phase 2: Server – Index schnell, sparsam, nicht blockierend

- **2.1 Aufbau im Worker.** `SpaceIndex.build`/`refresh` läuft in `node:worker_threads`. Die Hauptschleife bedient
  weiter Requests. Fragen an einen noch kalten Space bekommen eine Antwort mit `building: true`, und der Client zeigt
  dazu einen Ladebalken. Der Schlüssel zum Entschlüsseln geht nur in den Worker im selben Prozess, nie auf die Platte.
- **2.2 Invertierter Suchindex.** Statt des linearen Scans über die Suchtexte: Token → Postings mit Präfixsuche
  und Ranking (Titel vor Text, Aktualität), mit Blättern per Cursor. Die semantische Suche nutzt dieselben Token.
- **2.3 Kleinere Speicherdarstellung.** Texte nicht doppelt halten (Text und lower-case Suchtext), Strings
  internieren und Aufgaben als Tupel speichern. Ein Limit `ONLINE_INDEX_MAX_MB` verdrängt nach LRU statt nur nach
  `IDLE_MS`.
- **2.4 Verschlüsselte Snapshots.** Der fertige Index eines Space wird als ein mit `DataCipher` verschlüsselter Blob
  (`data/online-index/<hmac>.bin`) abgelegt, mit `seq`-Stempel. Nach einem Neustart oder nach der Verdrängung lädt der
  Server den Snapshot und spielt nur die Änderungen seit diesem `seq` nach. Klartext liegt so nie auf der Platte.
- **2.5 Abfragen mit Blättern.** `POST /api/online/query` bekommt `cursor`/`limit` statt der festen 2.000 Zeilen. Die
  Abfrage-Widgets laden beim Scrollen nach.
- **2.6 Aufwärmen gezielt.** Spaces werden gleich nach dem Login und nach einem Deploy aus dem Snapshot gewärmt,
  nicht erst beim ersten Light-Pull.

### Phase 3: Client – Start und Öffnen in Millisekunden

- **3.1 Persistenter Katalog.** Der Katalog liegt in der IndexedDB `kladde-online-<user>` (Store `catalog`, ein
  Schreibvorgang pro Pull, Regel 10) mit Cursor. Ein Warmstart zeigt sofort den Ordnerbaum und holt nur noch das Delta
  seit dem Cursor. Ändern sich die sichtbaren Spaces (Share, Gruppe), lädt der Client den Katalog neu.
- **3.2 Kompaktes Format.** Katalog und Deltas reisen als Tupel wie `OnlineTaskTuple`, die Pfade als Präfixbaum
  (Ordner einmal) statt als Objekte. Ziel: unter 1 MB gzip für 100.000 Notizen.
- **3.3 Öffnen ohne Gesamtindex.** Das Auto-Link-Muster und der `LinkIndex` werden nicht mehr über 100.000 Titel im
  Hauptthread gebaut. Stattdessen:
  - Der Server liefert mit dem Text die aufgelösten Links und Auto-Link-Kandidaten der Notiz
    (`POST /api/sync/notes?links=1`).
  - Oder ein Aho-Corasick-Automat wird einmal pro `pathStamp` in einem Worker gebaut.
  - Eine Messung entscheidet, welcher Weg es wird. Der Text erscheint sofort, die Dekorationen folgen.
- **3.4 Vorladen.** Notizen werden vorab geladen bei Hover über Links und Listeneinträge, für die Nachbarn der
  geöffneten Notiz, offene Tabs, angeheftete Notizen und die letzten Tagesnotizen. `MAX_CACHED` passt sich an den
  Speicher an und ist pro Gerät einstellbar.
- **3.5 Stale-while-revalidate.** Eine Notiz im Cache öffnet sofort. Die Version wird im Hintergrund geprüft und bei
  Bedarf per `merge3` aufgefrischt.
- **3.6 Virtualisierung.** Ordnerbaum und Notizliste rendern nur die sichtbaren Zeilen (steht in
  `PERFORMANCE.md` unter „Not done“).
- **3.7 Suche ohne Katalogfilter.** Das Such-Overlay fragt Titel und Text in einem Request beim Server und filtert
  nicht mehr 100.000 Einträge im Browser. Lokal gibt es nur einen sofortigen Treffer auf zuletzt geöffnete Notizen,
  während die Antwort unterwegs ist.

### Phase 4: Schreiben und Echtzeit

- **4.1 Operationen statt ganzer Notizen.** Neuer Endpunkt `POST /api/online/ops` mit typisierten, kleinen
  Operationen:
  - `task.toggle {noteId, line, text}`
  - `ticket.set {noteId, fields}`
  - `db.setCell`
  - `frontmatter.set`
  - `tag.rename`

  Der Server wendet sie mit den Funktionen aus `shared` auf den aktuellen Text an. Er prüft Zugriff (`accessOf`) und
  den Workflow (`applyWorkflow`), vergibt einen neuen `seq` und antwortet mit neuer Version und Delta. Verschiebt sich
  die Zeile, findet die Operation die Aufgabe über ihren Text (wie `resolveCursor`). Gelingt das nicht, gibt es einen
  sauberen Konflikt statt eines Überschreibens.
- **4.2 Optimistische Oberfläche.** Der Client zeigt die Operation sofort an und legt sie in eine Warteschlange
  (IndexedDB). Erst die Antwort bestätigt oder korrigiert sie. Ohne Verbindung bleiben Operationen auf geöffneten
  Notizen möglich und gehen beim Wiederverbinden raus.
- **4.3 Delta-SSE.** Statt „ping → Pull“ schickt der Server in seinem SSE-Kanal direkt Katalog-Deltas,
  Aufgaben-Deltas und neue Index-Stempel (Graph, Abfragen), pro Empfänger nach Zugriff gefiltert. Ein Pull bleibt als
  Rückfall nach einem Neuverbinden.
- **4.4 Geöffnete Notizen live.** Ändert jemand anderes eine Notiz, die gerade offen ist, kommt der neue Text per SSE
  und wird über `merge3` eingearbeitet, so wie heute nach einem Pull, nur ohne Umweg.

### Phase 5: Betriebsarten und Offline-Inseln

- **5.1 Betriebsart pro Space.** `KLADDE_MODE` wird zum Standard. Pro Gruppe und Konto lässt sich „online“ oder
  „offline-Kopie“ wählen, große Team-Gruppen online, das eigene Konto offline.
- **5.2 Offline-Ordner anheften.** Im Online-Modus kann man einzelne Ordner (z. B. Tagesnotizen, aktuelle Projekte)
  als „offline verfügbar“ markieren. Sie werden voll gehalten wie heute die Datenbankordner (`loadDatabaseFolders`
  verallgemeinert).
- **5.3 Wechsel ohne Datenverlust.** Beim Wechsel einer Betriebsart werden ungesendete Änderungen erst gepusht, dann
  wird die lokale Datenbank umgebaut. Ein E2E-Test deckt das ab.
- **5.4 Grenzen dokumentieren.** Ein Prozess pro Server bleibt das Modell. Die Doku nennt Speicher- und CPU-Bedarf
  pro 10.000 Notizen, damit Betreiber planen können.

### Phase 6: Stabil machen

- Lasttests mit mehreren gleichzeitigen Nutzern auf einer Gruppe mit 100.000 Notizen (neues Benchmark-Skript, Zahlen
  in `PERFORMANCE.md`).
- Kennzeichnung „experimentell“ entfernen, Doku `docs/ONLINE.md` und `docs/ONLINE.de.md` (Einrichtung, Grenzen,
  Metriken) schreiben, CHANGELOG-Eintrag.
- Sicherheitsprüfung: Snapshots, Meta-Spalte, Ops-Endpunkt (Zugriff, Untrusted Content, keine Klartexte auf der
  Platte).

## 4. Reihenfolge und Aufwand (grob)

| Phase | Inhalt | Aufwand | Wirkung |
| --- | --- | --- | --- |
| 0 | Online-E2E, Metriken, SLOs | S | macht Fehler sichtbar |
| 1 | Reicher Katalog, Links, Typen, Views | L | **behebt die heutigen Fehler** |
| 2 | Worker, invertierter Index, Snapshots, Blättern | L | Server stabil und schnell |
| 3 | Persistenter Katalog, Öffnen < 0,5 s, Virtualisierung | M–L | gefühlte Geschwindigkeit |
| 4 | Operationen, Delta-SSE | M | Schreiben ohne Laden, Echtzeit |
| 5 | Betriebsart pro Space, Offline-Ordner | M | Online und Offline nebeneinander |
| 6 | Last, Doku, Freigabe | S | „experimentell“ entfällt |

Empfehlung: Phase 0 und 1 zuerst und zusammen, weil sie die sichtbaren Probleme beheben. Danach 3.1 und 3.3 (Start
und Öffnen), weil sie im Alltag am meisten bringen. Danach Phase 2 und 4.

## 5. Risiken

- **Verschlüsselung.** Meta-Spalte und Snapshots enthalten abgeleiteten Klartext. Beides muss durch `DataCipher`, und
  Snapshots dürfen nie den Schlüssel enthalten. Backups (`BackupService`) brauchen die Snapshots nicht und lassen sie
  aus.
- **Zwei Wahrheiten.** Wenn `meta` auf dem Client (offline, `NoteMemo`) und auf dem Server unterschiedlich berechnet
  wird, weichen die Modi voneinander ab. Deshalb gibt es nur eine Funktion in `shared`, und ein Test vergleicht beide
  Wege.
- **Speicher.** Der Index im Speicher bleibt das Modell. Ohne Limit und Verdrängung (2.3) kann eine große Instanz den
  Prozess sprengen.
- **Plugin-API.** Ändert sich die Bedeutung von Notizlisten, kann das Plugins brechen. Deshalb erst als veraltet
  markieren, dann bei einer Major-Version entfernen.
