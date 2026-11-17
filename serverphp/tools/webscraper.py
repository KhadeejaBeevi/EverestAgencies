"""
SHOP FINDER  -  find shops by category and get name, address, all phone /
mobile numbers and email.

For every shop that has a website, the program also opens the website and its
contact / about pages and collects every email, mobile, landline and WhatsApp
number written there. (Set CHECK_WEBSITES = False below to turn this off.)

Install once:   pip install requests beautifulsoup4

Two ways to use it:

1) Console (interactive) - run  python webscraper.py  and type, for example:
    electric shops in Kochi
    auto in Ernakulam
    how many bakeries in Thrissur
    mobile shops in Kochi with phone      (only shops that have a phone number)
    summary in Kochi                      (count of shops in every category)
    categories                            (list the categories you can ask for)
    quit

   If you leave out the city ("pharmacy"), the last city you used is reused.
   Results are printed and saved as a JSON file in the "results" folder
   next to the program.

2) Web app mode (used by serverphp/run_webscraper.php) - no questions asked,
   prints ONE JSON object on stdout:
    python webscraper.py --web --query "electric shops in Kochi"
    python webscraper.py --web --query "electric shops in Kochi" --fresh
   Without --fresh a repeated search continues from where it stopped and only
   returns NEW shops. With --fresh it starts again from zero.

Data source:
    * OpenStreetMap  - free, no key needed (default)
    * Google Places  - much better phone/address coverage, needs a key.
      The key is NOT stored in this file. Put it in either:
          - a file named  google_key.txt  next to this script (one line), or
          - the GOOGLE_API_KEY environment variable.
"""

import argparse
import contextlib
import io
import json
import math
import os
import re
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from urllib import robotparser
from urllib.parse import urljoin, urlparse

# Packages bundled next to this script (pylib/) are used when the server
# does not have requests / beautifulsoup4 installed - no pip needed on hosting.
_PYLIB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pylib")
if os.path.isdir(_PYLIB):
    sys.path.append(_PYLIB)

import requests  # noqa: E402
from bs4 import BeautifulSoup  # noqa: E402

HEADERS = {"User-Agent": "ShopFinder/2.0 (personal project)"}
BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/130.0 Safari/537.36",
    "Accept-Language": "en-IN,en;q=0.9",
}

# Visit each shop's website to collect emails and extra phone/mobile numbers.
CHECK_WEBSITES = True
MAX_EXTRA_PAGES = 3            # contact / about pages opened per website

# Time limits (seconds). Web app mode uses shorter ones - see web_main().
PAGE_TIMEOUT = 12              # one shop web page
OVERPASS_TIMEOUT = 200         # one free map server
OVERPASS_ROUNDS = 2            # times all free map servers are tried
ENRICH_WORKERS = 8             # shop websites checked at the same time

# Web app mode: the shops go straight to the page (and into your leads), so no
# result files are written. Set to True to also keep results/<search>.json files.
# (results/progress/ is always kept - it remembers which shops were already found.)
WEB_SAVE_RESULTS = False

# Sites that don't allow scraping or need a login - skipped.
SKIP_SITES = ("facebook.", "instagram.", "justdial.", "indiamart.", "google.", "wa.me",
              "whatsapp.", "linkedin.", "twitter.", "x.com", "youtube.", "sulekha.")


class GoogleKeyError(Exception):
    pass


BASE_DIR = os.path.dirname(sys.executable if getattr(sys, "frozen", False)
                           else os.path.abspath(__file__))
GOOGLE_KEY_FILE = os.path.join(BASE_DIR, "google_key.txt")


