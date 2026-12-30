#!/usr/bin/env python3
"""Aggregatore di notizie: server locale.

Scarica i feed RSS/Atom delle fonti configurate, classifica le notizie per tema
e per ambito (nazionale / internazionale), individua le storie riportate da più
fonti principali e serve l'interfaccia web.

Usa solo la libreria standard di Python 3.9+.  Avvio:  python server.py
"""
import hashlib
import html
import json
import os
import re
import secrets
import sys
import threading
import time
import unicodedata
import webbrowser
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, urlencode, urljoin, urlparse
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(BASE, "web")
CONFIG_PATH = os.path.join(BASE, "config.json")       # stato personale (non pubblicato)
EXTRA_SOURCES_PATH = os.path.join(BASE, "fonti.json")  # fonti aggiuntive condivise (pubblicate)
SAVED_PATH = os.path.join(BASE, "salvate.json")        # notizie salvate per dopo: personali, mai pubblicate
PORT = int(os.environ.get("NEWS_PORT", "8765"))
CACHE_TTL = 600            # secondi prima di riscaricare i feed
MAX_AGE_DAYS = 10          # notizie più vecchie vengono scartate
MAX_PER_FEED = 60
CLUSTER_WINDOW_H = 48      # finestra per le "notizie in comune"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

# --------------------------------------------------------------------------
# Fonti iniziali
# --------------------------------------------------------------------------
GN = "hl=it&gl=IT&ceid=IT:it"


def gn_topic(topic):
    return f"https://news.google.com/rss/headlines/section/topic/{topic}?{GN}"


def gn_search(query):
    return f"https://news.google.com/rss/search?q={quote(query + ' when:2d')}&{GN}"


def rai(section):
    return f"https://www.rainews.it/rss/{section}"


DEFAULT_SOURCES = [
    {
        "id": "rainews", "name": "RaiNews", "color": "#1F4FA3", "builtin": True,
        "core": True, "enabled": True, "scope": "auto",
        "feeds": [
            {"url": rai("tutti")},
            {"url": rai("politica"), "theme": "politica"},
            {"url": rai("esteri"), "scope": "internazionale"},
            {"url": rai("cronaca"), "theme": "cronaca"},
            {"url": rai("ambiente"), "theme": "natura"},
            {"url": rai("salute"), "theme": "salute"},
            {"url": rai("spettacolo"), "theme": "cultura"},
            {"url": rai("sport"), "theme": "sport"},
        ],
    },
    {
        "id": "google", "name": "Google News", "color": "#2E7D4F", "builtin": True,
        "core": True, "enabled": True, "scope": "auto",
        "feeds": [
            {"url": f"https://news.google.com/rss?{GN}"},
            {"url": gn_topic("NATION"), "scope": "nazionale"},
            {"url": gn_topic("WORLD"), "scope": "internazionale"},
            {"url": gn_topic("BUSINESS"), "theme": "economia"},
            {"url": gn_topic("TECHNOLOGY"), "theme": "tecnologia"},
            {"url": gn_topic("SCIENCE"), "theme": "scienza", "strict": True},
            {"url": gn_topic("HEALTH"), "theme": "salute"},
            {"url": gn_topic("SPORTS"), "theme": "sport"},
            {"url": gn_topic("ENTERTAINMENT"), "theme": "cultura"},
            {"url": gn_search('"fisica" OR quantistica OR CERN OR astrofisica OR "fisici"'),
             "theme": "fisica", "strict": True},
            {"url": gn_search("biodiversità OR clima OR natura OR animali OR ambiente"),
             "theme": "natura", "strict": True},
        ],
    },
    {
        "id": "samsung", "name": "Samsung Newsroom", "color": "#1428A0", "builtin": True,
        "core": False, "enabled": True, "scope": "auto",
        "feeds": [
            {"url": "https://news.samsung.com/it/feed", "theme": "tecnologia",
             "scope": "nazionale"},
            {"url": "https://news.samsung.com/global/feed", "theme": "tecnologia",
             "scope": "internazionale", "lang": "en"},
        ],
    },
]

# --------------------------------------------------------------------------
# Temi.  Parole chiave:  "stem"   = parola che inizia per stem
#                        "parola!" = parola esatta
#                        "^Sigla" = parola esatta, maiuscole rispettate
# --------------------------------------------------------------------------
THEMES = [
    {"id": "politica", "name": "Politica", "color": "#B42318", "kw": [
        "politic", "governo", "parlament", "senato", "senator", "camera dei deputati",
        "deputat", "ministr", "elezion", "elettoral", "partito", "partiti!", "premier",
        "mattarella", "quirinale", "palazzo chigi", "meloni", "schlein", "salvini",
        "tajani", "conte!", "renzi", "calenda", "opposizion", "maggioranza",
        "legge di bilancio", "manovra", "decreto", "referendum", "casa bianca",
        "cremlino", "trump", "putin", "zelensky", "macron", "merz", "diplomazi",
        "ambasciat", "commissione europea", "von der leyen", "nato!", "onu!",
        "sindaco", "sindaci", "regionali!", "coalizion", "riforma"]},
    {"id": "scienza", "name": "Scienza", "color": "#1D4ED8", "kw": [
        "scienz", "scientific", "ricercator", "ricerca scientifica", "studio pubblicato",
        "laborator", "biolog", "chimic", "genetic", "genoma", "dna!", "cellula!", "cellule!", "cellulari!",
        "spaziale", "spaziali", "nello spazio", "astronaut", "astronom", "telescop",
        "galassi", "pianeti!", "pianeta nano", "pianeta rosso", "esopianet", "asteroid", "cometa", "nasa!", "esa!", "^ASI", "cnr!",
        "paleontolog", "fossil", "archeolog", "neuroscienz", "cervello", "evoluzion",
        "nobel", "matematic", "luna!", "marte!", "satellit", "esperiment"]},
    {"id": "fisica", "name": "Fisica", "color": "#6D28D9", "kw": [
        "fisica!", "fisici!", "fisico teorico", "astrofisic", "quantist", "quantum",
        "particell", "cern!", "bosone", "neutrin", "fusione nucleare", "relativit",
        "gravitazional", "buco nero", "buchi neri", "materia oscura", "energia oscura",
        "acceleratore", "superconduttor", "fotone", "fotoni", "atomi!", "atomic",
        "infn!", "big bang", "antimateria", "plasma", "laser"],
        "exclude": ["attivita fisica", "esercizio fisico", "prestanza fisica",
                    "condizione fisica", "forma fisica", "violenza fisica", "sim fisica",
                    "edizione fisica", "salute fisica", "sicurezza fisica", "negozi fisici",
                    "oggetti fisici", "copia fisica", "copie fisiche", "artificiale fisica",
                    "tornare fisica", "punti vendita fisici", "post-quantistic",
                    "post quantistic", "quantum-resistant", "attivita fisiche",
                    "sicurezza quantistic", "minaccia quantistic", "resistenza quantistic",
                    "prova di quantistic", "crittografia quantistic", "tattici nucleari",
                    "album e fisici", "digitali e fisici", "fisici e digitali"]},
    {"id": "natura", "name": "Natura e ambiente", "color": "#15803D", "kw": [
        "natura", "naturalist", "ambient", "clima", "climatic", "riscaldamento globale",
        "co2!", "emission", "animal", "specie", "biodivers", "foresta", "foreste!", "bosc",
        "ocean", "ghiacciai", "terremot", "sism", "alluvion", "maltempo", "meteo",
        "incendi", "parco nazionale", "fauna", "flora", "orso", "orsi!", "lupo", "lupi!",
        "uccell", "balen", "delfin", "inquinament", "rinnovabil", "siccita", "vulcan",
        "etna", "cop30", "cop31", "ecosistem", "estinzion", "piogge", "neve!", "valanga"]},
    {"id": "tecnologia", "name": "Tecnologia", "color": "#0E7490", "kw": [
        "tecnolog", "intelligenza artificiale", "^IA", "^AI", "chatgpt", "openai",
        "anthropic", "gemini", "smartphone", "samsung", "galaxy", "apple", "iphone",
        "google", "microsoft", "nvidia", "chip!", "chip ", "semicondutt", "software",
        "app!", "internet", "cyber", "hacker", "robot", "digital", "startup",
        "computer", "5g!", "social network", "tiktok", "instagram", "whatsapp",
        "elon musk", "tesla", "dati personali", "algoritm", "videogioc", "console"]},
    {"id": "economia", "name": "Economia", "color": "#A16207", "kw": [
        "econom", "pil!", "borsa", "borse!", "mercat", "inflazion", "bce!", "tassi",
        "spread", "aziend", "industri", "occupazion", "disoccupazion", "sindacat",
        "sciopero", "banca", "banche", "bancari", "finanz", "euro!", "export", "dazi",
        "fisco", "fiscal", "tasse", "pension", "impres", "fatturato", "vendite",
        "investiment", "istat", "bonus", "prezzi", "bollette", "stipend", "salari"]},
    {"id": "salute", "name": "Salute", "color": "#BE185D", "kw": [
        "salute", "sanit", "medic", "ospedal", "malatt", "vaccin", "virus", "tumor",
        "cancro", "farmac", "influenza", "pazient", "^OMS", "terapi", "diabete",
        "infarto", "epidemi", "pandemi", "alzheimer", "pronto soccorso", "dieta"]},
    {"id": "cultura", "name": "Cultura e spettacolo", "color": "#C2410C", "kw": [
        "cultur", "cinema", "film!", "film ", "music", "festival", "sanremo", "libro",
        "libri!", "letteratur", "scrittor", "teatr", "arte!", "artist", "mostra",
        "museo", "musei", "concert", "serie tv", "televisione", "spettacol", "album",
        "cantant", "attore", "attrice", "regist", "oscar", "premio strega", "opera lirica"]},
    {"id": "sport", "name": "Sport", "color": "#65A30D", "kw": [
        "sport", "calcio", "serie a!", "champions", "europa league", "juventus", "juve!",
        "inter!", "milan!", "napoli calcio", "tennis", "sinner", "formula 1", "^F1",
        "motogp", "sci alpino", "olimpiad", "mondiali", "ciclismo", "basket", "volley",
        "partita", "gol!", "allenator", "campionato", "atleta", "atleti!", "nazionale di"]},
    {"id": "cronaca", "name": "Cronaca", "color": "#7C4A2D", "kw": [
        "cronaca", "omicid", "arrest", "polizia", "carabinier", "incidente", "vittim",
        "indagin", "indagat", "procura", "processo", "condann", "femminicid", "rapina",
        "furto", "tribunal", "uccis", "aggression", "accoltell", "spaccio", "truffa"]},
    {"id": "altro", "name": "Generale", "color": "#475569", "kw": []},
]

