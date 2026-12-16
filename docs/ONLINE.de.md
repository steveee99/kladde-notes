# Online-Modus

Kladde unterstützt zwei Sync-Modi: **Offline-Kopie** (`offline`, Standard) und **Online-Modus** (`online`, experimentell: die SLO-Ziele für 100.000 Notizen in `docs/PERFORMANCE.md` sind noch nicht alle erreicht). Im Online-Modus ist der Server die führende Instanz und hält pro Bereich einen Index im Speicher (`SpaceIndex`), während Geräte nur einen kompakten, persistenten Katalog (`kladde-online-<user>`) speichern und Notiztexte bei Bedarf laden.

## Funktionsweise

1. **Kompakter, persistenter Katalog:** `GET /api/sync?since=...&light=1&compact=1&perSpace=1` liefert Katalogeinträge (`NoteMeta`: Titel, Aliase, ID, Tags, Typ/Kind, Status, Fälligkeit, Vorschautext, Aufgaben-Zähler, `updatedAt`) als kompakte Tupel mit Präfixbaum. Der Client speichert den Katalog in IndexedDB (`catalog`-Store) für sofortige Warmstarts und reine Delta-Pulls.
2. **Laden bei Bedarf & Prefetching:** Beim Öffnen einer Notiz wird ihr Text über `POST /api/sync/notes?links=1` geladen (mit vorberechneten Links für jeden bereits geladenen Index, unabhängig von der Größe). Geöffnete Notizen werden bis zum Gerätelimit (`MAX_CACHED`, einstellbar unter **Einstellungen → Sync & Speicher**) zwischengespeichert, im Hintergrund per `merge3` aktualisiert und per LRU wieder verdrängt.
3. **Serverseitige Funktionen:** Suche (`GET /api/online/search`), semantische Suche (`GET /api/online/semantic`), Rückverweise/Erwähnungen (`GET /api/online/backlinks/:id`), Aufgaben (`GET /api/online/tasks`), Wissensnetz (`GET /api/online/graph`), Tag-Umbenennungen (`POST /api/online/tags/rename`) und seitenweise Abfrage-Blöcke (`POST /api/online/query`) laufen auf dem Server über alle sichtbaren Notizen.
4. **Typisierte Operationen & Live-Deltas:** Kleine Änderungen (`task.toggle`, `ticket.set`, `db.setCell`, `frontmatter.set`, `tag.rename`) gehen über `POST /api/online/ops` mit optimistischer Oberfläche und einer IndexedDB-Warteschlange (`ops`) für Offline-Bearbeitungen. Änderungen vom Server treffen per SSE als `catalog-delta`, `task-delta`, `note-delta` und `index-stamp` ein.
5. **Hintergrund-Worker & verschlüsselte Snapshots:** `SpaceIndex` baut in einem `node:worker_threads`-Worker, sodass die HTTP-Event-Loop reaktionsfähig bleibt. Fertige Indizes werden als mit `DataCipher` verschlüsselte Snapshots unter `data/online-index/<hmac>.bin` abgelegt und beim Neustart oder Login per `seq` nachgezogen.

## Konfiguration

| Variable / Einstellung | Standard | Beschreibung |
| --- | --- | --- |
| `KLADDE_MODE` | `offline` | Serverweiter Standardmodus (`offline` oder `online`). `npm run dev:online` startet die Entwicklungsumgebung im `online`-Modus. |
| `ONLINE_INDEX_MAX_MB` | `512` | Ungefähres Speicherbudget für geladene `SpaceIndex`-Instanzen vor LRU-Verdrängung. |
| Kontoeinstellungen → Sync-Modus | `Standard` | Einstellung pro Konto (`Standard`, `Offline-Kopie`, `Online`) über `PUT /api/me/online-mode`. |
| Gruppeneinstellungen → Sync-Modus der Gruppe | `Standard` | Einstellung pro Gruppe (nur Eigentümer) über `PUT /api/groups/:id/online-mode`. |

Gemischte Modi werden unterstützt: Ein Konto kann z. B. im Modus `Offline-Kopie` bleiben, während eine große Teamgruppe im `Online`-Modus läuft.

## Offline verfügbare Ordner

Im Online-Modus lassen sich einzelne Ordner mitsamt Unterordnern (eigene, freigegebene oder Gruppenordner) über das Ordner-Menü (**Offline verfügbar machen**) anpinnen. Angepinnte Ordner werden – genau wie Datenbank-Ordner, Variablen-Definitionen, eigene Notiztypen und Gewohnheiten – vollständig geladen (`loadPinnedFolders`), nicht aus dem Cache verdrängt und bleiben offline lesbar. Über das Ordner-Menü oder **Einstellungen → Sync & Speicher** lässt sich die Offline-Kopie wieder entfernen.

## Verlustfreier Moduswechsel

