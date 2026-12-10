# Kladde

[![Version](https://img.shields.io/github/v/tag/steveee99/kladde-notes?label=version&sort=semver)](CHANGELOG.md)
[![CI](https://github.com/steveee99/kladde-notes/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/steveee99/kladde-notes/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)](Dockerfile)
[![License: MIT](https://img.shields.io/github/license/steveee99/kladde-notes)](LICENSE)
[![Demo](https://img.shields.io/badge/demo-GitHub%20Pages-blue)](https://steveee99.github.io/kladde-notes/)

[English](README.md) · **Deutsch**

**Kladde** ist eine selbst gehostete Notiz-App für den Browser: Markdown mit Live-Vorschau, Aufgaben mit Fälligkeit und Wiederholung, Abfragen und Kanban-Boards über die eigenen Notizen – offline nutzbar auf Handy, iPad und Desktop, synchronisiert sobald wieder online. Zugang nur per Einladung, Anmeldung per **Passkey**, optional **mit GitLab** – oder mit Benutzername und Passwort, wo Passkeys nicht gehen (lokales Netz ohne HTTPS).

![Kladde: Projektnotiz mit Eigenschaften, Aufgaben mit Status und Fälligkeit und einer bearbeitbaren Tabelle](docs/images/screenshot.png)

<table>
  <tr>
    <td width="50%"><img src="docs/images/home-light.png" alt="Startseite im hellen Farbschema: Aufgaben nach überfällig, heute und demnächst"></td>
    <td width="50%"><img src="docs/images/graph.png" alt="Wissensgraph der verlinkten Notizen"></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/phone-home.png" alt="Startseite auf dem Smartphone" width="260"></td>
    <td align="center"><img src="docs/images/phone-note.png" alt="Notiz bearbeiten auf dem Smartphone" width="260"></td>
  </tr>
</table>

> Eine *Kladde* ist das Notizbuch, in das erst einmal alles hineinkommt, bevor es ins Reine geschrieben wird.

---

## ✨ Funktionen

| Bereich | Stand |
| --- | --- |
| **Zugang** | Einladungscode → Benutzername → Passkey oder Passwort. Optional „Mit GitLab anmelden“ (GitLab.com oder eigene Instanz, auf Gruppen beschränkbar). Weitere Geräte per Einmal-Code (15 min) oder zusätzlichem Passkey. Sessions als httpOnly-Cookie |
| **Verwaltung** | Für Admins in der App: Konten, Passwort-Reset, Gerätecodes, Admin-Rolle, Sperren, Einladungen, Protokoll. Das älteste Konto ist Admin |
| **Spaces** | Jeder Benutzer hat seinen eigenen Bereich, kein Zugriff auf fremde Notizen |
| **Teilen** | Pro Notiz oder **ganze Ordner** teilen (mit Rechten für Lesen, Bearbeiten, Anlegen, Löschen) oder öffentlicher Nur-Lese-Link für Gäste (`/s/…`) |
| **Kommentare** | Text markieren und kommentieren (`Strg/⌘+Alt+C`): Diskussionen an der Textstelle (auch nach Änderungen wiedergefunden), in der Notiz markiert und im Seitenbereich (auf dem Handy als Blatt) mit Antworten, Erledigt und Wieder öffnen; für alle sichtbar, die die Notiz sehen, nie in Exporten oder öffentlichen Links |
| **Erwähnungen** | `@Benutzername` schlägt die Personen vor, die die Notiz sehen können, und erscheint als Chip mit Profilbild; die Person bekommt eine Benachrichtigung in der App und per Web Push, mit Link zur Stelle; „Mir zugewiesen“ auf der Aufgabenseite zeigt Aufgaben, die dich erwähnen |
| **Aktivität** | Gruppen und geteilte Ordner haben eine Aktivitätsseite: wer Notizen angelegt, bearbeitet (pro Person und Stunde zusammengefasst), verschoben, gelöscht, wiederhergestellt oder veröffentlicht hat und wer dazugekommen oder gegangen ist; Notizen, die jemand anderes seit deinem letzten Öffnen geändert hat, tragen einen Punkt im Ordnerbaum und in Listen |
| **Editor** | CodeMirror 6 mit Live-Preview: Markdown-Syntax ist nur in der Cursor-Zeile sichtbar; **Slash-Befehle** (`/`) für Blöcke, Diagramme, Tabellen, Abfragen und Datei-Upload; Fußnoten (`[^1]`) |
| **Formeln** | `$…$` und `$$…$$` mit KaTeX (mitgeliefert, kein CDN) im Editor und auf öffentlichen Links, als Word-Gleichungen und im PDF-Export; `/math` |
| **Nebeneinander** | Auf breiten Bildschirmen öffnet Strg/⌘+Klick auf einen Link (oder „Daneben öffnen“ im Ordnerbaum) eine zweite Notiz neben der aktuellen, mit eigenem Verlauf und Seitenbereich; in der Breite anpassbar und tauschbar |
| **Konto-Export** | Einstellungen → Konto exportieren: alle eigenen Notizen, Anhänge, Vorlagen, Einstellungen und Freigaben (auf Wunsch mit Verlauf) als ZIP, im Hintergrund erstellt und in eine andere Kladde importierbar |
| **Tabellen & Diagramme** | GFM-Tabellen als interaktive Tabellen (sortieren, filtern) und direkt in der Vorschau bearbeitbar: Zelle anklicken (Tab/Enter springt weiter), Spalten einfügen/umbenennen/entfernen, Zeilen hinzufügen/entfernen – in der Markdown-Ansicht bleibt es reiner Text; Mermaid-Diagramme (` ```mermaid `) und Mindmaps (` ```mindmap `) direkt in der Vorschau |
| **Abfragen & Kanban** | ```` ```query ```` -Blöcke: `TABLE`, `LIST`, `TASKS` sowie **`KANBAN`** (`KANBAN BY status VALUES "offen", "läuft", "fertig"`) mit interaktivem Drag-and-Drop; `GROUP BY` und die Aggregate `COUNT`, `SUM`, `AVG`, `MIN`, `MAX` (`TABLE status, COUNT, SUM(stunden) GROUP BY status`) |
| **Aufgaben** | `- [ ] Text 📅 2026-11-30 🔁 monatlich` oder handytauglich `due:morgen every:week` (auch `due:freitag`, `due:in-3-tagen`, `due:nächste-woche`, `due:ende-monat`); Unteraufgaben mit Fortschritt und Abhängigkeiten (`🆔 id`, `⛔ id`); freie Aufgaben auf der Startseite ohne Notiz; eine **Aufgabenseite** (`/tasks`) mit Liste und Kanban, Filtern und einem Aufgaben-Tab im Seitenpanel der Notiz; Schnellmenü für Fälligkeiten (Heute/Morgen/Woche); Doppelklick springt zur Quellnotiz |
| **Kalender** | `/calendar` mit Monats-, Wochen- und Agenda-Ansicht der fälligen Aufgaben (mit Erinnerungszeit), Tagesnotizen und Notizen mit `date:`/`deadline:`; eine Aufgabe auf einen anderen Tag ziehen verschiebt sie, ein Klick auf einen Tag öffnet seine Tagesnotiz; Filter nach Status, Ordner und Tag; darunter die Aktivitäts-Heatmap |
| **PARA** | Ordner Inbox, Projekte, Bereiche, Ressourcen, Archiv. **Inbox als Arbeitsliste** (`/inbox`): jeder Gedanke ist eine eigene Notiz und wird per Klick zu Projekt, Bereich, Ressource, Zettel oder Archiv. **Projekte** mit `status: aktiv/pausiert/fertig`; „Abschließen“ setzt Status + Datum und verschiebt nach `4 Archiv/…`, „Wiederherstellen“ zurück. Ganze Ordner archivieren. Aktive Projekte auf dem Startbildschirm, mit Hinweis „kein nächster Schritt“ |
| **Tages-, Wochen- & Monatsnotizen** | Eine Tagesnotiz pro Tag (`Strg/⌘+Shift+D`) mit Datumsnavigation und übernommenen Aufgaben; optional Wochen- (`2026-W47`, `Strg/⌘+Alt+W`) und Monatsnotizen (`2026-11`, `Strg/⌘+Alt+M`) mit eigenem Ordner, Namensschema und eigener Vorlage (`{{days}}`, `{{weeks}}` verlinken Tage und Wochen), verknüpft von Tag zu Woche zu Monat |
| **Zettelkasten** | Zettel-Dialog mit Typ (flüchtig, Literatur mit Quelle, dauerhaft) und fester ID im Frontmatter; `[[ID]]` und `[[ID Titel]]` bleiben auch nach Umbenennen gültig. Hinweis auf unverbundene Zettel |
| **Verknüpfen** | `[[Wikilinks]]` mit Autovervollständigung; **beim Umbenennen werden alle Links angepasst**; Rückverweise; **unverlinkte Erwähnungen** mit Knopf „Verlinken“; `#tags`; Frontmatter als Eigenschaften-Leiste |
| **Suche, Befehle & Tabs** | Befehlspalette (`Strg/⌘+K`): Notizen, offene Aufgaben und Befehle in einer Liste (`>` zeigt nur Befehle). Am Desktop bekommt jede geöffnete Notiz einen Tab über dem Inhalt. Favoriten (Opt-In): Stern im Notizkopf oder `Strg/⌘+D`, einklappbare Liste „Favoriten“ in der Seitenleiste |
| **Tickets & Meilensteine** | Opt-In unter Einstellungen → Funktionen (pro Gruppe schaltbar). „Projekt anlegen“ macht einen Ordner zum Projekt mit einem Kürzel wie `KLD`: Notizen darin sind Tickets mit fortlaufender Nummer, Status, Priorität, Meilenstein, Zuständigkeit und Aufwand, dargestellt als Board, Backlog und Roadmap. Ticketnummern (`KLD-118`) in beliebigen Notizen werden zu Status-Chips; alles bleibt reines Markdown, und KI-Assistenten arbeiten per MCP mit Tickets |
| **Wissensnetz** | Graph aller Notizen (`/graph`, nach PARA-Rolle eingefärbt, zoom- und verschiebbar) und lokales Netz unter jeder Notiz |
| **Versionsverlauf** | Verlauf pro Notiz mit bis zu 100 Ständen auf dem Server; Diff-Ansicht mit hinzugefügten/entfernten Zeilen (`git diff`-Stil) oder gerenderter Text; Wiederherstellung per Klick |
| **Rezept-Import** | Rezepte per Link importieren (schema.org von Chefkoch, EatSmarter, Food-Blogs etc.) einheitlich nach `3 Ressourcen/Rezepte`: Zutaten-Tabelle, nummerierte Schritte, Quelle |
| **Web-Clipper** | „Neue Notiz → Webseite“ oder ein Lesezeichen (Bookmarklet) sichert einen Artikel (oder nur den markierten Text) als Markdown in der Inbox, mit Quelle, Autor und Datum; Bilder auf Wunsch als Anhänge |
| **KI & MCP** | MCP-Server (`/mcp`, Streamable HTTP) für Assistenten wie Claude Desktop, Claude Code, Cursor: OAuth 2.1 oder persönliche Zugriffstoken (PAT); Zugriff isoliert auf eigene Notizen |
| **Apple Kurzbefehle** | Token-geschützte API (`/api/shortcuts`) für die Kurzbefehle-App: Links, Text, Fotos und PDFs aus dem Teilen-Menü sichern, schnelle Notizen in die Tagesnotiz, neue Aufgaben und eine Automation am Morgen mit den heute fälligen Aufgaben. Siehe [docs/SHORTCUTS.de.md](docs/SHORTCUTS.de.md) |
| **Wochenrückblick** | Opt-In unter Einstellungen → Funktionen. `/review`: Inbox, überfällige Aufgaben, Projekte ohne nächsten Schritt, ruhende Bereiche, alte flüchtige und unverbundene Zettel; Erinnerung nach 7 Tagen |
| **Präsentationen** | Opt-In unter Einstellungen → Funktionen. „Präsentation starten“ im Notizmenü zeigt die Notiz als Folien im Vollbild (`---` nach einer Leerzeile beginnt eine Folie, sonst jede `#`/`##`-Überschrift; Sprechernotizen nach `Note:`), im Format, das an der Notiz gewählt ist (`presentation: 4:3`, Standard 16:9), mit Tastatur, Wischen und Presenter-Fernbedienung; „Präsentation (.pdf)“ exportiert eine Seite pro Folie. Öffentliche Links solcher Notizen lassen sich ebenfalls präsentieren |
| **Callouts** | Standardmäßig an (Einstellungen → Funktionen). Zitate wie `> [!warning] Titel` (Obsidian-Syntax) erscheinen als farbige Boxen mit Symbol je Typ; `-`/`+` nach dem Typ macht sie einklappbar (zu/offen). `/callout` fügt eine ein; öffentliche Links, PDF und Word zeigen sie genauso |
| **Variablen** | Ordner und Gruppen definieren Variablen, die Unterordner erben und überschreiben können; `{{var:name}}` zeigt in Notizen, Vorlagen, Links und Exporten immer den aktuellen Wert ([Anleitung](docs/VARIABLES.de.md)) |
| **Notiztypen** | Eigene Typen modellieren: Eigenschaften, ihre Position und ob das Frontmatter sichtbar ist; Notizen und Vorlagen nutzen sie mit `type: custom:<Name>` ([Anleitung](docs/NOTE_TYPES.de.md)) |
| **GitLab/GitHub-Notizen** | Eine Notiz zeigt ein Markdown-Dokument aus GitLab oder GitHub, immer live geladen und schreibgeschützt; die Adresse darf Variablen enthalten. Das Zugriffstoken wird am Container oder in der Verwaltung gesetzt und gilt für alle ([Anleitung](docs/REMOTE_NOTES.de.md)) |
| **Vorlagen** | Eigene Vorlagen unter Einstellungen → Vorlagen verwalten (`{{title}}`, `{{date}}`, `{{zid}}`), mit Standard-Zielordner und verschlüsselter Synchronisation |
| **Medien** | Bilder und PDFs per Einfügen/Ziehen/Button; Bilder-Grid mit ```` ```gallery ```` ; PDF eingebettet; **Sprachnotizen** (Aufnahme in Quick Capture oder mit `/audio`, optionale Transkription); Anhänge auch offline; Code-Blöcke mit Syntax-Highlighting und Kopieren |
| **Offline & Sync** | IndexedDB pro Konto, Sync über Cursor + Versionen; gleichzeitige Änderungen (anderes Gerät, andere Person, nachträglich synchronisierte Offline-Bearbeitung) werden per Drei-Wege-Merge zusammengeführt – zeilenweise, im selben Absatz wortweise; nur wenn beide dieselben Wörter ändern, bleibt der lokale Text als „(Konflikt …)“-Kopie erhalten; Live-Updates per Server-Sent Events |
| **Zusammenarbeit** | Gemeinsames Bearbeiten in Echtzeit (geteilte Notizen und eigene Geräte/Tabs): Änderungen erscheinen sofort im offenen Editor, ohne dass Cursor oder Rückgängig-Verlauf springen; im Notizkopf zeigen Profilbilder mit „Live“, wer die Notiz gerade offen hat (mit Geräteanzahl); im Editor steht an der Schreibstelle der anderen ein farbiger Cursor mit kleinem Profilbild, ihre Markierung ist eingefärbt |
| **App & Design** | PWA (installierbar, Service Worker), Design „Werkbank“ in Dunkel und Hell mit wählbarer Akzentfarbe (Symbolleiste, einklappbare Ordnerleiste und Statusleiste am Desktop, Navigationsleiste am Handy); Notizlisten umschaltbar (Kacheln/Liste/Tabelle) |
| **Sicherheit** | Notizen (Pfad + Inhalt) und Anhänge AES-256-GCM-verschlüsselt auf dem Server, Origin-Prüfung, Rate-Limits, Audit-Log, gehärteter Container |
| **NAS** | Optionaler Klartext-Spiegel aller Notizen als `.md`-Dateien nach `EXPORT_DIR` (z. B. eingebundene NAS-Freigabe) |

### Noch nicht umgesetzt (Roadmap)
- Ende-zu-Ende-Verschlüsselung (Schlüssel nur im Browser) und Verschlüsselung der lokalen IndexedDB

---

## 🚀 Lokale Entwicklung

Voraussetzungen: Node.js ≥ 22.13 (für `node:sqlite`), npm ≥ 9.

```bash
npm install
npm run dev
```

- Frontend (Vite): http://localhost:5174 – leitet `/api` an den Server weiter
- Backend: http://localhost:3002
- **Dev-Login:** Auf der Anmeldeseite gibt es lokal den Button „Dev-Login“ (Benutzer `dev`, nur mit `DEV_LOGIN=1` und außerhalb von Production)
- Beim ersten Start schreibt der Server einen Einladungslink ins Log (`✉️ Erste Einladung …`). Passkeys funktionieren auf `localhost` auch ohne HTTPS
- Neu anfangen: `packages/server/data/` löschen
- **Online-Modus:** `npm run dev:online` startet dasselbe mit `KLADDE_MODE=online`
- **Testdaten:** `npm run build`, dann legt `npm run seed -- --notes 20000` einen großen Bestand mit Links und Aufgaben beim Konto `dev` an;
  `--group Team --members 50` legt ihn in eine Gruppe mit den Konten `user01`…`user50` (Passwort `kladde-test`), `--help` zeigt die Optionen

```bash
npm run build   # shared → server → client
npm run test    # Abfragesprache, Aufgaben, Notiz-/Benutzer-Store
npm run test:e2e   # Browser-Tests (Playwright; nach npm run build und einmalig npx playwright install chromium)
npm run build:demo   # Demo nur im Browser, ohne Server → packages/client/dist-demo
```

**Demo:** `npm run build:demo` baut eine Version, die komplett im Browser läuft (kein Server, keine Synchronisation: die Notizen bleiben im Browser der Besucher; Teilen, Anhänge, Verlauf und KI-Zugriff sind aus). `.github/workflows/pages.yml` veröffentlicht sie bei jedem Push auf `main` auf GitHub Pages (einmalig *Settings → Pages → Source: GitHub Actions* einstellen). `DEMO_BASE` setzt den Unterpfad (Standard `/kladde-notes/`).

---

## 🖥️ Standalone Desktop-Modus (Einzeldatei / Windows `.exe`)

Kladde lässt sich ohne Docker und ohne Benutzerverwaltung als eigenständiges Desktop-Programm bauen (**Node.js SEA** + dediziertes Microsoft Edge `--app`-Fenster, alternativ Chrome oder Systembrowser):

```bash
git clone <repo> && cd kladde
npm install
npm run build:desktop   # natives Binary für das aktuelle OS (dist/kladde bzw. dist/kladde.exe)
npm run build:exe       # Windows-Executable dist/kladde.exe (unter macOS/Linux inkl. Download von node.exe)
```

- **Kein Login / keine Benutzerverwaltung:** Ein lokaler Einzelbenutzer (`lokal`) wird beim ersten Start automatisch angelegt; Einladungen, Passkeys, Admin-Bereich und Mehrbenutzer-/Link-Freigaben sind deaktiviert.
- **Lokale Speicherung (außerhalb der `.exe`):**
  - Windows: `%LOCALAPPDATA%\Kladde\` (`kladde.sqlite`, `secret.key`, `files\`, `backups\`, `kladde.log`)
  - macOS: `~/Library/Application Support/Kladde/` · Linux: `~/.local/share/kladde/`
  - **Portabler Modus:** Existiert neben `kladde.exe` ein Ordner `kladde-data` (oder wird `--portable-data` übergeben), landen alle Daten dort statt im Benutzerprofil.
- **Updates durch Austausch der `.exe`:** Alte `kladde.exe` schließen, neue `kladde.exe` drüberkopieren und starten. Bestehende verschlüsselte Notizen bleiben erhalten; vor Schema-Migrationen wird automatisch ein SQLite-Backup unter `backups\` angelegt.
- **Optionen:** `--data-dir=<pfad>`, `--portable-data`, `--port=<nr>` (Standard `34172`), `--server-only` (nur lokaler Server ohne Browserfenster).

---

## 🐳 Betrieb mit Docker

```bash
PUBLIC_URL=https://notes.example.org docker compose up --build -d
docker logs kladde   # enthält die erste Einladung
```

Die App läuft dann auf Port `13002`. **Passkeys brauchen HTTPS** (außer auf localhost) und sind an die Domain aus `PUBLIC_URL` gebunden – betreibe die App hinter einem Reverse-Proxy (Caddy, nginx, Traefik) und setze `TRUST_PROXY=1`. Schritt für Schritt, auch fürs Heimnetz ohne öffentliche Adresse: [`docs/installation/HTTPS.de.md`](docs/installation/HTTPS.de.md). Ohne HTTPS (z. B. direkt über `http://192.168.1.10:13002` im Heimnetz) meldest du dich mit Benutzername und Passwort an.

CLI-Werkzeug (Import/Export, Suche, Anhänge, Sicherung & Verwaltung):

```bash
docker exec kladde node packages/server/dist/cli.js help
docker exec kladde node packages/server/dist/cli.js import /import/ordner Projekte --overwrite
docker exec kladde node packages/server/dist/cli.js export / /export/space --with-files
docker exec kladde node packages/server/dist/cli.js invite Anna
```

Ohne Zugriff auf den Server importierst du einen lokalen Ordner (z. B. einen Obsidian-Vault) mit der Import-CLI und einem Import-Token aus den Einstellungen: `npm run import -- <ordner> --url <Kladde-URL>`. Anleitung: [`docs/IMPORT.de.md`](docs/IMPORT.de.md).

| Variable | Bedeutung |
| --- | --- |
| `PUBLIC_URL` | Öffentliche Adresse; legt die Passkey-Domain fest und baut Einladungslinks |
| `TRUST_PROXY` | `1` hinter einem Reverse-Proxy |
| `DATA_KEY` | Schlüssel für die Verschlüsselung (`openssl rand -base64 32`). Leer = Schlüsseldatei `data/secret.key` im Volume |
| `APP_TITLE` | Name, den die App statt „Kladde“ zeigt (Browser-Tab, installierte App, Anmeldeseite, Kopfzeile, Passkey-Abfrage), höchstens 40 Zeichen |
| `LOGIN_METHODS` | Anmeldearten, die der Server anbietet: kommagetrennt `passkey`, `password`, `gitlab` (Standard: alle). Nur `gitlab` = ausschließlich „Mit GitLab anmelden“, ohne Benutzername/Passwort und ohne Passkeys ([Details](docs/GITLAB.de.md#nur-mit-gitlab-anmelden)) |
| `SIGNUP_WITHOUT_INVITE` | Anmeldearten, mit denen neue Konten **ohne Einladung** entstehen: kommagetrennt `gitlab`, `passkey`, `password` oder `all`. Leer = jedes neue Konto braucht eine Einladung. Für Passkey/Passwort erscheint dann „Neues Konto erstellen“ auf der Anmeldeseite |
| `GITLAB_URL` | GitLab-Instanz für „Mit GitLab anmelden“ (Standard `https://gitlab.com`) |
| `GITLAB_INTERNAL_URL` | Optional: Adresse, unter der der Container GitLab erreicht, falls sie von `GITLAB_URL` abweicht (z. B. `http://192.168.1.20`) |
| `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | OAuth-Anwendung aus GitLab; beide gesetzt = GitLab-Anmeldung an |
| `GITLAB_ALLOWED_GROUPS` | Nur Mitglieder dieser Gruppen (kommagetrennte Pfade, z. B. `familie,firma/team`; Untergruppen zählen mit), leer = alle |
| `GITLAB_ALLOW_SIGNUP` | Ältere Schreibweise für `SIGNUP_WITHOUT_INVITE=gitlab` (funktioniert weiter) |
| `GITLAB_LABEL` | Beschriftung des Knopfs, z. B. Name der eigenen Instanz (Standard `GitLab`) |
| `REMOTE_GITLAB_URL`, `REMOTE_GITLAB_TOKEN`, `REMOTE_GITHUB_URL`, `REMOTE_GITHUB_TOKEN` | Lesezugriff für [GitLab/GitHub-Notizen](docs/REMOTE_NOTES.de.md), gilt für alle; Tokens auch als `…_TOKEN_FILE`. `REMOTE_GITLAB_PUBLIC=1`/`REMOTE_GITHUB_PUBLIC=1`: öffentliche Projekte ohne Token |
| `REMOTE_ALLOWED_PATHS` | Gruppen oder Repositories, die Benutzer damit lesen dürfen (kommagetrennt), leer = alles, was das Token lesen darf |
| `BACKUP_KEEP` | Vorgabe für die tägliche vollständige Sicherung (Datenbank und verschlüsselte Anhänge) in `data/backups`: wie viele aufbewahrt werden (Standard 7, `0` = aus). Änderbar unter Einstellungen → Verwaltung → Sicherungen |
| `BACKUP_DIR` | Ablage der Sicherungen (Standard `data/backups`) |
| `KLADDE_MODE` | `offline` (Standard): jedes Gerät hält eine vollständige Offline-Kopie der Notizen. `online` (experimentell, für Teams, die immer online sind und sehr viele Notizen haben): Geräte halten nur eine Liste der Notizen und laden den Text einer Notiz beim Öffnen; ohne Verbindung lassen sich nur bereits geöffnete Notizen lesen. Der Server durchsucht alle Notizen, findet Rückverweise und Erwähnungen und schickt die Aufgaben aller Notizen; Datenbank-Tabellen und Ticket-Projekte laden ihre Notizen vollständig; den Graph baut der Server auf, und er führt Abfrage-Blöcke aus (je höchstens 2.000 Zeilen) |
| `TRASH_RETENTION_DAYS` | Tage, die gelöschte Notizen im Papierkorb bleiben, bevor sie endgültig gelöscht werden (Standard 30, `0` = bis zum manuellen Leeren) |
| `TRANSCRIBE_URL` | Optionale Spracherkennung für Sprachnotizen: ein OpenAI-kompatibler Transkriptions-Endpunkt, den du selbst betreibst, z. B. ein lokales Whisper (`http://whisper:8000/v1/audio/transcriptions`). Nicht gesetzt = keine Transkription; Aufnahmen gehen standardmäßig nie an einen fremden Dienst. `TRANSCRIBE_MODEL` (Standard `whisper-1`) und `TRANSCRIBE_API_KEY` sind optional |
| `OCR` | `true` schaltet die Texterkennung (OCR) für Bilder und gescannte PDF-Seiten ein, damit die Volltextsuche auch deren Text findet (Tesseract als WebAssembly, läuft auf dem Server, nichts verlässt ihn; kostet CPU, Standard aus). Der Text normaler PDFs wird immer indexiert. `OCR_LANGS` wählt die Sprachen: `deu`, `eng` oder `deu+eng` (Standard) |
| `CONFLUENCE_ALLOW_PRIVATE` | `true` erlaubt Confluence unter einer privaten Adresse (z. B. ein Data Center im Intranet). Standardmäßig erreicht die Confluence-Synchronisierung nur öffentliche https-Adressen, mit denselben Schutzmaßnahmen wie der Web-Clipper |
| `COCKPIT_GITLAB_URL` | Ein GitLab, das das Development-Cockpit mit dem persönlichen Token jedes Nutzers lesen darf, ohne gemeinsamen Token (`COCKPIT_GITLAB_INTERNAL_URL` für die Adresse, die der Server nutzt). Die GitLab-Instanzen der Remote-Notizen und das GitLab der Anmeldung stehen ebenfalls zur Wahl |
| `JIRA_ALLOW_PRIVATE` | `true` erlaubt ein Jira Data Center unter einer privaten Adresse (Intranet) im Development-Cockpit. Standardmäßig werden nur öffentliche https-Adressen erreicht |
| `METRICS_TOKEN` | Optionale Prometheus-Metriken unter `/metrics` (Anfragen und Latenzen, Sync-Pushes/-Pulls, offene Live-Verbindungen, Push-Nachrichten, Anhang-Indexierung und Transkriptionen, Größe von Datenbank und Anhängen, letzte Sicherung; keine Nutzer- oder Notizdaten). Ohne Wert aus; Prometheus schickt ihn als `Authorization: Bearer <Token>` (mindestens 16 Zeichen, z. B. `openssl rand -hex 24`) |
| `METRICS_PORT`, `METRICS_HOST` | Alternative: `/metrics` ohne Token auf einem eigenen Port für ein internes Netz (z. B. `9464`, Host Standard `127.0.0.1`; in Docker `0.0.0.0`). Diesen Port nie veröffentlichen |
| `EXPORT_DIR` | Klartext-Spiegel der Notizen (z. B. NAS), leer = aus |

**Anmelden mit GitLab** (ausführliche Anleitung für selbst gehostete Instanzen, Netzwerk, eigene Zertifikate und Fehlersuche: [`docs/GITLAB.de.md`](docs/GITLAB.de.md)):

1. In GitLab eine OAuth-Anwendung anlegen: *Benutzereinstellungen → Anwendungen* (nur für dich) bzw. *Gruppe → Einstellungen → Anwendungen* oder *Admin → Anwendungen* (eigene Instanz).
   - **Redirect-URI:** `https://notes.example.org/api/auth/gitlab/callback` (also `PUBLIC_URL` + `/api/auth/gitlab/callback`)
   - **Vertraulich:** ja · **Bereiche (Scopes):** `openid` und `profile`
2. *Anwendungs-ID* und *Geheimnis* als Variablen setzen, z. B. in einer `.env` neben `docker-compose.yml`:

   ```env
   PUBLIC_URL=https://notes.example.org
   GITLAB_URL=https://gitlab.com            # oder https://gitlab.example.org
   GITLAB_CLIENT_ID=…
   GITLAB_CLIENT_SECRET=…
   GITLAB_ALLOWED_GROUPS=familie            # optional
   ```

3. `docker compose up -d` – auf der Anmeldeseite erscheint „Mit GitLab anmelden“.

Bestehende Konten verknüpfen GitLab unter *Einstellungen → Anmelden mit GitLab*; danach reicht der GitLab-Knopf. Neue Personen registrieren sich über ihren Einladungslink mit „Mit GitLab registrieren“ (Benutzername = GitLab-Name) – oder ohne Einladung, wenn `SIGNUP_WITHOUT_INVITE` `gitlab` enthält. Gesperrte Konten bleiben gesperrt; eine Verknüpfung lässt sich nur entfernen, solange ein Passkey oder Passwort bleibt. Mit `LOGIN_METHODS=gitlab` bietet die Anmeldeseite nur noch GitLab an.

**KI-Assistenten (MCP):** Unter `PUBLIC_URL/mcp` läuft ein MCP-Server (Streamable HTTP). Clients wie claude.ai, Claude Desktop oder Claude Code melden sich per OAuth 2.1 an (dynamische Registrierung, PKCE, Zustimmung mit dem normalen Kladde-Login) oder mit einem Zugriffstoken aus Einstellungen → Funktionen → KI-Assistenten → Einstellungen (`Authorization: Bearer kld_…`). Jede Verbindung sieht nur die eigenen Notizen ihres Kontos. Der Reverse-Proxy muss dafür neben der App auch `/mcp`, `/oauth/…` und `/.well-known/oauth-…` durchreichen (Standard, wenn alles an Kladde geht); `PUBLIC_URL` sollte gesetzt sein, damit die OAuth-Adressen stimmen.

```bash
claude mcp add --transport http kladde https://notes.example.org/mcp
```

**Cockpit-Dashboards (MCP):** Mit eingeschaltetem Cockpit bekommen Assistenten `cockpit_guide`, `cockpit_sources`, `cockpit_connections` und `cockpit_templates`, um zu erkunden, was es gibt, `dashboard_list`/`dashboard_read`/`dashboard_create`/`dashboard_update`/`dashboard_delete` und `dashboard_add_widget`/`dashboard_update_widget`/`dashboard_remove_widget`, um Dashboards Kachel für Kachel zu bauen und zu ändern, `cockpit_preview`, um eine Kachel mit deinen eigenen Verbindungen auszuprobieren, und `cockpit_block` für eine Kachel in einer Notiz. Jede Änderung braucht die aktuelle `version` des Dashboards, meldet als `warnings`, was Kladde verworfen oder angepasst hat, und in Gruppen schreiben nur Eigentümer und Bearbeiter. `notify` bleibt aus, solange du es nicht verlangst.

**Zur Verschlüsselung:** Liegt der Schlüssel im selben Volume wie die Datenbank, schützt das Kopien der Datenbank und Backups (NAS, Git), nicht einen vollständig übernommenen Server. Für mehr Schutz `DATA_KEY` als Secret übergeben. Den Schlüssel unbedingt sichern – ohne ihn sind die Notizen verloren.

**Sicherungen:** Unter Einstellungen → Verwaltung → Sicherungen sehen Admins alle Sicherungen mit Datum und Größe, legen mit „Jetzt sichern“ eine an, stellen die tägliche Sicherung und die Zahl der aufbewahrten ein, laden eine Sicherung als `.tar`-Archiv herunter und stellen eine wieder her. Eine Sicherung enthält die Datenbank sowie Anhänge und Profilbilder, alles weiterhin verschlüsselt; Anhänge werden per Hardlink übernommen, tägliche Sicherungen brauchen daher wenig zusätzlichen Platz. **Der Schlüssel ist nie Teil einer Sicherung** – bewahre `DATA_KEY` bzw. `data/secret.key` getrennt auf, ohne ihn ist eine Sicherung nicht lesbar. Eine Wiederherstellung sichert zuerst den aktuellen Stand, startet dann den Server neu (die Docker-Restart-Policy startet ihn wieder) und spielt die Sicherung ein, bevor die Datenbank geöffnet wird; sie steht im Protokoll. Ein heruntergeladenes Archiv stellst du von Hand wieder her, indem du den Container stoppst, das Archiv entpackst und `kladde.sqlite`, `files/` und `avatars/` ins Daten-Volume kopierst (`kladde.sqlite-wal` und `kladde.sqlite-shm` dabei löschen).

---

## 📁 Projektstruktur

```
kladde/
├── packages/
│   ├── shared/   # Typen, Markdown-Metadaten, Aufgaben-Parser (Fälligkeit/Wiederholung), Abfragesprache
│   ├── server/   # Express + node:sqlite: Passkeys (SimpleWebAuthn), GitLab-OAuth, Sync, Freigaben, Dateien
│   └── client/   # React 18 + Vite + Tailwind + CodeMirror 6, IndexedDB-Sync, PWA
├── scripts/      # release.mjs, build-desktop.mjs, docker-entrypoint.sh
├── Dockerfile
└── docker-compose.yml
```

### Sync-Protokoll (Kurzfassung)
- `GET /api/sync?since=N` → alle eigenen und geteilten Notizen mit `seq > N`, entzogene Freigaben, neuer Cursor
- `POST /api/sync` mit `{ changes: [{ id, baseVersion, path, content, deleted }] }` → je Notiz `ok` (neue Version), `conflict` (Serverstand) oder `forbidden`
- `GET /api/events` (SSE) meldet `changed`, damit andere Geräte sofort nachladen

---

## 🤝 Mitmachen & Sicherheit

Beiträge sind willkommen, siehe [CONTRIBUTING.md](CONTRIBUTING.md) (englisch). Sicherheitslücken bitte vertraulich melden, wie in [SECURITY.md](SECURITY.md) beschrieben. Änderungen stehen im [CHANGELOG.md](CHANGELOG.md).

## 📄 Lizenz

[MIT](LICENSE) © Stefan Stumpf