# Parole chiave inglesi, per le testate straniere (BBC, Guardian, CNN, Reuters…)
EN_KW = {
    "politica": ["government", "parliament", "senate", "congress", "election", "elected", "voters",
                 "president", "white house", "prime minister", "minister", "democrat", "republican",
                 "campaign", "lawmaker", "legislation", "supreme court", "diplomat", "sanction",
                 "ceasefire", "peace talks", "kremlin", "nato", "trump", "biden", "starmer",
                 "war!", "military", "troops", "missile", "airstrike", "air strike", "israel",
                 "gaza", "hamas", "hezbollah", "houthi", "ukrain", "russia", "settlers",
                 "guerra", "guerre!", "militar", "missil", "esercito", "bombardament",
                 "attacco russo", "attacchi russi", "cessate il fuoco", "tregua", "ostaggi",
                 "israel", "ucrain", "houthi"],
    "scienza": ["scien", "researcher", "study finds", "new study", "spacecraft", "astronom",
                "astronaut", "nasa!", "space station", "telescope", "galax", "planet!", "planets!",
                "biolog", "genetic", "dna!", "fossil", "archaeolog", "evolution", "neuroscien",
                "brain!", "moon!", "mars!", "asteroid", "experiment"],
    "fisica": ["physics!", "physicist", "quantum physics", "quantum mechanics", "particle",
               "black hole", "dark matter", "dark energy", "nuclear fusion", "fusion energy",
               "gravitational", "neutrino", "relativity", "cern!", "collider", "superconduct"],
    "natura": ["climate", "wildlife", "species", "environment", "forest", "ocean", "earthquake",
               "flood", "wildfire", "hurricane", "storm", "tornado", "drought", "heatwave",
               "pollution", "emissions", "biodiversity", "animal", "glacier", "volcano",
               "extinct", "conservation", "renewable", "weather"],
    "tecnologia": ["technolog", "tech!", "artificial intelligence", "^AI", "chatbot", "software",
                   "smartphone", "cyber", "hacker", "chipmaker", "semiconductor", "startup",
                   "silicon valley", "robot", "data center", "social media", "algorithm"],
    "economia": ["econom", "market", "stocks", "shares", "inflation", "interest rate",
                 "federal reserve", "^Fed", "central bank", "tariff", "trade war", "wall street",
                 "earnings", "investor", "recession", "gdp!", "jobs report", "unemployment",
                 "oil price", "bank", "bonds", "currency", "bitcoin", "crypto", "billion"],
    "salute": ["health", "medical", "hospital", "disease", "vaccine", "virus", "cancer",
               "patient", "doctor", "outbreak", "flu!", "covid", "mental health", "obesity",
               "^FDA", "^WHO", "world health organization"],
    "cultura": ["movie", "film", "music", "festival", "book!", "books!", "novel", "theatre",
                "theater", "celebrity", "actor", "actress", "singer", "album", "oscar", "grammy",
                "television", "tv series", "museum", "exhibition", "artist", "hollywood",
                "box office", "netflix"],
    "sport": ["football", "soccer", "nba!", "nfl!", "mlb!", "nhl!", "tennis", "olympic",
              "world cup", "premier league", "champions league", "championship", "coach",
              "quarterback", "grand prix", "golf", "cricket", "rugby", "boxing", "athlete",
              "tournament", "playoff"],
    "cronaca": ["police", "shooting", "shot dead", "murder", "arrested", "killed", "stabbing",
                "court", "on trial", "sentenced", "convicted", "charged", "crime", "suspect",
                "prosecutor", "investigation", "fire!", "crash"],
}
for _t in THEMES:
    _t["kw"] = _t["kw"] + EN_KW.get(_t["id"], [])

SCOPE_KW = {
    "internazionale": [
        "esteri", "mondo!", "mondial", "internazional", "^USA", "^Usa", "stati uniti",
        "americano", "americani", "america!", "washington", "casa bianca", "trump",
        "biden", "russia", "russo", "russi!", "putin", "mosca", "cremlino", "ucraina",
        "ucrain", "kiev", "kyiv", "zelensky", "cina!", "cinese", "pechino", "xi jinping",
        "israele", "israelian", "gaza", "hamas", "hezbollah", "iran", "medio oriente",
        "libano", "siria", "nato!", "onu!", "francia", "parigi", "macron", "germania",
        "berlino", "merz", "regno unito", "londra", "spagna", "madrid", "giappone",
        "india!", "africa", "brasile", "europa", "europe", "bruxelles",
        "commissione europea", "^UE", "^Ue", "venezuela", "messico", "canada", "corea",
        "taiwan", "turchia", "erdogan", "egitto", "argentina", "australia", "global",
        "^ONU", "^NASA", "^ESA", "^CERN", "estero"],
    "nazionale": [
        "italia", "italian", "roma!", "romano", "milano", "napoli", "torino", "palermo",
        "firenze", "bologna", "venezia", "genova", "bari!", "cagliari", "trieste",
        "governo", "meloni", "mattarella", "quirinale", "palazzo chigi", "parlamento",
        "senato", "camera dei deputati", "regione", "regioni!", "sindaco", "carabinier",
        "procura", "inps", "istat", "serie a!", "sanremo", "lombardia", "lazio!",
        "campania", "sicilia", "sardegna", "veneto", "piemonte", "toscana", "puglia",
        "emilia", "calabria", "liguria", "abruzzo", "marche!", "friuli", "trentino",
        "schlein", "salvini", "tajani", "conte!", "renzi", "nazionale", "^Rai", "^RAI"],
}