def get_google_key():
    """Google key from the GOOGLE_API_KEY environment variable, else google_key.txt. "" = OpenStreetMap only."""
    key = os.environ.get("GOOGLE_API_KEY", "").strip()
    if key:
        return key
    try:
        with open(GOOGLE_KEY_FILE, encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


# ------------------------------------------------------------------ categories
# name: (words people type, OpenStreetMap tag filters, words to look for in shop names)
CATEGORIES = {
    "Electrical":   (["electric", "electrical", "electricals", "electrician", "wiring", "lighting", "lights",
                      "light", "led", "switch", "switches", "fan", "fans", "cable", "cables"],
                     ['["shop"~"^(electrical|lighting)$"]', '["craft"="electrician"]'],
                     "electric|electricals|lighting"),
    "Electronics":  (["electronics", "electronic", "tv", "appliance", "appliances", "home appliances"],
                     ['["shop"~"^(electronics|appliance|hifi)$"]'], "electronics|appliances"),
    "Auto":         (["auto", "automobile", "automobiles", "car", "cars", "vehicle", "vehicles", "spare", "spares",
                      "spare parts", "parts", "garage", "mechanic", "workshop", "service center", "tyre", "tyres"],
                     ['["shop"~"^(car|car_parts|car_repair|tyres|auto_parts)$"]', '["amenity"="car_wash"]'],
                     "auto|automobile|motors|spares|garage|tyre"),
    "Bike / Two-wheeler": (["bike", "bikes", "motorcycle", "scooter", "two wheeler", "two-wheeler"],
                     ['["shop"~"^(motorcycle|motorcycle_repair)$"]'], "motors|bikes|scooter"),
    "Bicycle":      (["bicycle", "cycle", "cycles"], ['["shop"="bicycle"]'], "cycle"),
    "Mobile":       (["mobile", "mobiles", "phone", "phones", "cell"],
                     ['["shop"~"^(mobile_phone|telecommunication)$"]'], "mobile|mobiles"),
    "Computer":     (["computer", "computers", "laptop", "laptops", "it"],
                     ['["shop"="computer"]'], "computer|laptop|systems"),
    "Hardware":     (["hardware", "tools", "paint", "paints", "plumbing", "sanitary", "building materials", "tiles"],
                     ['["shop"~"^(hardware|doityourself|paint|trade|bathroom_furnishing|tiles)$"]'],
                     "hardware|paints|sanitary|tiles"),
    "Grocery / Supermarket": (["grocery", "groceries", "supermarket", "supermarkets", "provision", "kirana", "store"],
                     ['["shop"~"^(supermarket|convenience|grocery|general)$"]'], "supermarket|stores|provision"),
    "Vegetables / Fruits": (["vegetable", "vegetables", "fruit", "fruits"],
                     ['["shop"="greengrocer"]'], "vegetable|fruits"),
    "Meat / Fish":  (["meat", "chicken", "fish", "seafood", "butcher"],
                     ['["shop"~"^(butcher|seafood)$"]'], "chicken|meat|fish"),
    "Bakery / Sweets": (["bakery", "bakeries", "cake", "cakes", "sweets", "sweet", "confectionery"],
                     ['["shop"~"^(bakery|confectionery|pastry)$"]'], "bakery|bakers|cake|sweets"),
    "Clothes / Textiles": (["clothes", "clothing", "textile", "textiles", "dress", "dresses", "boutique",
                            "fashion", "saree", "sarees", "garments", "tailor"],
                     ['["shop"~"^(clothes|boutique|fashion|fabric|tailor)$"]'],
                     "textile|textiles|silks|fashion|boutique|garments"),
    "Footwear":     (["footwear", "shoe", "shoes", "chappal", "sandals"], ['["shop"="shoes"]'], "footwear|shoe"),
    "Jewellery":    (["jewellery", "jewelry", "jewellers", "gold", "jeweller"],
                     ['["shop"="jewelry"]'], "jewel|gold"),
    "Pharmacy / Medical": (["pharmacy", "pharmacies", "medical", "medicals", "medicine", "chemist", "drug"],
                     ['["amenity"="pharmacy"]', '["shop"~"^(chemist|medical_supply)$"]'], "medical|pharma"),
    "Optical":      (["optical", "opticals", "optician", "spectacles", "glasses"],
                     ['["shop"="optician"]'], "optical|optics"),
    "Beauty / Salon": (["beauty", "salon", "parlour", "parlor", "hair", "barber", "spa", "cosmetics"],
                     ['["shop"~"^(beauty|hairdresser|cosmetics|massage)$"]'], "salon|beauty|parlour"),
    "Furniture":    (["furniture", "furnitures", "sofa", "interior", "interiors"],
                     ['["shop"~"^(furniture|interior_decoration|bed|kitchen)$"]'], "furniture|interior"),
    "Books / Stationery": (["book", "books", "bookshop", "stationery", "stationary"],
                     ['["shop"~"^(books|stationery|copyshop)$"]'], "book|stationery"),
    "Gifts / Toys": (["gift", "gifts", "toy", "toys", "fancy"],
                     ['["shop"~"^(gift|toys|variety_store)$"]'], "gift|toys|fancy"),
    "Sports":       (["sports", "sport", "gym equipment", "fitness"], ['["shop"="sports"]'], "sports"),
    "Pet":          (["pet", "pets", "aquarium"], ['["shop"="pet"]'], "pet|aquarium"),
    "Florist":      (["florist", "flower", "flowers"], ['["shop"="florist"]'], "flower"),
    "Restaurant / Cafe": (["restaurant", "restaurants", "hotel", "hotels", "food", "cafe", "cafes",
                           "tea", "juice", "fast food"],
                     ['["amenity"~"^(restaurant|cafe|fast_food)$"]'], "restaurant|cafe|hotel"),
    "Petrol pump":  (["petrol", "petrol pump", "fuel", "diesel", "gas station"],
                     ['["amenity"="fuel"]'], "petrol|fuels"),
}

STOP_WORDS = set("""how many what which where find list show give me get all the a an of are is there
shop shops store stores outlet outlets details detail info with and near nearby around in at
please number numbers phone address addresses contact name names count""".split())

# reverse lookup: OSM shop tag -> category name (used for the summary)
TAG_TO_CAT = {}
for cat, (_, filters, _) in CATEGORIES.items():
    for f in filters:
        for v in re.findall(r"[a-z_]+", f.split("=", 1)[-1].lstrip("~")):
            TAG_TO_CAT.setdefault(v, cat)


# ------------------------------------------------------------------ phones & emails
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
PHONE_RE = re.compile(
    r"(?<![\d+])(?:"
    r"(?:\+91|0091|91)?[\s-]?0?[6-9]\d{4}[\s-]?\d{5}"               # mobile 98470 12345
    r"|(?:\+91[\s-]?\(?0?|\(?0)\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}"  # landline 0484-2345678
    r")(?!\d)")
METRO_CODES = ("011", "022", "033", "040", "044", "080", "020", "079")
BAD_EMAIL = re.compile(r"\.(png|jpe?g|gif|svg|webp|css|js)$|example\.|sentry|wixpress|"
                       r"domain\.com|yourname|email\.com|@2x", re.I)


def _request_with_deadline(method, url, total=None, **kwargs):
    """requests.request with a TOTAL time limit.

    requests' own timeout only counts silence. Busy map servers send a few
    "keep-alive" bytes every few seconds, so a request could otherwise hang
    for many minutes. The request runs in a helper thread and we stop waiting
    after `total` seconds (the helper thread is left to die on its own).
    """
    if not total:
        return requests.request(method, url, **kwargs)
    box = {}

    def run():
        try:
            box["r"] = requests.request(method, url, **kwargs)
        except BaseException as e:      # handed to the caller below
            box["e"] = e

    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(total)
    if t.is_alive():
        raise requests.exceptions.Timeout(f"no complete answer within {total:g}s")
    if "e" in box:
        raise box["e"]
    return box["r"]


def web_request(method, url, total=None, **kwargs):
    """requests.get/post for PUBLIC data (maps, shop websites).

    total: hard limit in seconds for the whole request (see above).

    Old servers (e.g. CentOS 7: Python 3.6 + OpenSSL 1.0.2) cannot verify the
    Let's Encrypt certificates most sites use and fail with SSLError. The data is
    public, so in that case the same address is tried once more over plain http.
    Never used for Google requests (they carry the API key).
    """
    try:
        return _request_with_deadline(method, url, total, **kwargs)
    except requests.exceptions.SSLError:
        if url.startswith("https://"):
            return _request_with_deadline(method, "http://" + url[len("https://"):], total, **kwargs)
        raise


def normalize_phone(raw):
    """Turn any Indian number into a clean format. Returns (number, 'mobile'/'landline') or None."""
    d = re.sub(r"\D", "", raw or "")
    if d.startswith("0091"):
        d = d[4:]
    elif d.startswith("91") and len(d) == 12:
        d = d[2:]
    if len(d) == 11 and d.startswith("0"):
        if re.match(r"\s*\(?0\d{2,4}\)?[\s-]", raw):  # "080 4123 4567" -> area code given
            cut = 3 if d[:3] in METRO_CODES else 4
            return f"{d[:cut]} {d[cut:]}", "landline"
        d = d[1:] if d[1] in "6789" else d
    if len(d) == 10 and d[0] in "6789":
        return f"+91 {d[:5]} {d[5:]}", "mobile"
    if len(d) == 10 and d[0] in "12345":           # landline without the leading 0
        d = "0" + d
    if len(d) == 11 and d.startswith("0") and d[1] in "12345":
        cut = 3 if d[:3] in METRO_CODES else 4        # 080 1234 5678 / 0484 2345678
        return f"{d[:cut]} {d[cut:]}", "landline"
    return None


def phones_from_text(text):
    found = []
    for m in PHONE_RE.findall(text):
        n = normalize_phone(m)
        if n:
            found.append(n)
    return found


def decode_cfemail(hexstr):
    """Websites behind Cloudflare hide emails - this decodes them."""
    try:
        key = int(hexstr[:2], 16)
        return "".join(chr(int(hexstr[i:i + 2], 16) ^ key) for i in range(2, len(hexstr), 2))
    except ValueError:
        return ""


def robots_ok(url):
    try:
        p = urlparse(url)
        # Fetched with a time limit (RobotFileParser.read() has none and can hang forever).
        r = web_request("GET", f"{p.scheme}://{p.netloc}/robots.txt", total=PAGE_TIMEOUT,
                        headers=BROWSER_HEADERS, timeout=PAGE_TIMEOUT)
        if r.status_code != 200:
            return True
        rp = robotparser.RobotFileParser()
        rp.parse(r.text.splitlines())
        return rp.can_fetch(BROWSER_HEADERS["User-Agent"], url)
    except Exception:
        return True


def contacts_from_page(url):
    """Return (emails, phones, contact_page_links) found on one web page."""
    r = web_request("GET", url, total=PAGE_TIMEOUT * 2, headers=BROWSER_HEADERS, timeout=PAGE_TIMEOUT)
    if r.status_code != 200 or "html" not in r.headers.get("content-type", "html"):
        return set(), [], []
    soup = BeautifulSoup(r.text, "html.parser")

    emails = set()
    phones = []
    for a in soup.find_all("a", href=True):
        h = a["href"].strip()
        if h.lower().startswith("mailto:"):
            emails.add(h[7:].split("?")[0])
        elif h.lower().startswith("tel:"):
            n = normalize_phone(h[4:])
            if n:
                phones.append(n)
        elif "wa.me/" in h or "api.whatsapp.com" in h:
            n = normalize_phone(re.sub(r".*(?:wa\.me/|phone=)", "", h).split("?")[0])
            if n:
                phones.append(n)
    for tag in soup.select("[data-cfemail]"):
        emails.add(decode_cfemail(tag["data-cfemail"]))

    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    text = soup.get_text(" ", strip=True)
    text = re.sub(r"\s*\[\s*at\s*\]\s*|\s+\(at\)\s+", "@", text, flags=re.I)
    emails.update(EMAIL_RE.findall(text))
    phones += phones_from_text(text)

    links = []
    base = urlparse(url).netloc
    for a in soup.find_all("a", href=True):
        label = (a.get_text(" ", strip=True) + " " + a["href"]).lower()
        if any(w in label for w in ("contact", "about", "reach us", "location", "branch", "store")):
            link = urljoin(url, a["href"]).split("#")[0]
            if urlparse(link).netloc == base and link not in links:
                links.append(link)

    emails = {e.strip(".").lower() for e in emails if e and not BAD_EMAIL.search(e)}
    return emails, phones, links


def check_website(shop):
    """Open the shop's website (+ contact pages) and add emails / extra numbers."""
    site = shop.get("website", "")
    if not site or any(s in site.lower() for s in SKIP_SITES):
        return shop
    if not site.startswith("http"):
        site = "http://" + site
    emails, phones = set(), []
    try:
        if not robots_ok(site):
            return shop
        e, p, links = contacts_from_page(site)
        emails |= e
        phones += p
        for link in links[:MAX_EXTRA_PAGES]:
            try:
                e, p, _ = contacts_from_page(link)
                emails |= e
                phones += p
            except requests.RequestException:
                pass
    except requests.RequestException:
        return shop
    add_contacts(shop, phones, emails)
    shop["website_checked"] = "yes"
    return shop


def add_contacts(shop, phones, emails=()):
    """Merge new numbers/emails into the shop without duplicates."""
    allp = dict.fromkeys(shop.get("_phones", []))
    for n in phones:
        allp[n] = None
    shop["_phones"] = list(allp)
    nums = [n for n, _ in shop["_phones"]]
    shop["phone"] = "; ".join(dict.fromkeys(nums))
    shop["mobile"] = "; ".join(dict.fromkeys(n for n, k in shop["_phones"] if k == "mobile"))
    shop["landline"] = "; ".join(dict.fromkeys(n for n, k in shop["_phones"] if k == "landline"))
    old = [x for x in shop.get("email", "").split("; ") if x]
    shop["email"] = "; ".join(dict.fromkeys(old + sorted(emails)))


def raw_phones(*values):
    out = []
    for v in values:
        for part in re.split(r"[;,/]", v or ""):
            n = normalize_phone(part)
            if n:
                out.append(n)
            elif len(re.sub(r"\D", "", part)) >= 8:      # unusual format - keep as it is
                out.append((part.strip(), "other"))
    return out


def enrich(shops):
    with_site = [s for s in shops if s.get("website") and
                 not any(x in s["website"].lower() for x in SKIP_SITES)]
    if not CHECK_WEBSITES or not with_site:
        return
    print(f"  Checking {len(with_site)} shop websites for emails & more numbers...")
    with ThreadPoolExecutor(max_workers=ENRICH_WORKERS) as pool:
        list(pool.map(check_website, with_site))


# ------------------------------------------------------------------ understand the question
def parse_query(text, last_city):
    """Split "electric shops in Kochi with phone" into category / city / phone_only."""
    t = text.lower().strip().rstrip("?.!")
    phone_only = bool(re.search(r"\bwith (a )?(phone|number|contact)", t))
    t = re.sub(r"\bwith (a )?(phone|number|contact)s?( numbers?)?\b", " ", t)

    city = last_city
    m = re.search(r"\b(?:in|at|near|around)\s+([a-z .,'-]+)$", t)
    if m:
        city = m.group(1).strip(" ,").title()
        t = t[:m.start()]

    words = [w for w in re.findall(r"[a-z-]+", t) if w not in STOP_WORDS]
    phrase = " ".join(words)
    return phrase, city, phone_only


def match_category(phrase):
    """Find the category that best matches what the user typed."""
    if not phrase:
        return None
    for cat, (syns, _, _) in CATEGORIES.items():          # whole phrase first
        if phrase in syns or phrase.rstrip("s") in syns:
            return cat
    for cat, (syns, _, _) in CATEGORIES.items():          # then single words
        for w in phrase.split():
            if w in syns or w.rstrip("s") in syns:
                return cat
    return None


# ------------------------------------------------------------------ OpenStreetMap
_city_cache = {}


SMALL_PLACE_RADIUS = 3000      # metres searched around small places like Kaloor
OVERPASS_SERVERS = [           # free map servers - tried in turn if one is busy
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]


def find_city(city):
    """Return how to search the place: whole boundary (big city) or radius (small area)."""
    if city in _city_cache:
        return _city_cache[city]
    q = city if "india" in city.lower() else city + ", Kerala, India"
    places = []
    for query in (q, city + ", India"):
        r = web_request("GET", "https://nominatim.openstreetmap.org/search", total=40,
                        params={"q": query, "format": "json", "limit": 5},
                        headers=HEADERS, timeout=30)
        r.raise_for_status()
        places = r.json()
        if places:
            break
    if not places:
        raise ValueError(f"Could not find the place '{city}'")

    rel = next((p for p in places if p.get("osm_type") == "relation"), None)
    p = rel or places[0]
    s, n, w, e = map(float, p["boundingbox"])
    size_km = max(n - s, e - w) * 111
    if rel and size_km >= 4:                     # real city / district boundary
        result = ("area", 3600000000 + int(rel["osm_id"]), p["display_name"])
        box = (s, n, w, e)
    else:                                        # small place -> circle around it
        radius = max(SMALL_PLACE_RADIUS, int(size_km * 500))
        result = ("around", f'{radius},{p["lat"]},{p["lon"]}',
                  f'{p["display_name"]}  (within {radius / 1000:g} km)')
        lat, lon = float(p["lat"]), float(p["lon"])
        dlat = radius / 111000
        dlon = dlat / max(math.cos(math.radians(lat)), 0.1)
        box = (lat - dlat, lat + dlat, lon - dlon, lon + dlon)
    _city_cache[city] = result
    _box_cache[city] = box
    return result


_box_cache = {}


def area_box(city):
    """(south, north, west, east) and display name of the place."""
    _, _, name = find_city(city)
    return _box_cache[city], name


def overpass(filters, city):
    kind, value, full_name = find_city(city)
    print("  Area:", full_name)
    if kind == "area":
        head, scope = f"area({value})->.a;", "(area.a)"
    else:
        head, scope = "", f"(around:{value})"
    body = " ".join(f"nwr{f}{scope};" for f in filters)
    query = f"[out:json][timeout:{max(OVERPASS_TIMEOUT - 20, 25)}];{head}({body});out center tags;"

    last_error = None
    for rnd in range(OVERPASS_ROUNDS):
        for server in OVERPASS_SERVERS:
            try:
                r = web_request("POST", server, total=OVERPASS_TIMEOUT, data={"data": query},
                                headers=HEADERS, timeout=min(OVERPASS_TIMEOUT, 30))
                if r.status_code == 200:
                    return r.json().get("elements", []), full_name
                last_error = f"{r.status_code} from {server.split('/')[2]}"
            except (requests.RequestException, ValueError) as e:
                last_error = f"{type(e).__name__} from {server.split('/')[2]}"
            print(f"  map server busy ({last_error}), trying another...")
        if rnd + 1 < OVERPASS_ROUNDS:
            time.sleep(5)
    raise requests.RequestException(
        f"All free map servers are busy right now ({last_error}). Wait a minute and try again.")


def to_shop(el, category):
    t = el.get("tags", {})
    lat = el.get("lat") or el.get("center", {}).get("lat")
    lon = el.get("lon") or el.get("center", {}).get("lon")
    address = t.get("addr:full") or ", ".join(filter(None, [
        t.get("addr:housename"), t.get("addr:housenumber"), t.get("addr:street"),
        t.get("addr:place"), t.get("addr:suburb"), t.get("addr:city"), t.get("addr:postcode")]))
    shop = {
        "name": t.get("name", ""),
        "category": category or TAG_TO_CAT.get(t.get("shop") or t.get("amenity", ""), t.get("shop", "")),
        "type": t.get("shop") or t.get("amenity") or t.get("craft", ""),
        "address": address,
        "website": t.get("website") or t.get("contact:website", ""),
        "opening_hours": t.get("opening_hours", ""),
        "map_link": f"https://www.google.com/maps?q={lat},{lon}" if lat else "",
    }
    emails = [e.strip() for k in ("email", "contact:email") for e in (t.get(k) or "").split(";") if e.strip()]
    add_contacts(shop, raw_phones(*(t.get(k) for k in (
        "phone", "contact:phone", "mobile", "contact:mobile", "contact:whatsapp"))), emails)
    return shop


NOMINATIM_POI_CLASSES = ("shop", "craft", "amenity", "office")


def nominatim_shops(category, phrase, city):
    """Backup when every free map server is busy: ask Nominatim (the place search
    service) for shops inside the area. Gives fewer shops than the map servers.
    Nominatim allows 1 request per second, so the searches are spaced out."""
    find_city(city)                                  # fills the area box
    s_, n_, w_, e_ = _box_cache[city]
    words = (CATEGORIES[category][0][:3] if category else [phrase])
    found, seen = [], set()
    for i, word in enumerate(words):
        if i:
            time.sleep(1.1)
        r = web_request("GET", "https://nominatim.openstreetmap.org/search", total=30,
                        params={"q": f"{word} shop", "format": "json", "limit": 50,
                                "viewbox": f"{w_},{n_},{e_},{s_}", "bounded": 1,
                                "extratags": 1, "addressdetails": 1},
                        headers=HEADERS, timeout=20)
        if r.status_code != 200:
            continue
        try:
            results = r.json()
        except ValueError:
            continue
        for item in results:
            if item.get("class") not in NOMINATIM_POI_CLASSES:
                continue                             # roads, areas, ... not shops
            key = (item.get("osm_type"), item.get("osm_id"))
            if key in seen:
                continue
            seen.add(key)
            tags = dict(item.get("extratags") or {})
            name = item.get("name") or (item.get("display_name") or "").split(",")[0]
            tags["name"] = name
            tags.setdefault(item.get("class"), item.get("type", ""))
            el = {"tags": tags, "lat": item.get("lat"), "lon": item.get("lon")}
            shop = to_shop(el, category)
            if not shop["address"]:
                shop["address"] = ", ".join((item.get("display_name") or "").split(", ")[1:])
            found.append(shop)
    return found


def search_osm(category, phrase, city):
    if category:
        _, filters, name_words = CATEGORIES[category]
        filters = filters + [f'["shop"]["name"~"{name_words}",i]']
    else:                                       # unknown word -> search tags and names
        w = re.escape(phrase)
        filters = [f'["shop"~"{w}",i]', f'["shop"]["name"~"{w}",i]', f'["amenity"]["name"~"{w}",i]']
    try:
        elements, full_name = overpass(filters, city)
        candidates = [to_shop(el, category) for el in elements]
    except requests.RequestException as busy:
        print("  All free map servers busy - trying the place search service instead...")
        try:
            candidates = nominatim_shops(category, phrase, city)
        except requests.RequestException:
            raise busy
        if not candidates:
            raise busy
        full_name = find_city(city)[2] + "  (backup search - fewer shops)"
    shops, seen = [], set()
    for s in candidates:
        key = (s["name"].lower(), s["address"].lower())
        if s["name"] and key not in seen:
            seen.add(key)
            shops.append(s)
    return sorted(shops, key=lambda s: s["name"].lower()), full_name


def summary_osm(city):
    elements, full_name = overpass(['["shop"]', '["amenity"~"^(pharmacy|restaurant|cafe|fast_food|fuel)$"]'], city)
    counts = Counter()
    for el in elements:
        t = el.get("tags", {})
        tag = t.get("shop") or t.get("amenity", "")
        counts[TAG_TO_CAT.get(tag, "Other (" + tag + ")" if tag else "Other")] += 1
    return counts, len(elements), full_name


# ------------------------------------------------------------------ Google Places (optional)
# Google gives max 60 shops per search (3 pages of 20).
# If a search hits 60 there are probably more shops: type "more" to get the
# next batch. Each batch searches a different part of the area, and shops you
# already got (in any earlier batch - even on another day) are never repeated.
# Progress is kept in  results/progress/  (delete that folder to start fresh).
MIN_PART_KM = 0.2          # smallest part of the area that gets searched on its own

FIELD_MASK = ("places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,"
              "places.internationalPhoneNumber,places.primaryTypeDisplayName,places.websiteUri,"
              "places.googleMapsUri,places.rating,places.userRatingCount,places.businessStatus,"
              "nextPageToken")


def google_square(text, box, key):
    """One Google search inside a rectangle: up to 3 pages = 60 shops. Returns (places, requests_used)."""
    s, n, w, e = box
    places, token, used = [], None, 0
    for page in range(3):
        body = {"textQuery": text, "pageSize": 20,
                "locationRestriction": {"rectangle": {
                    "low": {"latitude": s, "longitude": w},
                    "high": {"latitude": n, "longitude": e}}}}
        if token:
            body["pageToken"] = token
        r = requests.post("https://places.googleapis.com/v1/places:searchText", json=body,
                          timeout=30, headers={"X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELD_MASK})
        used += 1
        if r.status_code in (400, 401, 403, 429):
            add_usage(used)
            try:
                msg = r.json()["error"]["message"]
            except Exception:
                msg = r.text[:300]
            if places:                      # got some pages already - keep them
                print(f"  Google stopped answering ({r.status_code}) - keeping what was found.")
                break
            raise GoogleKeyError(f"Google said ({r.status_code}): {msg}")
        r.raise_for_status()
        data = r.json()
        places += data.get("places", [])
        token = data.get("nextPageToken")
        if not token:
            break
        time.sleep(1.5)
    return places, used


# ---- usage counter (counted on this PC) ----
def usage_file():
    return os.path.join(BASE_DIR, "google_usage.txt")


def read_usage():
    month = datetime.now().strftime("%Y-%m")
    try:
        with open(usage_file()) as f:
            m, n = f.read().split()
            return int(n) if m == month else 0
    except (OSError, ValueError):
        return 0


def add_usage(n):
    total = read_usage() + n
    try:
        with open(usage_file(), "w") as f:
            f.write(f"{datetime.now():%Y-%m} {total}")
    except OSError:
        pass
    return total


def usage_line():
    return f"Google requests used this month: {read_usage()}"


# ---- remembering what was already found ----
def progress_path(label, city):
    folder = os.path.join(BASE_DIR, "results", "progress")
    os.makedirs(folder, exist_ok=True)
    slug = re.sub(r"[^A-Za-z0-9]+", "_", f"{label}_{city}").strip("_").lower()
    return os.path.join(folder, slug + ".json")


def load_progress(label, city):
    try:
        with open(progress_path(label, city), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def save_progress(label, city, prog):
    with open(progress_path(label, city), "w", encoding="utf-8") as f:
        json.dump(prog, f)


def box_km(box):
    s, n, w, e = box
    return max(n - s, (e - w) * math.cos(math.radians((s + n) / 2))) * 111


def search_google(category, phrase, city, key, more=False, answer=None):
    """Get one batch (max 60) of shops not found before. Returns (shops, place, info).

    answer: None = ask on the console when this search was done before,
            "y"  = continue with the next batch (only new shops),
            "n"  = start again from zero.
    """
    what = phrase or category or "shops"
    label = category or phrase
    prog = load_progress(label, city)

    if prog and not more:
        if answer is None:
            print(f"  You searched this before: {len(prog['seen'])} shops already found "
                  f"in {prog['batch']} batch(es).")
            answer = input("  y = get the NEXT batch (only new shops)   n = start again from zero  [y/n]: ")
        if answer.strip().lower().startswith("n"):
            prog = None
            old_all = all_json_path(label, city)
            if os.path.exists(old_all):          # keep the old list, start a new one
                os.replace(old_all, old_all.replace("_ALL.json", "_ALL_previous.json"))
    if prog is None:
        box, place = area_box(city)
        prog = {"query": f"{what} shop", "place": place, "seen": [], "queue": [list(box)], "batch": 0}

    place = prog["place"]
    print("  Area:", place)
    if not prog["queue"]:
        return [], place, {"done": True, "batch": prog["batch"], "total": len(prog["seen"])}

    box = prog["queue"].pop(0)
    prog["batch"] += 1
    print(f"  Batch {prog['batch']}: searching a {box_km(box):.1f} km part of the area...")
    places, used = google_square(prog["query"], box, key)
    add_usage(used)

    full = len(places) >= 60
    if full and box_km(box) > MIN_PART_KM:          # probably more here -> check 4 smaller parts later
        s, n, w, e = box
        mlat, mlon = (s + n) / 2, (w + e) / 2
        prog["queue"] += [[s, mlat, w, mlon], [s, mlat, mlon, e], [mlat, n, w, mlon], [mlat, n, mlon, e]]

    seen = set(prog["seen"])
    shops, dup = [], 0
    for p in places:
        pid = p.get("id") or p.get("googleMapsUri")
        if pid in seen:
            dup += 1
            continue
        seen.add(pid)
        if p.get("businessStatus") == "CLOSED_PERMANENTLY":
            continue
        shop = {
            "name": p.get("displayName", {}).get("text", ""),
            "category": category or what,
            "type": p.get("primaryTypeDisplayName", {}).get("text", ""),
            "address": p.get("formattedAddress", ""),
            "website": p.get("websiteUri", ""),
            "rating": p.get("rating", ""),
            "reviews": p.get("userRatingCount", ""),
            "map_link": p.get("googleMapsUri", ""),
            "batch": prog["batch"],
        }
        add_contacts(shop, raw_phones(p.get("internationalPhoneNumber"), p.get("nationalPhoneNumber")))
        shops.append(shop)
    prog["seen"] = sorted(seen)
    save_progress(label, city, prog)

    print(f"  Used {used} Google requests.  {usage_line()}")
    info = {"done": False, "batch": prog["batch"], "returned": len(places), "dup": dup,
            "full": full, "parts_left": len(prog["queue"]), "total": len(seen)}
    return sorted(shops, key=lambda s: s["name"].lower()), place, info


def name_key(name):
    return re.sub(r"[^a-z0-9]", "", name.lower())


# ------------------------------------------------------------------ output
JSON_FIRST = ["name", "category", "type", "address", "phone", "mobile", "landline",
              "other_numbers", "email", "website"]


def shop_to_json(shop):
    """Clean dict for the JSON file: main fields first, internal '_' fields left out."""
    s = {k: v for k, v in shop.items() if not k.startswith("_")}
    others = [n for n, k in shop.get("_phones", []) if k == "other"]
    s["other_numbers"] = "; ".join(others)
    out = {k: s.get(k, "") for k in JSON_FIRST}
    out.update({k: v for k, v in s.items() if k not in out})
    return out


def write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def save_json(shops, label, batch=None):
    """Latest result of a search. Always the SAME file name per search
    (e.g. results/Electrical_Kochi.json) - each run replaces it, so the
    results folder does not keep growing. All batches together: *_ALL.json."""
    folder = os.path.join(BASE_DIR, "results")
    os.makedirs(folder, exist_ok=True)
    slug = re.sub(r"[^A-Za-z0-9]+", "_", label).strip("_")[:50]
    path = os.path.join(folder, f"{slug}.json")
    data = {
        "search": label,
        "created": datetime.now().isoformat(timespec="seconds"),
        "count": len(shops),
        "shops": [shop_to_json(s) for s in shops],
    }
    if batch:
        data["batch"] = batch
    write_json(path, data)
    return path


def print_shops(shops):
    for i, s in enumerate(shops, 1):
        print(f"\n{i}. {s['name']}   [{s['type'] or s['category']}]")
        print(f"   Address : {s['address'] or '-'}")
        print(f"   Mobile  : {s.get('mobile') or '-'}")
        print(f"   Landline: {s.get('landline') or '-'}")
        others = [n for n, k in s.get("_phones", []) if k == "other"]
        if others:
            print(f"   Other no: {'; '.join(others)}")
        print(f"   Email   : {s.get('email') or '-'}")
        if s.get("website"):
            print(f"   Website : {s['website']}")
        if s.get("opening_hours"):
            print(f"   Hours   : {s['opening_hours']}")
        if s.get("map_link"):
            print(f"   Map     : {s['map_link']}")


def print_categories():
    print("\nYou can ask for any of these (or just type any word, e.g. 'tiles'):")
    for cat, (syns, _, _) in CATEGORIES.items():
        print(f"  {cat:<24} e.g. {', '.join(syns[:4])}")


# ------------------------------------------------------------------ main
def all_json_path(label, city):
    folder = os.path.join(BASE_DIR, "results")
    os.makedirs(folder, exist_ok=True)
    slug = re.sub(r"[^A-Za-z0-9]+", "_", f"{label}_{city}").strip("_")
    return os.path.join(folder, f"{slug}_ALL.json")


def append_all_json(shops, label, city):
    """One file per search that grows with every batch - never any duplicates."""
    path = all_json_path(label, city)
    data = {"search": label, "city": city, "shops": []}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        pass
    have = {s.get("map_link") or (s.get("name"), s.get("address")) for s in data["shops"]}
    for s in shops:
        key = s.get("map_link") or (s.get("name"), s.get("address"))
        if key not in have:
            have.add(key)
            data["shops"].append(shop_to_json(s))
    data["count"] = len(data["shops"])
    data["updated"] = datetime.now().isoformat(timespec="seconds")
    write_json(path, data)
    return path


def handle(text, state, gkey):
    low = text.lower().strip()
    if low in ("categories", "category", "help", "list"):
        print_categories()
        return

    more = low in ("more", "next", "m")
    if more:
        if not state.get("last"):
            print("Type your search again (e.g. 'electric shops in Kaloor') - it will continue")
            print("from where you stopped, without repeating shops.")
            return
        category, phrase, city, phone_only = state["last"]
    else:
        phrase, city, phone_only = parse_query(text, state.get("city"))
        if not city:
            city = input("Which city? ").strip().title()
            if not city:
                return
        state["city"] = city

        if phrase in ("summary", "categories", "category", "count", "total", "everything"):
            print(f"\nCounting all shops in {city}... (can take up to a minute)")
            counts, total, full = summary_osm(city)
            print(f"\n{full}\nTotal: {total} shops/places on the map\n")
            for cat, n in counts.most_common(30):
                print(f"  {cat:<32} {n}")
            print("\nNow ask e.g. 'electrical in " + city + "' to see the shop details.")
            return

        category = match_category(phrase)
        if not phrase and not category:
            print("Tell me what kind of shop, e.g. 'electric shops in Kochi'. Type 'categories' for ideas.")
            return

    label = category or phrase
    print(f"\nSearching: {label}  in  {city}" + ("  (only with phone)" if phone_only else "") + " ...")

    info = None
    shops = None
    if gkey and not state.get("google_failed"):
        try:
            shops, place, info = search_google(category, phrase, city, gkey, more=more)
            state["last"] = (category, phrase, city, phone_only)
        except GoogleKeyError as e:
            print("\n  Google key did not work.", e)
            print("  -> Using the free OpenStreetMap data instead.\n")
            state["google_failed"] = True
    if shops is None:
        if more:
            print("'more' only works with Google results. The free map already gives all shops it has.")
            return
        shops, place = search_osm(category, phrase, city)

    if info and info["done"]:
        print(f"\nYou already have ALL the shops Google has for this search "
              f"({info['total']} shops in {info['batch']} batches).")
        print("To start again from zero, type the search and answer 'n'.")
        return

    enrich(shops)
    if phone_only:
        shops = [s for s in shops if s["phone"]]

    if info:
        print(f"\nBatch {info['batch']}: Google returned {info['returned']} shops -> "
              f"{len(shops)} NEW" + (f", {info['dup']} skipped (you already have them)" if info["dup"] else ""))
    if shops:
        with_phone = sum(1 for s in shops if s["phone"])
        with_email = sum(1 for s in shops if s.get("email"))
        print(f"\nFound {len(shops)} {label} shops in {place}  "
              f"({with_phone} with phone, {with_email} with email)")
        print_shops(shops)
        print("\nSaved to:", save_json(shops, f"{label}_{city}", info["batch"] if info else None))
        if info:
            print("All batches together (no duplicates):", append_all_json(shops, label, city))
    elif not info:
        print("No shops found on the free map for this area.")
        print("Tips: try a nearby bigger area ('electric shops in Kochi'), a different word")
        print("('electricals', 'hardware'), or add a Google key for far more shops.")
        return

    if info:
        print("\n" + "-" * 60)
        if info["full"]:
            print(f"!! Google hit its 60-shop limit - there are probably MORE {label} shops here.")
            print("   Type  more  to get the next batch (only new shops, no duplicates).")
        elif info["parts_left"]:
            print(f"   {info['parts_left']} more part(s) of the area still to check - type  more  to continue.")
        else:
            print(f"   That's every {label} shop Google has for this area "
                  f"({info['total']} in total over {info['batch']} batch(es)).")
        print("-" * 60)


# ------------------------------------------------------------------ web app mode
def web_search(text, fresh=False, gkey=""):
    """One search for the web app. Never asks questions. Returns a dict (sent as JSON)."""
    phrase, city, phone_only = parse_query(text, None)
    if not city:
        return {"success": False, "message": "Add a city or area, e.g. 'electric shops in Kochi'."}
    if phrase in ("summary", "categories", "category", "count", "total", "everything"):
        return {"success": False, "message": "Type a kind of shop, e.g. 'electric shops in " + city + "'."}
    category = match_category(phrase)
    if not phrase and not category:
        return {"success": False, "message": "Type a kind of shop, e.g. 'electric shops in Kochi'."}

    label = category or phrase
    info, shops, place, source, warning = None, None, "", "google", ""
    if gkey:
        try:
            shops, place, info = search_google(category, phrase, city, gkey, answer="n" if fresh else "y")
        except GoogleKeyError as e:
            warning = f"Google key did not work ({e}). Showing free OpenStreetMap data instead."
    if shops is None:
        source = "openstreetmap"
        shops, place = search_osm(category, phrase, city)

    result = {
        "success": True,
        "query": text,
        "label": label,
        "city": city,
        "place": place,
        "source": source,
        "phone_only": phone_only,
        "warning": warning,
        "done": False,
        "more_available": False,
        "batch": info["batch"] if info else None,
        "total_found": info["total"] if info else None,
        "google_requests_this_month": read_usage() if gkey else 0,
        "count": 0,
        "shops": [],
    }

    if info and info["done"]:
        result["done"] = True
        result["message"] = (f"You already have ALL the shops Google has for this search "
                             f"({info['total']} shops in {info['batch']} batches). "
                             f"Tick 'Start fresh' to search again from zero.")
        return result

    enrich(shops)
    if phone_only:
        shops = [s for s in shops if s["phone"]]

    if shops and WEB_SAVE_RESULTS:
        save_json(shops, f"{label}_{city}", info["batch"] if info else None)
        if info:
            append_all_json(shops, label, city)

    result["count"] = len(shops)
    result["shops"] = [shop_to_json(s) for s in shops]
    if info:
        result["more_available"] = bool(info["full"] or info["parts_left"])
        result["skipped_already_found"] = info["dup"]
        if not shops:
            result["message"] = (f"Batch {info['batch']}: no NEW shops "
                                 f"({info['dup']} were already found before).")
    elif not shops:
        result["message"] = ("No shops found on the free map for this area. Try a nearby bigger area "
                             "or a different word ('electricals', 'hardware').")
    return result


def self_check():
    """python webscraper.py --check : quick test of everything Shop Finder needs."""
    print("SHOP FINDER SELF-CHECK")
    print("Python      :", sys.version.split()[0], "(" + sys.executable + ")")
    try:
        import ssl
        print("SSL library :", ssl.OPENSSL_VERSION)
    except Exception as e:
        print("SSL library : PROBLEM -", e)
    try:
        import bs4
        print("Packages    : requests", requests.__version__, "| beautifulsoup4", bs4.__version__)
    except Exception as e:
        print("Packages    : PROBLEM -", e)
    key = get_google_key()
    print("Google key  :", "found (Google Places will be used)" if key else
          "NOT found -> free OpenStreetMap is used (slower). Put the key in google_key.txt")
    try:
        folder = os.path.join(BASE_DIR, "results")
        os.makedirs(folder, exist_ok=True)
        test = os.path.join(folder, ".write_test")
        with open(test, "w") as f:
            f.write("ok")
        os.remove(test)
        print("Save folder : OK (" + folder + ")")
    except OSError as e:
        print("Save folder : CANNOT WRITE -", e, "-> run: chmod 755", BASE_DIR)

    print("\nInternet access from this server (15 s limit each):")
    tests = [("Place search (OpenStreetMap Nominatim)",
              "GET", "https://nominatim.openstreetmap.org/search?q=Kochi&format=json&limit=1")]
    for server in OVERPASS_SERVERS:
        tests.append(("Free map server " + server.split("/")[2], "POST", server))
    tests += [("Google Places API", "POST", "https://places.googleapis.com/v1/places:searchText"),
              ("Normal website (example.com)", "GET", "https://example.com/")]
    for label, method, url in tests:
        t0 = time.time()
        try:
            if method == "GET":
                r = web_request("GET", url, total=15, headers=HEADERS, timeout=15)
            elif "googleapis" in url:
                r = requests.post(url, json={"textQuery": "test"}, timeout=15,
                                  headers={"X-Goog-Api-Key": key or "none", "X-Goog-FieldMask": "places.id"})
            else:
                r = web_request("POST", url, total=15, data={"data": "[out:json][timeout:10];node(1);out;"},
                                headers=HEADERS, timeout=15)
            secs = time.time() - t0
            extra = "  (via http - old SSL on this server)" if r.url.startswith("http://") else ""
            if "googleapis" in url:
                extra = ("  (key works)" if r.status_code == 200 else
                         "  (reachable, no key)" if not key else f"  (key problem: HTTP {r.status_code})")
            elif r.status_code in (429, 503, 504):
                extra += "  (server busy - try later)"
            print(f"  {'OK  ' if r.status_code < 500 else 'SLOW'} {label:<45} HTTP {r.status_code} in {secs:.1f}s{extra}")
        except requests.RequestException as e:
            print(f"  FAIL {label:<45} {type(e).__name__} after {time.time() - t0:.1f}s")
    print("\nIf every line says FAIL, the hosting blocks outgoing internet from scripts -")
    print("ask the hosting provider to allow outgoing HTTPS (port 443) for your account.")


def web_main():
    ap = argparse.ArgumentParser(description="Shop Finder - web app mode (prints JSON)")
    ap.add_argument("--web", action="store_true")
    ap.add_argument("--query", required=True, help="e.g. \"electric shops in Kochi\"")
    ap.add_argument("--fresh", action="store_true", help="start again from zero instead of continuing")
    args = ap.parse_args()

    # The web page waits for the answer, so keep every step short:
    # a search should finish (or fail with a message) in about 2-3 minutes.
    global PAGE_TIMEOUT, OVERPASS_TIMEOUT, OVERPASS_ROUNDS, MAX_EXTRA_PAGES, ENRICH_WORKERS
    ENRICH_WORKERS = 16
    PAGE_TIMEOUT = 8
    OVERPASS_TIMEOUT = 60
    OVERPASS_ROUNDS = 1
    MAX_EXTRA_PAGES = 1

    # Shop / place names can be Malayalam etc. - never crash on the Windows console encoding.
    # (Python 3.6 on Linux hosting often defaults to ASCII and has no reconfigure().)
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name)
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            try:
                setattr(sys, name, io.TextIOWrapper(stream.buffer, encoding="utf-8",
                                                    errors="replace", line_buffering=True))
            except AttributeError:
                pass

    real_stdout = sys.stdout
    # All progress messages go to stderr so stdout only holds the JSON result.
    with contextlib.redirect_stdout(sys.stderr):
        try:
            result = web_search(args.query.strip(), fresh=args.fresh, gkey=get_google_key())
        except requests.RequestException as e:
            result = {"success": False, "message": f"Network problem: {e}"}
        except Exception as e:
            result = {"success": False, "message": f"Error: {e}"}
    real_stdout.write(json.dumps(result, ensure_ascii=True))
    real_stdout.flush()


def main():
    print("=" * 60)
    print("  SHOP FINDER  -  e.g. 'electric shops in Kochi'")
    print("=" * 60)

    gkey = get_google_key()
    print("Data source:", "Google Places" if gkey else "OpenStreetMap (free)")

    if gkey:
        print(usage_line())

    print("Type 'categories' for ideas, 'summary in Kochi' for counts, 'more' for the next")
    print("batch of shops, 'quit' to exit.")

    state = {}

    while True:
        text = input("\nWhat do you want to find? ").strip()

        if text.lower() in ("", "quit", "exit", "q"):
            break

        try:
            handle(text, state, gkey)
        except requests.RequestException as e:
            print("Network problem:", e)
        except Exception as e:
            print("Error:", e)

    if getattr(sys, "frozen", False):
        input("\nPress Enter to close...")


if __name__ == "__main__":
    if "--check" in sys.argv:
        self_check()
    elif "--web" in sys.argv:
        web_main()
    else:
        main()