Beim Wechsel eines Kontos oder einer Gruppe zwischen `Online` und `Offline-Kopie` geht der Client wie folgt vor:
1. Offene Editor-Puffer, wartende Online-Operationen, ungesicherte Notizen und ausstehende Relinks werden zuerst übertragen (`flushBeforeModeSwitch`). Ist das Gerät offline oder schlägt eine Übertragung fehl, bricht der Wechsel ohne Datenverlust ab.
2. Die Einstellung wird auf dem Server gespeichert (`PUT /api/me/online-mode` bzw. `PUT /api/groups/:id/online-mode`).
3. Die lokalen Caches werden geleert (ausstehende `uploads` und `pinnedFolders` bleiben erhalten) und die aktive IndexedDB (`kladde-<user>` oder `kladde-online-<user>`) wird ab `since=0` neu aufgebaut.

## Ressourcenplanung & Grenzen

Kladde läuft in einem einzelnen Node.js-Serverprozess. Das Online-Index-Limit bezieht sich auf die geschätzte Größe
der geladenen Indizes. SQLite, Anfragen, der Index-Worker und der Aufbau großer Bereiche benötigen zusätzlichen
Arbeitsspeicher.

Im Test mit 100.000 Gruppennotizen und zehn gleichzeitigen Nutzern wurden nach der Anfragelast je 10.000 Notizen
252,9 MiB RSS und 77,4 MiB V8-Heap im Hauptthread gemessen. Der kalte Aufbau benötigte je 10.000 Notizen 1.864 ms
Prozess-CPU. Die Messung umfasst den HTTP-Testtreiber. Die gemischte Anfragelast benötigte je 10.000 Notizen 10.567 ms Prozess-CPU.
Der Testtreiber teilt sich den Prozess mit dem Server, reale Werte liegen daher etwas niedriger.

**Empfehlung zur Dimensionierung (je 10.000 Notizen in einem Serverprozess):** etwa 80 MiB V8-Heap und 250 MiB RSS sowie etwa 2 s CPU für einen kalten Indexaufbau einplanen. Unter gemischter Last etwa einen CPU-Kern je 10.000 aktive Notizen. Beispiele: 10.000 Notizen brauchen 1 GB RAM und 1 Kern; 50.000 Notizen 4 GB und 2 Kerne; 100.000 Notizen mindestens 4 GB (`--max-old-space-size=2048` oder höher setzen) und 4 Kerne. `ONLINE_INDEX_MAX_MB` auf den Heap setzen, den man für Indizes entbehren kann (etwa 80 je 10.000 Notizen der größten Bereiche); der Standard `512` passt für rund 60.000 Notizen gleichzeitig, darüber wird per LRU verdrängt. Bei 100.000 Notizen sind die gemessenen SLOs noch nicht erreicht (siehe `PERFORMANCE.md`).

[Benchmark-Details](PERFORMANCE.md)

## Prometheus-Metriken

Bei aktivem `/metrics`-Endpunkt (`METRICS_TOKEN` oder `METRICS_PORT`) exportiert der Online-Modus:
- `kladde_online_space_build_seconds`
- `kladde_online_space_bytes`
- `kladde_online_spaces_loaded`
- `kladde_online_request_seconds{route}`

Labels enthalten niemals Benutzer-IDs, Notiztitel oder Pfade.

## Sicherheitsgarantien

- **Verschlüsselte `notes.meta`-Spalte:** Katalog-Metadaten werden mit `DataCipher` (`note-meta:<id>` AAD) verschlüsselt und beim Löschen in den Papierkorb (`NULL`) entfernt. Beim Wiederherstellen berechnet der Server die Metadaten neu.
- **Verschlüsselte Snapshots:** `data/online-index/<hmac>.bin` wird mit `DataCipher` (`online-index:<ownerId>` AAD) verschlüsselt, atomar mit `0o600`/`0o700` geschrieben, von `BackupService` ausgeschlossen und beim Löschen einer Gruppe entfernt. Die Übergabe des Schlüssels an `worker_threads` erfolgt im Arbeitsspeicher. Die Snapshot-Dateien enthalten keinen Schlüssel.
- **Operations-Endpunkt (`POST /api/online/ops`):** Erfordert Authentifizierung (`requireUser`), strikte Validierung (`validateOnlineOp`, max. 100 Ops / 64 KB Body, kein CR/LF in Frontmatter-Werten) und prüft `accessOf` (`owner`/`write`) sowie `applyWorkflow`.
- **Bereichs-Modi & SSE-Deltas:** `PUT /api/me/online-mode` ändert das angemeldete Konto und ist im Standalone-Modus deaktiviert. `PUT /api/groups/:id/online-mode` ist auf Gruppen-Eigentümer beschränkt (`403` für Bearbeiter/Leser). SSE-Deltas (`catalog-delta`, `task-delta`, `note-delta`) werden pro Empfänger über `deltaFor` gefiltert (inkl. Entzug und freigegebener Stände für schreibgeschützte Empfänger).