# Categorie RaiNews -> (temi, ambito)
RAI_CATEGORIES = [
    ("politica", ["politica"], None), ("esteri", [], "internazionale"),
    ("guerre", ["politica"], "internazionale"), ("mondo", [], "internazionale"),
    ("italia", [], "nazionale"), ("economia", ["economia"], None),
    ("borse", ["economia"], None), ("industria", ["economia"], None),
    ("indici economici", ["economia"], None), ("lavoro", ["economia"], None),
    ("cronaca", ["cronaca"], None), ("criminalita", ["cronaca"], None),
    ("ambiente", ["natura"], None), ("clima", ["natura"], None),
    ("animali", ["natura"], None), ("scienza", ["scienza"], None),
    ("tecnologia", ["tecnologia"], None), ("intelligenza artificiale", ["tecnologia"], None),
    ("cybersicurezza", ["tecnologia"], None), ("spazio", ["scienza"], None),
    ("salute", ["salute"], None), ("medicina", ["salute"], None),
    ("musica", ["cultura"], None), ("televisione", ["cultura"], None),
    ("letteratura", ["cultura"], None), ("cinema", ["cultura"], None),
    ("spettacolo", ["cultura"], None), ("cultura", ["cultura"], None),
    ("arte", ["cultura"], None), ("calcio", ["sport"], None), ("serie a", ["sport"], None),
    ("mondiali", ["sport"], None), ("sport", ["sport"], None), ("sci ", ["sport"], None),
    ("tennis", ["sport"], None), ("formula 1", ["sport"], None),
]

STOPWORDS = set("""
il lo la i gli le un uno una di a da in con su per tra fra e ed o od che chi cui non
del dello della dei degli delle al allo alla ai agli alle dal dallo dalla dai dagli
dalle nel nello nella nei negli nelle sul sullo sulla sui sugli sulle col coi come
dopo prima anche piu meno ma se sono era ha hanno hai ho oggi ieri domani video foto
ecco cosa quando dove perche nuovo nuova nuovi nuove ultime ultima ultimo notizie news
live diretta oltre contro verso sua suo sue suoi loro questo questa questi queste
quello quella essere stato stata stati state ancora gia solo tutto tutta tutti tutte
ogni molto due tre anni anno giorno giorni ore mai sempre tra cosi the and for with
from about after over into what will says said dice detto parla via fino senza
lunedi martedi mercoledi giovedi venerdi sabato domenica gennaio febbraio marzo aprile
maggio giugno luglio agosto settembre ottobre novembre dicembre previsioni tempo
oroscopo
""".split())


# --------------------------------------------------------------------------
# Utilità testo
# --------------------------------------------------------------------------
def norm(text):
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    return text.lower()


TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


def clean(text):
    text = html.unescape(text or "")
    text = TAG_RE.sub(" ", text)
    text = html.unescape(text)
    return WS_RE.sub(" ", text).strip()


def compile_kw(words):
    """Restituisce una lista di (regex, case_sensitive)."""
    out = []
    for w in words:
        if w.startswith("^"):
            out.append((re.compile(r"(?<![\w])" + re.escape(w[1:]) + r"(?![\w])"), True))
        elif w.endswith("!"):
            out.append((re.compile(r"(?<![a-z0-9])" + re.escape(norm(w[:-1])) + r"(?![a-z0-9])"), False))
        else:
            out.append((re.compile(r"(?<![a-z0-9])" + re.escape(norm(w))), False))
    return out


THEME_RX = {t["id"]: compile_kw(t["kw"]) for t in THEMES}
THEME_EXCLUDE = {t["id"]: [norm(x) for x in t.get("exclude", [])] for t in THEMES}
SCOPE_RX = {k: compile_kw(v) for k, v in SCOPE_KW.items()}


def count_hits(rx_list, raw, normed):
    n = 0
    for rx, cs in rx_list:
        if rx.search(raw if cs else normed):
            n += 1
    return n


def parse_date(txt):
    txt = (txt or "").strip()
    if not txt:
        return None
    try:
        d = parsedate_to_datetime(txt)
    except (TypeError, ValueError, IndexError):
        d = None
    if d is None:
        try:
            d = datetime.fromisoformat(txt.replace("Z", "+00:00"))
        except ValueError:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()


# --------------------------------------------------------------------------
# Download e parsing dei feed
# --------------------------------------------------------------------------
def fetch(url, timeout=15):
    req = Request(url, headers={
        "User-Agent": UA,
        "Accept": "application/rss+xml, application/atom+xml, application/xml, "
                  "text/xml;q=0.9, text/html;q=0.8, */*;q=0.5",
        "Accept-Language": "it-IT,it;q=0.9,en;q=0.6",
    })
    with urlopen(req, timeout=timeout) as r:
        return r.read(8_000_000), r.headers.get("Content-Type", ""), r.geturl()


def split_tag(tag):
    if not isinstance(tag, str):
        return "", ""
    if tag.startswith("{"):
        ns, _, local = tag[1:].partition("}")
        return ns, local.lower()
    return "", tag.lower()


IMG_RE = re.compile(r"<img[^>]+src=[\"']([^\"']+)[\"']", re.I)
OUTLET_RE = re.compile(r"<font[^>]*>([^<]+)</font>", re.I)


def parse_entry(el):
    d = {"title": "", "link": "", "desc": "", "content": "", "ts": None,
         "image": None, "cats": [], "outlet": None}
    for c in el:
        ns, t = split_tag(c.tag)
        txt = (c.text or "").strip()
        if "mrss" in ns or "search.yahoo.com" in ns:
            continue
        if t == "title":
            d["title"] = clean(txt)
        elif t == "link":
            href = c.get("href")
            if href:
                if c.get("rel") in (None, "alternate") and not d["link"]:
                    d["link"] = href
                elif c.get("rel") == "enclosure" and (c.get("type") or "").startswith("image"):
                    d["image"] = d["image"] or href
            elif txt:
                d["link"] = txt
        elif t == "guid" and txt.startswith("http"):
            d["guid"] = txt
        elif t in ("description", "summary"):
            d["desc"] = c.text or ""
        elif t in ("encoded", "content"):
            d["content"] = c.text or ""
        elif t in ("pubdate", "published", "date", "issued"):
            d["ts"] = d["ts"] or parse_date(txt)
        elif t == "updated":
            d["updated"] = parse_date(txt)
        elif t == "category":
            v = txt or c.get("term") or ""
            if v:
                d["cats"].append(clean(v))
        elif t == "source" and txt:
            d["outlet"] = clean(txt)
        elif t == "enclosure" and (c.get("type") or "").startswith("image"):
            d["image"] = d["image"] or c.get("url")
    # immagini media:*
    if not d["image"]:
        best = -1                # se ce ne sono di piu' misure (Guardian) prende la piu' larga
        for c in el.iter():
            ns, t = split_tag(c.tag)
            if ("mrss" in ns or "search.yahoo.com" in ns) and c.get("url"):
                medium = (c.get("medium") or "") + (c.get("type") or "")
                if t == "thumbnail" or "image" in medium or re.search(
                        r"\.(jpe?g|png|webp|gif)(\?|$)", c.get("url"), re.I):
                    width = int(c.get("width")) if (c.get("width") or "").isdigit() else 0
                    if width > best:
                        d["image"], best = c.get("url"), width
    if not d["image"]:
        m = IMG_RE.search(d["content"] or d["desc"] or "")
        if m:
            d["image"] = html.unescape(m.group(1))
    if not d["link"]:
        d["link"] = d.get("guid", "")
    d["ts"] = d["ts"] or d.get("updated")
    return d


def parse_feed(data):
    data = data.lstrip(b"\xef\xbb\xbf \t\r\n")
    if not data.startswith(b"<?xml"):
        try:
            data.decode("utf-8")
        except UnicodeDecodeError:   # feed in Latin-1/Windows-1252 senza dichiararlo (es. astronews.it)
            data = data.decode("cp1252", "replace").encode("utf-8")
    root = ET.fromstring(data)
    _, rtag = split_tag(root.tag)
    if rtag not in ("rss", "feed", "rdf"):
        raise ValueError("non è un feed RSS/Atom")
    title = ""
    for c in root.iter():
        ns, t = split_tag(c.tag)
        if t == "title":
            title = clean(c.text)
            break
    entries = []
    for el in root.iter():
        _, t = split_tag(el.tag)
        if t in ("item", "entry"):
            entries.append(parse_entry(el))
    return title, entries


