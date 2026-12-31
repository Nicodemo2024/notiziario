# Notiziario

Aggregatore di notizie da RaiNews, Google News, Samsung Newsroom, ANSA, TgCom24 (Mediaset), TgLa7,
Associated Press, Reuters, BBC News, PBS NewsHour, Bloomberg, CBS News, The Guardian,
CNN, NBC News e Fox News, più fonti scientifiche (National Institutes of Health,
National Academy of Sciences, Science/AAAS, JSTOR Daily, PubMed, National Geographic Italia,
Astronomia.com, AstroNews), con temi
(politica, scienza, fisica, natura, tecnologia…), filtro nazionale/internazionale,
storie in comune tra RaiNews e Google News e temi personali.

## Versione web

Pubblicata su GitHub Pages e aggiornata ogni 30 minuti da GitHub Actions
(`.github/workflows/pages.yml`). Mostra titolo, testata, data e link
all'articolo originale. I temi personali e le fonti nascoste restano salvati
nel browser di chi visita il sito.

## Versione sul computer

Richiede Python 3.9 o successivo, senza altre installazioni.

    python server.py

oppure doppio clic su `Avvia-Notiziario.cmd`. Si apre `http://127.0.0.1:8765/`.
Qui si possono aggiungere nuovi siti (il feed RSS viene trovato da solo) e creare
temi personali: tutto viene salvato in `config.json`. Se carichi `config.json` nel
repository, le sue fonti e i suoi temi compaiono anche nella versione web, per tutti i
visitatori (che possono comunque crearne di propri, salvati nel loro browser).

AP, Reuters e CNN non offrono più feed RSS pubblici funzionanti: i loro articoli
arrivano da Google News, limitati ai rispettivi siti. Lo stesso vale per NIH, National
Academy of Sciences, Science (AAAS), PubMed e National Geographic Italia, che bloccano
le richieste automatiche o non hanno feed, e per TgLa7, il cui feed RSS è fermo dal 2025. PubMed porta gli articoli di ricerca appena
indicizzati, non notizie divulgative. AstroNews raccoglie a sua volta articoli di altre
testate: accanto al titolo compare la testata originale.

## Aggiungere fonti alla versione web

Modifica `fonti.json` (anche direttamente su GitHub). Ogni fonte ha almeno nome
e indirizzo del feed RSS; `scope` (nazionale / internazionale) e `theme`
(politica, scienza, fisica, natura, tecnologia, economia, salute, cultura,
sport, cronaca) sono facoltativi:

    [
      {"name": "ANSA", "url": "https://www.ansa.it/sito/ansait_rss.xml", "scope": "nazionale"},
      {"name": "Le Scienze", "url": "https://www.lescienze.it/rss/all/rss2.0.xml", "theme": "scienza"}
    ]

Al push successivo (o entro 30 minuti) il sito si aggiorna con le nuove fonti.

Le notizie appartengono alle rispettive testate: il sito pubblico mostra titoli, riassunti e foto come li forniscono i loro feed, con il link all'articolo originale.

## Notizie in inglese

I titoli e i riassunti delle fonti in inglese (AP, Reuters, BBC, PBS, Bloomberg, CBS, Guardian, CNN, NBC, Fox News, NIH, National Academy of Sciences, Science, JSTOR Daily, PubMed e Samsung globale) vengono tradotti in italiano con Google Traduttore. Aprendo un titolo, l'articolo si apre già tradotto; accanto c'è il link "Originale in inglese". Le traduzioni sono salvate in `traduzioni.json`, che non va pubblicato. Per aggiungere una fonte in un'altra lingua, metti `"lang": "en"` (o il codice della lingua) nella fonte dentro `config.json` o `fonti.json`. Per disattivare la traduzione: variabile d'ambiente `NEWS_TRANSLATE=0`.

## Notizie salvate

Il segnalibro in alto a destra di ogni notizia la mette da parte per leggerla più tardi. In **Notizie salvate** la raccolta si riordina per famiglia, tema, tag o data: ogni notizia può stare in una famiglia (le crei tu, con nome e colore), avere più tag ed essere segnata come letta.

La raccolta è personale e non viene pubblicata: sul sito resta nel browser (`localStorage`), sul computer nel file `salvate.json`, escluso da Git. Chi legge può collegare il proprio **OneDrive** o **Google Drive**: una copia va nel file `notiziario-salvate.json` e i dispositivi collegati allo stesso cloud restano allineati, anche se modificati senza rete. Il Notiziario vede solo quel file. **Esporta** e **Importa** fanno una copia di sicurezza a mano.