HOST_SLOTS = {}
HOST_LOCK = threading.Lock()


def host_slot(url):
    """Al massimo 2 richieste contemporanee per sito, per non farsi bloccare (HTTP 429)."""
    host = urlparse(url).netloc
    with HOST_LOCK:
        if host not in HOST_SLOTS:
            HOST_SLOTS[host] = threading.Semaphore(2)
        return HOST_SLOTS[host]


def fetch_feed(job):
    src, feed = job
    err = None
    for attempt in range(4):
        try:
            with host_slot(feed["url"]):
                data, _, _ = fetch(feed["url"])
            _, entries = parse_feed(data)
            return src, feed, entries[:MAX_PER_FEED], None
        except HTTPError as e:
            err = e
            if e.code not in (429, 500, 502, 503, 504) or attempt == 3:
                break
            # 429 = troppe richieste: Google News va lasciato respirare piu' a lungo
            time.sleep((5, 15, 30)[attempt] if e.code == 429 else 3 * (attempt + 1))
        except Exception as e:  # noqa: BLE001 - un feed rotto non deve fermare gli altri
            err = e
            break
    return src, feed, [], f"{type(err).__name__}: {err}"[:200]


# --------------------------------------------------------------------------
# Classificazione
# --------------------------------------------------------------------------
def classify(item, theme_hints, scope_hints, cats, source_scope, weak_hints=()):
    raw_t, raw_s = item["title"], item["summary"]
    nt, ns = norm(raw_t), norm(raw_s + " " + " ".join(cats))

    scores = {}
    for th in THEMES:
        tid = th["id"]
        if tid == "altro":
            continue
        excl = THEME_EXCLUDE[tid]
        t_txt = nt
        s_txt = ns
        for x in excl:
            t_txt = t_txt.replace(x, " ")
            s_txt = s_txt.replace(x, " ")
        s = 2 * count_hits(THEME_RX[tid], raw_t, t_txt) + count_hits(THEME_RX[tid], raw_s, s_txt)
        if tid in theme_hints:
            s += 3
        elif tid in weak_hints:
            s += 1
        scores[tid] = s

    scope = {"nazionale": 0, "internazionale": 0}
    for h in scope_hints:
        scope[h] += 5
    if source_scope in scope:
        scope[source_scope] += 5

    ncats = [norm(c) for c in cats]
    for key, ths, sc in RAI_CATEGORIES:
        if any(key in c for c in ncats):
            for t in ths:
                scores[t] = scores.get(t, 0) + 3
            if sc:
                scope[sc] += 4

    for k in scope:
        scope[k] += 2 * count_hits(SCOPE_RX[k], raw_t, nt) + count_hits(SCOPE_RX[k], raw_s, ns)

    themes = [t for t, s in sorted(scores.items(), key=lambda kv: -kv[1]) if s >= 2][:3]
    item["themes"] = themes or ["altro"]
    item["scope"] = "internazionale" if scope["internazionale"] > scope["nazionale"] else "nazionale"


# --------------------------------------------------------------------------
# Notizie in comune tra le fonti principali
# --------------------------------------------------------------------------
TOKEN_RE = re.compile(r"[a-z0-9]+")


def tokens(title):
    return {w[:6] for w in TOKEN_RE.findall(norm(title))
            if len(w) >= 3 and w not in STOPWORDS and not w.isdigit()}


def similar(a, b, strict=False):
    inter = len(a & b)
    if inter < 2:
        return False
    ratio = inter / max(1, min(len(a), len(b)))
    if strict:
        return inter >= 3 and ratio >= 0.5
    return (inter >= 3 and ratio >= 0.34) or ratio >= 0.5


def build_clusters(items, core_ids, now):
    if len(core_ids) < 2:
        return []
    cutoff = now - CLUSTER_WINDOW_H * 3600
    recent = [i for i in items if i["source"] in core_ids and (i["ts"] or 0) >= cutoff]
    for i in recent:
        i["_tok"] = tokens(i["title"])
    anchor_id = core_ids[0]
    anchors = [i for i in recent if i["source"] == anchor_id]
    others = [i for i in recent if i["source"] != anchor_id]

    index = {}
    for a in anchors:
        for tk in a["_tok"]:
            index.setdefault(tk, []).append(a)

    groups = {}
    for o in others:
        best, best_score = None, 0.0
        seen = set()
        for tk in o["_tok"]:
            for a in index.get(tk, ()):
                if a["id"] in seen:
                    continue
                seen.add(a["id"])
                if similar(a["_tok"], o["_tok"]):
                    sc = len(a["_tok"] & o["_tok"]) / max(1, min(len(a["_tok"]), len(o["_tok"])))
                    if sc > best_score:
                        best, best_score = a, sc
        if best:
            groups.setdefault(best["id"], (best, []))[1].append(o)

    # Unisce gli articoli RaiNews quasi identici tra loro
    merged = {}
    order = sorted(groups.values(), key=lambda g: -(g[0]["ts"] or 0))
    for anchor, members in order:
        target = None
        for key, (a2, m2, extra) in merged.items():
            if similar(anchor["_tok"], a2["_tok"], strict=True):
                target = key
                break
        if target:
            merged[target][1].extend(members)
            merged[target][2].append(anchor)
        else:
            merged[anchor["id"]] = (anchor, list(members), [])

    clusters = []
    for anchor, members, extra in merged.values():
        all_items = [anchor] + extra + members
        outlets = []
        for it in all_items:
            name = it.get("outlet") or it["sourceName"]
            if name not in outlets:
                outlets.append(name)
        coverage = len(outlets) + sum(max(0, it.get("related", 0) - 1) for it in members)
        latest = max((it["ts"] or 0) for it in all_items)
        hours = max(0.0, (now - latest) / 3600)
        theme_count = {}
        for it in all_items:
            for t in it["themes"]:
                theme_count[t] = theme_count.get(t, 0) + 1
        themes = [t for t, _ in sorted(theme_count.items(), key=lambda kv: -kv[1]) if t != "altro"][:3]
        nat = sum(1 for it in all_items if it["scope"] == "nazionale")
        clusters.append({
            "id": "c" + anchor["id"],
            "lead": anchor["id"],
            "items": [it["id"] for it in all_items],
            "outlets": outlets,
            "coverage": coverage,
            "ts": latest,
            "themes": themes or ["altro"],
            "scope": "nazionale" if nat * 2 >= len(all_items) else "internazionale",
            "score": round(coverage / (1 + hours / 10), 3),
        })
    for i in recent:
        i.pop("_tok", None)
    clusters.sort(key=lambda c: (-c["score"], -c["ts"]))
    return clusters[:30]


# --------------------------------------------------------------------------
# Configurazione
# --------------------------------------------------------------------------
CFG_LOCK = threading.Lock()


def load_config():
    with CFG_LOCK:
        if os.path.exists(CONFIG_PATH):
            try:
                with open(CONFIG_PATH, encoding="utf-8") as f:
                    cfg = json.load(f)
            except (OSError, ValueError):
                cfg = {}
        else:
            cfg = {}
        cfg.setdefault("sources", [])
        cfg.setdefault("customThemes", [])
        extra = []
        if os.path.exists(EXTRA_SOURCES_PATH):
            try:
                with open(EXTRA_SOURCES_PATH, encoding="utf-8") as f:
                    extra = json.load(f)
            except (OSError, ValueError):
                extra = []
        known = {s["id"] for s in cfg["sources"]}
        for s in extra if isinstance(extra, list) else []:
            if isinstance(s, dict) and s.get("url") and s.get("name"):
                sid = s.get("id") or slug(s["name"])
                if sid not in known:
                    known.add(sid)
                    cfg["sources"].append({
                        "id": sid, "name": s["name"], "color": s.get("color", "#475569"),
                        "builtin": False, "core": False, "enabled": True,
                        "scope": s.get("scope", "auto"),
                        "feeds": [{"url": s["url"], **({"theme": s["theme"]} if s.get("theme") else {})}],
                    })
        ids = {s["id"] for s in cfg["sources"]}
        for i, s in enumerate(DEFAULT_SOURCES):
            if s["id"] not in ids:
                cfg["sources"].insert(i, json.loads(json.dumps(s)))
            else:  # aggiorna i feed delle fonti iniziali, conserva lo stato attivo
                for cur in cfg["sources"]:
                    if cur["id"] == s["id"]:
                        cur["feeds"] = json.loads(json.dumps(s["feeds"]))
        return cfg


def save_config(cfg):
    with CFG_LOCK:
        tmp = CONFIG_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
        os.replace(tmp, CONFIG_PATH)


SAVED_LOCK = threading.Lock()


def load_saved():
    """Un file illeggibile da' errore: se sembrasse vuoto, il salvataggio dopo lo cancellerebbe."""
    with SAVED_LOCK:
        if not os.path.exists(SAVED_PATH):
            return {"v": 1, "items": [], "families": []}
        with open(SAVED_PATH, encoding="utf-8") as f:
            return json.load(f)


def save_saved(doc):
    with SAVED_LOCK:
        tmp = SAVED_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)
        os.replace(tmp, SAVED_PATH)


# --------------------------------------------------------------------------
# Costruzione del notiziario
# --------------------------------------------------------------------------
CACHE = {"t": 0, "data": None}
BUILD_LOCK = threading.Lock()


# --------------------------------------------------------------------------
# Traduzione in italiano delle notizie in altre lingue
# --------------------------------------------------------------------------
TRANSLATE = os.environ.get("NEWS_TRANSLATE", "1") != "0"
TR_CACHE_PATH = os.path.join(BASE, "traduzioni.json")   # cache, non pubblicata
TR_LOCK = threading.Lock()
TR_CACHE = None
TR_URL = "https://translate.googleapis.com/translate_a/single?client=gtx&sl={sl}&tl=it&dt=t"


def tr_cache():
    global TR_CACHE
    if TR_CACHE is None:
        try:
            with open(TR_CACHE_PATH, encoding="utf-8") as f:
                TR_CACHE = json.load(f)
        except (OSError, ValueError):
            TR_CACHE = {}
    return TR_CACHE


def tr_save():
    cache = tr_cache()
    if len(cache) > 30000:   # tiene solo le traduzioni più recenti
        for k in list(cache)[: len(cache) - 30000]:
            del cache[k]
    tmp = TR_CACHE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False)
    os.replace(tmp, TR_CACHE_PATH)


class TrMismatch(Exception):
    """Il servizio ha risposto con un numero di righe diverso da quelle inviate."""


def tr_request(texts, sl):
    """Traduce una lista di testi con una sola richiesta (una riga per testo)."""
    body = urlencode({"q": "\n".join(t.replace("\n", " ") for t in texts)}).encode("utf-8")
    req = Request(TR_URL.format(sl=sl), data=body, headers={
        "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"})
    with host_slot(TR_URL):
        with urlopen(req, timeout=25) as r:
            res = json.loads(r.read().decode("utf-8"))
    out = "".join(seg[0] for seg in (res[0] or []) if seg and seg[0]).split("\n")
    if len(out) != len(texts):
        raise TrMismatch(f"{len(out)} righe tradotte invece di {len(texts)}")
    return [o.strip() for o in out]


TR_WAITS = (5, 15, 30)   # secondi di attesa prima di riprovare dopo un errore temporaneo


def tr_log(msg, warn=False):
    """Scrive nel log; su GitHub Actions gli avvisi compaiono anche nella pagina dell'esecuzione."""
    prefix = "::warning::" if warn and os.environ.get("GITHUB_ACTIONS") else ""
    print(f"{prefix}Traduzione: {msg}", flush=True)


def tr_error(e):
    txt = f"{type(e).__name__}: {e}"
    if isinstance(e, HTTPError) and e.headers and e.headers.get("Retry-After"):
        txt += f" (Retry-After: {e.headers['Retry-After']})"
    return txt[:200]


def tr_try(texts, sl, state):
    """Come tr_request, ma riprova dopo gli errori temporanei. Restituisce None se non riesce.
    Dopo due richieste fallite di seguito il servizio e' considerato bloccato e si smette:
    i testi mancanti non entrano nella cache, quindi li ritenta la prossima build."""
    for wait in TR_WAITS + (None,):
        if state["failed"] >= 2:
            return None
        try:
            out = tr_request(texts, sl)
            state["failed"] = 0
            return out
        except TrMismatch:
            raise
        except Exception as e:    # noqa: BLE001 - senza traduzione resta il testo originale
            temporary = not isinstance(e, HTTPError) or e.code in (429, 500, 502, 503, 504)
            if wait is None or not temporary:
                state["failed"] += 1
                tr_log(f"{len(texts)} testi non tradotti, {tr_error(e)}")
                return None
            tr_log(f"{tr_error(e)}; riprovo tra {wait} s")
            time.sleep(wait)


def tr_batch(batch, sl, state):
    cache = tr_cache()
    try:
        pairs = zip(batch, tr_try(batch, sl, state) or [])
    except TrMismatch as e:       # righe non allineate: uno alla volta
        tr_log(f"{e}; riprovo un testo alla volta")
        pairs = []
        for t in batch:
            try:
                pairs += zip([t], tr_try([t], sl, state) or [])
            except TrMismatch as e1:
                tr_log(f"testo saltato, {e1}")
    for src_t, dst in pairs:
        if dst:
            cache[f"{sl}|{src_t}"] = dst


def translate_items(items):
    """Aggiunge title/summary in italiano; conserva gli originali in titleOriginal/summaryOriginal."""
    foreign = [i for i in items if i.get("lang", "it") != "it"]
    if not foreign or not TRANSLATE:
        return
    cache = tr_cache()
    jobs = []
    for field in ("title", "summary"):   # prima tutti i titoli: contano di piu' se il servizio si ferma
        by_lang = {}
        for it in foreign:
            t = it[field]
            if t and f"{it['lang']}|{t}" not in cache:
                by_lang.setdefault(it["lang"], dict())[t] = None
        for sl, texts in by_lang.items():
            batch, size = [], 0
            for t in texts:
                if batch and (size + len(t) > 3500 or len(batch) >= 50):
                    jobs.append((batch, sl))
                    batch, size = [], 0
                batch.append(t)
                size += len(t) + 1
            if batch:
                jobs.append((batch, sl))
    if jobs:
        state = {"failed": 0}
        with ThreadPoolExecutor(max_workers=2) as ex:
            list(ex.map(lambda j: tr_batch(*j, state), jobs))
        with TR_LOCK:
            try:
                tr_save()
            except OSError as e:
                tr_log(f"cache non salvata, {tr_error(e)}", warn=True)
    titles = summaries = 0       # quanti sono rimasti nella lingua originale
    for it in foreign:
        t_it = cache.get(f"{it['lang']}|{it['title']}")
        if t_it:
            it["titleOriginal"] = it["title"]
            it["title"] = t_it
            it["translated"] = True
        else:
            titles += 1
        if it["summary"]:
            s_it = cache.get(f"{it['lang']}|{it['summary']}")
            if s_it:
                it["summaryOriginal"] = it["summary"]
                it["summary"] = s_it
            else:
                summaries += 1
    msg = f"{len(foreign) - titles} titoli stranieri su {len(foreign)} in italiano"
    if titles or summaries:
        msg += f"; da recuperare alla prossima build: {titles} titoli e {summaries} riassunti"
    tr_log(msg, warn=bool(titles or summaries))


def theme_search_url(keywords):
    """Ricerca Google News per le parole chiave di un tema personale (ultimi 3 giorni)."""
    terms = [f'"{k}"' if " " in k else k for k in (k.replace('"', "").strip() for k in keywords) if k][:8]
    return f"https://news.google.com/rss/search?q={quote(' OR '.join(terms) + ' when:3d')}&{GN}"