### Attivare OneDrive e Google Drive

Google e Microsoft chiedono di registrare il sito una volta sola. Il codice che danno è pubblico (non è una password) e va in `config.json`:

```json
"cloud": { "google": "….apps.googleusercontent.com", "microsoft": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" }
```

Indirizzi di ritorno da registrare in entrambi: `https://nicodemo2024.github.io/notiziario/accesso.html` e, per il computer, `http://localhost:PORTA/accesso.html` (la porta è quella con cui si apre il Notiziario).

- **Google** ([console](https://console.cloud.google.com/)): nuovo progetto, attiva *Google Drive API*, configura la schermata di consenso (utenti esterni, permesso `drive.file`, stato *In produzione*), poi crea un *ID client OAuth* di tipo *Applicazione web* con gli URI di reindirizzamento qui sopra. Il "client secret" non serve e non va pubblicato.
- **Microsoft** ([registrazione app](https://entra.microsoft.com/)): nuova registrazione per soli account personali, piattaforma *Applicazione a pagina singola* con gli URI qui sopra, permesso delegato *Microsoft Graph → Files.ReadWrite.AppFolder*. Serve una directory di Microsoft Entra.

Senza un server in mezzo l'accesso scade: dopo circa un'ora con Google, entro 24 ore con Microsoft. Le modifiche restano sul dispositivo e partono appena si ricollega.

## Notizie doppie

Le notizie identiche o copiate vengono tolte da sole: due titoli uguali (a meno di punteggiatura e maiuscole), oppure quasi uguali e usciti a meno di 2 giorni di distanza, contano come una notizia sola. Resta la versione migliore (fonte diretta invece di Google News, con foto e riassunto, la più vecchia); sotto compare "anche su …" con le altre testate. La soglia è `DUP_SIMILARITY` in `server.py`.

## Widget per il desktop di Windows

`desktop/Notiziario-widget.exe` è la versione per PC del widget Android: legge lo stesso `data/widget.json`, si aggiorna da solo e senza rete mostra l'ultima copia. Si crea con `powershell -ExecutionPolicy Bypass -File desktop\build.ps1`, che usa il compilatore già presente in Windows; l'exe non è nel repository.

- **Mosaico**: schede con foto, titolo e breve sommario (campo `d` di `widget.json`); quelle senza foto sono tinte col colore del tema. Le colonne seguono la larghezza. Dai tre puntini si torna all'elenco.
- **Notizia**: apre l'articolo nel browser predefinito; quelle già aperte restano in grigio.
- **Segnalibro**: apre il sito su `#/salva/<articolo>`, che mette la notizia tra le salvate di quel browser (e nel cloud, se collegato). Il sito accetta solo articoli presenti nel Notiziario.
- **Nome della sezione**, **Tutte / Italia / Mondo**: cambiano le notizie mostrate. **Apri sul sito** apre la stessa sezione nel browser.
- **Barra in fondo**: le notizie principali della prima pagina scorrono in ciclo; si fermano quando ci passi sopra col mouse e un clic apre l'articolo.
- **Tre puntini**: sempre in primo piano, mosaico o elenco, notizie scorrevoli, avvio con Windows (spento finché non lo scegli), chiusura.
- **Puntina**, in alto a destra: quando è piena il widget è fissato, cioè non si sposta e non si ridimensiona finché non la clicchi di nuovo; resta fissato anche dopo un riavvio.
- Si sposta trascinando l'intestazione e si ridimensiona dai bordi. Sta sotto i programmi aperti e si vede con Win+D.

Preferenze e ultima copia sono in `%LOCALAPPDATA%\Notiziario\widget`.

## Widget Android

La cartella `android/` contiene una piccola app con un widget per la schermata Home: mostra in un mosaico di foto, titoli e sintesi le notizie di `data/widget.json`, che il sito pubblica a ogni aggiornamento (prima pagina, temi e temi del sito, 30 notizie per sezione). GitHub Actions la compila (`.github/workflows/android.yml`) quando cambia qualcosa in `android/` e la pubblica nella release `widget`; nel sito, menu **Widget Android**, c'è il link per scaricarla e la guida all'installazione.

L'app è firmata con una chiave salvata nei segreti del repository (`ANDROID_KEYSTORE`, `ANDROID_KEYSTORE_PASSWORD`); la copia locale è in `android-firma/`, che non va pubblicata. Senza la stessa chiave il telefono non accetta gli aggiornamenti.