def theme_jobs(cfg, sources):
    """Un feed in più per ogni tema personale con parole chiave: cosi' il tema trova notizie
    anche quando i feed generali non ne parlano. Le notizie arrivano come Google News."""
    google = next((s for s in sources if s["id"] == "google"), None)
    if not google:
        return []
    jobs = []
    for ct in cfg.get("customThemes", []):
        kws = [k for k in ct.get("keywords", []) if isinstance(k, str) and k.strip()]
        if not kws or (ct.get("sources") and "google" not in ct["sources"]):
            continue
        jobs.append((google, {"url": theme_search_url(kws), "topic": ct["id"]}))
    return jobs


def kw_fold(s):
    return "".join(c for c in unicodedata.normalize("NFD", (s or "").lower()) if not unicodedata.combining(c))


def topic_match(item, cfg):
    """Google News trova la parola anche nel testo dell'articolo: si tiene solo se e' nel titolo."""
    ct = next((t for t in cfg.get("customThemes", []) if t["id"] == item["topic"]), None)
    txt = kw_fold(item["title"])
    return bool(ct) and any(re.search(r"(^|[^a-z0-9])" + re.escape(kw_fold(k).strip()), txt)
                            for k in ct.get("keywords", []) if isinstance(k, str) and k.strip())


DUP_SIMILARITY = 0.7          # parole del titolo in comune (indice di Jaccard) per dire "copia"
DUP_WINDOW = 2 * 86400        # le copie escono a poca distanza di tempo


def title_key(title):
    return re.sub(r"[^a-z0-9]+", " ", norm(title)).strip()


def dedupe(items):
    """Toglie le notizie identiche o copiate: stesso titolo a meno di punteggiatura e
    maiuscole, oppure titoli quasi uguali (la stessa notizia ripresa da un'altra testata).
    Resta la versione migliore: notizia generale, fonte diretta invece di Google News,
    con foto, con riassunto, la piu' vecchia (l'originale). Le altre testate finiscono
    in "also". Restituisce (notizie rimaste, {id tolto: id rimasto})."""
    def rank(it):
        return (not it.get("topic"), it["source"] != "google", bool(it.get("image")),
                bool(it.get("summary")), -(it.get("ts") or 0))

    kept, by_key, index, remap = [], {}, {}, {}
    for it in sorted(items, key=rank, reverse=True):
        key = title_key(it["title"])
        tk = tokens(it["title"])
        twin = by_key.get(key) if key else None
        if twin is None and len(tk) >= 4 and it.get("ts"):
            seen = set()
            for w in tk:
                for j in index.get(w, ()):
                    if j["id"] in seen:
                        continue
                    seen.add(j["id"])
                    jt = j["_dtok"]
                    if (len(jt) >= 4 and j.get("ts") and abs(it["ts"] - j["ts"]) <= DUP_WINDOW
                            and len(tk & jt) / len(tk | jt) >= DUP_SIMILARITY):
                        twin = j
                        break
                if twin is not None:
                    break
        if twin is not None:
            remap[it["id"]] = twin["id"]
            name = it.get("outlet") or it.get("sourceName")
            also = twin.setdefault("also", [])
            same = {title_key(n) for n in also + [twin.get("outlet") or twin.get("sourceName") or ""]}
            if name and title_key(name) not in same and len(also) < 5:
                also.append(name)
            continue
        it["_dtok"] = tk
        if key:
            by_key[key] = it
        for w in tk:
            index.setdefault(w, []).append(it)
        kept.append(it)
    for it in kept:
        it.pop("_dtok", None)
        if not it.get("also"):
            it.pop("also", None)
    kept.sort(key=lambda i: -(i["ts"] or 0))
    return kept, remap


def build_news():
    cfg = load_config()
    now = time.time()
    sources = [s for s in cfg["sources"] if s.get("enabled", True)]
    jobs = [(s, f) for s in sources for f in s["feeds"]]
    jobs += theme_jobs(cfg, sources)
    with ThreadPoolExecutor(max_workers=16) as ex:
        results = list(ex.map(fetch_feed, jobs))

    items, by_key = [], {}
    stats = {s["id"]: {"items": 0, "feeds": len(s["feeds"]), "errors": []} for s in cfg["sources"]}
    min_ts = now - MAX_AGE_DAYS * 86400

    for src, feed, entries, err in results:
        if err:
            stats[src["id"]]["errors"].append({"url": feed["url"], "error": err})
            continue
        for e in entries:
            if not e["title"] or not e["link"]:
                continue
            ts = e["ts"]
            if ts and ts < min_ts:
                continue
            if ts and ts > now + 3600:
                ts = now
            title, outlet, related, summary = e["title"], e["outlet"], 0, ""
            if src["id"] == "google" or "news.google." in feed["url"]:
                if outlet and title.endswith(" - " + outlet):
                    title = title[: -len(outlet) - 3].strip()
                related = max(1, e["desc"].lower().count("<li"))
                if not outlet:
                    m = OUTLET_RE.search(e["desc"])
                    outlet = clean(m.group(1)) if m else None
                if outlet and title.strip(" -") == outlet.strip():   # pagina senza titolo proprio
                    continue
                if outlet:
                    outlet = re.sub(r"\s*\|\s*\(\.gov\)$", "", outlet)
                if feed.get("outlet"):            # nome da mostrare al posto di quello di Google News
                    outlet = feed["outlet"]
            else:
                summary = clean(e["desc"] or e["content"])
                if summary.lower().startswith(title.lower()[:40]) and len(summary) < len(title) + 20:
                    summary = ""
                if len(summary) > 320:
                    summary = summary[:317].rsplit(" ", 1)[0] + "…"
            key = (src["id"], norm(title))
            hint_theme = feed.get("theme")
            weak = bool(feed.get("strict"))
            hint_scope = feed.get("scope")
            if key in by_key:
                it = by_key[key]
                if hint_theme:
                    it["_wth" if weak else "_th"].add(hint_theme)
                if hint_scope:
                    it["_sc"].append(hint_scope)
                it["_cats"].extend(c for c in e["cats"] if c not in it["_cats"])
                continue
            it = {
                "id": hashlib.sha1(e["link"].encode("utf-8")).hexdigest()[:12],
                "title": title, "link": e["link"], "summary": summary,
                "image": e["image"], "ts": ts,
                "date": datetime.fromtimestamp(ts, timezone.utc).isoformat() if ts else None,
                "source": src["id"], "sourceName": src["name"], "outlet": outlet,
                "related": related,
                "_th": {hint_theme} if hint_theme and not weak else set(),
                "_wth": {hint_theme} if hint_theme and weak else set(),
                "_sc": [hint_scope] if hint_scope else [],
                "_cats": list(e["cats"]),
                "_srcscope": src.get("scope", "auto"),
                "lang": feed.get("lang") or src.get("lang") or "it",
            }
            if feed.get("topic"):
                it["topic"] = feed["topic"]
                if not topic_match(it, cfg):
                    continue
            by_key[key] = it
            items.append(it)

    seen_ids = set()
    final = []
    for it in items:
        if it["id"] in seen_ids:
            continue
        seen_ids.add(it["id"])
        classify(it, it.pop("_th"), it.pop("_sc"), it["_cats"], it.pop("_srcscope"),
                 it.pop("_wth"))
        it["categories"] = it.pop("_cats")[:4]
        stats[it["source"]]["items"] += 1
        final.append(it)
    final.sort(key=lambda i: -(i["ts"] or 0))
    translate_items(final)
    by_id_source = {i["id"]: i["source"] for i in final}

    core_ids = [s["id"] for s in sources if s.get("core")]
    # le ricerche dei temi personali non contano per le storie in comune della prima pagina
    clusters = build_clusters([i for i in final if not i.get("topic")], core_ids, now)

    # Notizie identiche o copiate: ne resta una sola. Le storie in comune sono gia' calcolate
    # sull'elenco completo, qui si aggiornano solo i loro riferimenti.
    final, remap = dedupe(final)
    for old, new in remap.items():
        stats[by_id_source[old]]["items"] -= 1
    for c in clusters:
        ids = []
        for x in c["items"]:
            x = remap.get(x, x)
            if x not in ids:
                ids.append(x)
        c["items"] = ids
        c["lead"] = remap.get(c["lead"], c["lead"])

    return {
        "generated": now,
        "themes": [{"id": t["id"], "name": t["name"], "color": t["color"]} for t in THEMES],
        "coreSources": core_ids,
        "stats": stats,
        "items": final,
        "clusters": clusters,
        "duplicates": len(remap),
    }


def get_news(force=False):
    with BUILD_LOCK:
        if force or not CACHE["data"] or time.time() - CACHE["t"] > CACHE_TTL:
            CACHE["data"] = build_news()
            CACHE["t"] = time.time()
        return CACHE["data"]


def invalidate():
    CACHE["t"] = 0


# --------------------------------------------------------------------------
# Scoperta di un feed a partire da un indirizzo qualsiasi
# --------------------------------------------------------------------------
LINK_TAG_RE = re.compile(r"<link\b[^>]*>", re.I)
ATTR_RE = re.compile(r"([a-zA-Z-]+)\s*=\s*([\"'])(.*?)\2", re.S)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)


def try_feed(url):
    try:
        data, _, final = fetch(url)
        title, entries = parse_feed(data)
        if entries:
            return final if final else url, title, len(entries)
    except Exception:  # noqa: BLE001
        pass
    return None


def discover_feed(url):
    url = url.strip()
    if not re.match(r"^https?://", url, re.I):
        url = "https://" + url
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise ValueError("Indirizzo non valido: usa un indirizzo web che inizia con http:// o https://.")
    try:
        data, _, final = fetch(url)
    except Exception as e:  # noqa: BLE001
        raise ValueError(f"Il sito non risponde ({type(e).__name__}). Controlla l'indirizzo.") from e
    try:
        title, entries = parse_feed(data)
        if entries:
            return url, title, len(entries)
    except Exception:  # noqa: BLE001
        pass
    text = data.decode("utf-8", "ignore")
    page_title = ""
    m = TITLE_RE.search(text)
    if m:
        page_title = clean(m.group(1))
    candidates = []
    for tag in LINK_TAG_RE.findall(text):
        attrs = {k.lower(): v for k, _, v in ATTR_RE.findall(tag)}
        if "alternate" in attrs.get("rel", "").lower() and re.search(
                r"(rss|atom)\+xml", attrs.get("type", ""), re.I) and attrs.get("href"):
            candidates.append(urljoin(final, html.unescape(attrs["href"])))
    for path in ("feed", "rss", "rss.xml", "feed.xml", "index.xml", "atom.xml", "feed/"):
        candidates.append(urljoin(final if final.endswith("/") else final + "/", path))
        candidates.append(urljoin(final, "/" + path))
    tried = set()
    for c in candidates:
        if c in tried:
            continue
        tried.add(c)
        found = try_feed(c)
        if found:
            return found[0], found[1] or page_title, found[2]
    raise ValueError("Non ho trovato un feed RSS o Atom a questo indirizzo. "
                     "Prova a incollare direttamente l'indirizzo del feed.")


def slug(text):
    s = re.sub(r"[^a-z0-9]+", "-", norm(text)).strip("-")
    return (s or "voce")[:30]


# --------------------------------------------------------------------------
# Server HTTP
# --------------------------------------------------------------------------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=WEB, **k)

    def log_message(self, *_):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def fail(self, msg, code=400):
        self.send_json({"error": msg}, code)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            return {}

    def parts(self):
        return [p for p in urlparse(self.path).path.split("/") if p]

    # ---- GET ----
    def do_GET(self):
        p = urlparse(self.path)
        if p.path == "/api/news":
            try:
                self.send_json(get_news(force="refresh=1" in (p.query or "")))
            except Exception as e:  # noqa: BLE001
                self.fail(f"Errore nel raccogliere le notizie: {e}", 500)
            return
        if p.path == "/api/config":
            self.send_json(load_config())
            return
        if p.path == "/api/saved":
            try:
                self.send_json(load_saved())
            except (OSError, ValueError):
                self.fail("Il file salvate.json non si legge: potrebbe essere rovinato o occupato da OneDrive.", 500)
            return
        super().do_GET()

    # ---- POST ----
    def do_POST(self):
        parts = self.parts()
        data = self.body()
        if parts == ["api", "saved"]:
            if not isinstance(data.get("items"), list) or not isinstance(data.get("families"), list):
                return self.fail("Raccolta di notizie salvate non valida.")
            try:
                save_saved({k: data[k] for k in ("v", "items", "families", "gone", "goneFamilies") if k in data})
            except OSError:
                return self.fail("Non riesco a scrivere il file salvate.json. Riprova fra poco.", 500)
            return self.send_json({"ok": True})

        cfg = load_config()

        if parts == ["api", "sources"]:
            try:
                feed_url, title, n = discover_feed(data.get("url", ""))
            except ValueError as e:
                return self.fail(str(e))
            if any(f["url"] == feed_url for s in cfg["sources"] for f in s["feeds"]):
                return self.fail("Questo feed è già tra le tue fonti.")
            name = (data.get("name") or "").strip() or title or urlparse(feed_url).netloc
            feed = {"url": feed_url}
            if data.get("theme") and data["theme"] != "auto":
                feed["theme"] = data["theme"]
            scope = data.get("scope") if data.get("scope") in ("nazionale", "internazionale") else "auto"
            src = {
                "id": slug(name) + "-" + secrets.token_hex(2), "name": name[:60],
                "color": data.get("color") or "#475569", "builtin": False,
                "core": False, "enabled": True, "scope": scope, "feeds": [feed],
            }
            cfg["sources"].append(src)
            save_config(cfg)
            invalidate()
            return self.send_json({"source": src, "found": n})

        if len(parts) == 4 and parts[:2] == ["api", "sources"] and parts[3] == "toggle":
            for s in cfg["sources"]:
                if s["id"] == parts[2]:
                    s["enabled"] = not s.get("enabled", True)
                    save_config(cfg)
                    invalidate()
                    return self.send_json({"source": s})
            return self.fail("Fonte non trovata.", 404)

        if parts == ["api", "themes"]:
            name = (data.get("name") or "").strip()
            if not name:
                return self.fail("Dai un nome al tema.")
            th = {
                "id": data.get("id") or "t-" + slug(name) + "-" + secrets.token_hex(2),
                "name": name[:40],
                "color": data.get("color") or "#334155",
                "themes": [t for t in data.get("themes", []) if isinstance(t, str)],
                "keywords": [k.strip() for k in data.get("keywords", []) if isinstance(k, str) and k.strip()],
                "sources": [s for s in data.get("sources", []) if isinstance(s, str)],
                "scope": data.get("scope") if data.get("scope") in ("nazionale", "internazionale") else "tutte",
                "pinned": [],
            }
            existing = next((t for t in cfg["customThemes"] if t["id"] == th["id"]), None)
            if existing:
                th["pinned"] = existing.get("pinned", [])
                existing.update(th)
            else:
                cfg["customThemes"].append(th)
            save_config(cfg)
            invalidate()
            return self.send_json({"theme": existing or th})

        if len(parts) == 4 and parts[:2] == ["api", "themes"] and parts[3] in ("pin", "unpin"):
            th = next((t for t in cfg["customThemes"] if t["id"] == parts[2]), None)
            if not th:
                return self.fail("Tema non trovato.", 404)
            pinned = th.setdefault("pinned", [])
            if parts[3] == "pin":
                item = data.get("item") or {}
                if not item.get("id"):
                    return self.fail("Notizia non valida.")
                if not any(p["id"] == item["id"] for p in pinned):
                    keep = {k: item.get(k) for k in ("id", "title", "link", "summary", "image", "ts",
                                                     "date", "source", "sourceName", "outlet",
                                                     "themes", "scope")}
                    pinned.insert(0, keep)
            else:
                th["pinned"] = [p for p in pinned if p["id"] != data.get("id")]
            save_config(cfg)
            return self.send_json({"theme": th})

        return self.fail("Richiesta non riconosciuta.", 404)

    # ---- DELETE ----
    def do_DELETE(self):
        parts = self.parts()
        cfg = load_config()
        if len(parts) == 3 and parts[:2] == ["api", "sources"]:
            src = next((s for s in cfg["sources"] if s["id"] == parts[2]), None)
            if not src:
                return self.fail("Fonte non trovata.", 404)
            if src.get("builtin"):
                return self.fail("Le fonti iniziali si possono disattivare, non eliminare.")
            cfg["sources"] = [s for s in cfg["sources"] if s["id"] != parts[2]]
            for t in cfg["customThemes"]:
                t["sources"] = [s for s in t.get("sources", []) if s != parts[2]]
            save_config(cfg)
            invalidate()
            return self.send_json({"ok": True})
        if len(parts) == 3 and parts[:2] == ["api", "themes"]:
            cfg["customThemes"] = [t for t in cfg["customThemes"] if t["id"] != parts[2]]
            save_config(cfg)
            invalidate()
            return self.send_json({"ok": True})
        return self.fail("Richiesta non riconosciuta.", 404)


# --------------------------------------------------------------------------
# Dati per il widget Android: poche notizie per sezione, pronte da mostrare
# --------------------------------------------------------------------------
WIDGET_PER_SECTION = 30


def art_url(it):
    """Come nel sito: gli articoli in lingua straniera si aprono gia' tradotti."""
    lang = it.get("lang") or "it"
    if lang == "it" or "news.google." in it["link"]:
        return it["link"]
    return "https://translate.google.com/translate?" + urlencode({"sl": lang, "tl": "it", "u": it["link"]})


def custom_match(it, ct):
    """Stesse regole dei temi personali del sito (customItems in app.js)."""
    srcs = set(ct.get("sources") or [])
    if srcs and it["source"] not in srcs:
        return False
    if ct.get("scope") in ("nazionale", "internazionale") and it.get("scope") != ct["scope"]:
        return False
    ths = set(ct.get("themes") or [])
    kws = [kw_fold(k).strip() for k in ct.get("keywords") or [] if isinstance(k, str) and k.strip()]
    if not kws and not ths:
        return bool(srcs)
    if ths & set(it.get("themes") or []):
        return True
    txt = kw_fold(" ".join((it.get("title") or "", it.get("summary") or "", it.get("titleOriginal") or "")))
    return any(re.search(r"(^|[^a-z0-9])" + re.escape(k), txt) for k in kws)


def build_widget_data(data, themes):
    colors = {t["id"]: t.get("color") or "#475569" for t in data["themes"]}
    colors.update({t["id"]: t.get("color") or "#475569" for t in themes})

    def item(it, n=0):
        th = (it.get("themes") or ["altro"])[0]
        w = {"t": it["title"], "u": art_url(it), "o": it.get("outlet") or it.get("sourceName") or "",
             "ts": int(it.get("ts") or 0), "s": "i" if it.get("scope") == "internazionale" else "n",
             "c": colors.get(th, "#475569")}
        if it.get("image"):
            w["img"] = it["image"]
        text = " ".join((it.get("summary") or "").split())
        if text:                 # breve sommario, per il widget del PC
            w["d"] = text if len(text) <= 180 else text[:180].rsplit(" ", 1)[0].rstrip(" ,;:.") + "…"
        if n > 1:
            w["n"] = n
        return w

    general = [i for i in data["items"] if not i.get("topic")]
    by_id = {i["id"]: i for i in data["items"]}
    home, used = [], set()
    for c in data["clusters"][:12]:
        lead = by_id.get(c["lead"])
        if lead and lead["id"] not in used:
            used.add(lead["id"])
            home.append(item(lead, len(c.get("outlets") or [])))
    for it in general:
        if len(home) >= WIDGET_PER_SECTION:
            break
        if it["id"] not in used:
            used.add(it["id"])
            home.append(item(it))

    sections = [{"id": "home", "name": "Prima pagina", "color": "#1D4ED8", "items": home}]
    base = [t for t in data["themes"] if t["id"] != "altro"]
    for t in base:
        its = [i for i in general if t["id"] in (i.get("themes") or [])][:WIDGET_PER_SECTION]
        sections.append({"id": t["id"], "name": t["name"], "color": colors[t["id"]], "items": [item(i) for i in its]})
    for ct in themes:
        found = [i for i in data["items"] if custom_match(i, ct)]
        ids = {i["id"] for i in found}
        found += [p for p in ct.get("pinned") or [] if p.get("id") not in ids and p.get("title") and p.get("link")]
        found.sort(key=lambda i: -(i.get("ts") or 0))
        sections.append({"id": ct["id"], "name": ct["name"], "color": colors[ct["id"]], "custom": True,
                         "items": [item(i) for i in found[:WIDGET_PER_SECTION]]})
    for t in data["themes"]:
        if t["id"] == "altro":
            its = [i for i in general if "altro" in (i.get("themes") or [])][:WIDGET_PER_SECTION]
            sections.append({"id": "altro", "name": t["name"], "color": colors["altro"], "items": [item(i) for i in its]})
    return {"v": 1, "generated": int(data.get("generated") or time.time()), "sections": sections}


def build_static(outdir, public):
    """Genera il sito statico (per GitHub Pages): pagine + data/news.json + data/config.json.

    Con public=True vengono tolti riassunti e immagini: restano titolo, testata,
    data e link all'articolo originale.
    """
    import shutil
    data = build_news()
    if public:
        for it in data["items"]:
            it["summary"] = ""
            it["image"] = None
    cfg = load_config()
    # I temi personali di config.json diventano "temi del sito", visibili a tutti i visitatori
    shared_themes = json.loads(json.dumps(cfg.get("customThemes", [])))
    if public:
        for th in shared_themes:
            for p in th.get("pinned", []):
                p["summary"] = ""
                p["image"] = None
    out = os.path.abspath(outdir)
    shutil.copytree(WEB, out, dirs_exist_ok=True)
    # Versione nei nomi di CSS e JS: il browser non mescola mai pagina nuova e script vecchio
    version = (os.environ.get("GITHUB_SHA") or str(int(time.time())))[:10]
    index_path = os.path.join(out, "index.html")
    with open(index_path, encoding="utf-8") as f:
        page = f.read()
    page = page.replace('href="app.css"', f'href="app.css?v={version}"')
    page = page.replace('src="app.js"', f'src="app.js?v={version}"')
    with open(index_path, "w", encoding="utf-8") as f:
        f.write(page)
    os.makedirs(os.path.join(out, "data"), exist_ok=True)
    with open(os.path.join(out, "data", "news.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out, "data", "widget.json"), "w", encoding="utf-8") as f:
        json.dump(build_widget_data(data, shared_themes), f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out, "data", "config.json"), "w", encoding="utf-8") as f:
        json.dump({
            "sources": [s for s in cfg["sources"] if s.get("enabled", True)],
            "customThemes": shared_themes,
            "cloud": cfg.get("cloud") or {},   # codici pubblici delle app Google e Microsoft
            "public": public,
            "repo": os.environ.get("GITHUB_REPOSITORY", ""),
        }, f, ensure_ascii=False)
    open(os.path.join(out, ".nojekyll"), "w").close()
    total_err = sum(len(s["errors"]) for s in data["stats"].values())
    print(f"Sito statico in {out}: {len(data['items'])} notizie "
          f"({data.get('duplicates', 0)} doppioni tolti), "
          f"{len(data['clusters'])} storie in comune, {total_err} feed con errori.")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if "--build-static" in sys.argv:
        i = sys.argv.index("--build-static")
        outdir = sys.argv[i + 1] if i + 1 < len(sys.argv) else "_site"
        build_static(outdir, public="--public" in sys.argv)
        return
    if not os.path.exists(CONFIG_PATH):
        save_config(load_config())
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = f"http://127.0.0.1:{PORT}/"
    print(f"Aggregatore News attivo su {url}  (Ctrl+C per fermarlo)")
    threading.Thread(target=get_news, daemon=True).start()  # scarica subito in background
    if "--no-browser" not in sys.argv:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nChiuso.")


if __name__ == "__main__":
    main()
