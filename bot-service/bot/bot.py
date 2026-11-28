#!/home/pi/jamming_bot/.venv/bin/python
import os
import sys
import csv
import gzip
import json
import zlib
import random
import signal
import socket
import time
import asyncio
import logging
import mimetypes
import traceback
from datetime import datetime
from urllib.parse import urlparse, quote
from urllib.robotparser import RobotFileParser

import httpx
import requests
from redis import Redis
from bs4 import BeautifulSoup
from databases import Database
from tld import get_tld
import validators
import yaml
from yaml.loader import SafeLoader
from pythonosc import udp_client
import tldextract

import telemetry

config_file = "bot.yaml"

# When bot.yaml `simulate: true`, every step loads this page (see NetSpider.do_step).
SIMULATE_PAGE_URL = "https://arthew0.online/blog/2024-10_jamming_bot_v2.0/"

USER_AGENT = "JammingBot/2.1 (+https://jamming-bot.arthew0.online/)"
# Domains to never request (e.g. reported abuse from them)
BLOCKED_DOMAINS = frozenset({"canine.tools"})
ROBOTS_CACHE = {}  # origin -> (RobotFileParser, fetch_timestamp)
ROBOTS_CACHE_TTL_SEC = 86400  # 24h

MAX_PAGE_FETCH_BYTES = int(os.getenv("BOT_MAX_PAGE_BYTES", str(4 * 1024 * 1024)))

FLASK_HOST = os.getenv('FLASK_HOST', 'flask')
FLASK_PORT = os.getenv('FLASK_PORT', '5000')
STEP_URL = f"http://{FLASK_HOST}:{FLASK_PORT}/bot/step/"
EVENT_URL = f"http://{FLASK_HOST}:{FLASK_PORT}/bot/events"
SUBLINK_CHANNEL = os.getenv("SUBLINK_CHANNEL", "sublink")


def apply_step_event_urls(config: dict) -> None:
    """Use bot.yaml URLs unless FLASK_HOST is set (Kubernetes overrides docker-compose hostnames)."""
    global STEP_URL, EVENT_URL
    host = os.getenv("FLASK_HOST", "").strip()
    if host:
        port = os.getenv("FLASK_PORT", "5000").strip()
        STEP_URL = f"http://{host}:{port}/bot/step/"
        EVENT_URL = f"http://{host}:{port}/bot/events"
        return
    STEP_URL = config["step_url"]
    EVENT_URL = config["event_url"]
REDIS_HOST = os.getenv("REDIS_HOST", "redis")
REDIS_PORT = int(os.getenv("REDIS_PORT", "6379"))
REDIS_CLIENT = None


def get_redis_client():
    global REDIS_CLIENT
    if REDIS_CLIENT is None:
        REDIS_CLIENT = Redis(host=REDIS_HOST, port=REDIS_PORT)
    return REDIS_CLIENT


import sentry_sdk

SENTRY_DSN = os.getenv('SHHH_SENTRY_URL', '')
if SENTRY_DSN:
    sentry_sdk.init(
        dsn=SENTRY_DSN,
        traces_sample_rate=1.0,
    )



exclude_tlds = {
    "ru", "cn", "es", "mx", "ar", "pt", "br", "kr", "jp", "de", "fr", "it", "in", "id", "ph",
    "tr", "th", "vn", "gr", "pl", "ua", "by", "kz", "ir", "pk", "eg", "sa", "ae", "il", "ma",
    "ng", "za", "ke", "tz", "co", "cl", "pe", "ve", "uy", "bo", "ec", "cr", "gt", "hn", "ni",
    "sv", "py", "do", "cu", "hk", "tw", "my", "lk", "bd"
}
def domain_is_en(domain):
    tld = tldextract.extract(domain).suffix
    return tld not in exclude_tlds
        

def get_second_level_domain(url):
    extracted = tldextract.extract(url)
    # Second-level domain is the combination of the domain and the suffix
    second_level_domain = f"{extracted.domain}.{extracted.suffix}"
    return second_level_domain


def is_domain_blocked(url):
    """True if the URL's host is in the blocklist (e.g. abuse reporters)."""
    try:
        hostname = (urlparse(url).hostname or "").lower()
        if not hostname:
            return True
        sld = get_second_level_domain(url)
        return hostname in BLOCKED_DOMAINS or sld in BLOCKED_DOMAINS
    except Exception:
        return True


async def robots_can_fetch(client, url):
    """Return True if robots.txt allows USER_AGENT to fetch url; fetches and caches robots.txt."""
    parsed = urlparse(url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    now = time.monotonic()
    if origin in ROBOTS_CACHE:
        rp, ts = ROBOTS_CACHE[origin]
        if now - ts < ROBOTS_CACHE_TTL_SEC:
            return rp.can_fetch(USER_AGENT, url)
    try:
        robots_url = f"{origin}/robots.txt"
        r = await client.get(robots_url, headers={"User-Agent": USER_AGENT}, timeout=5)
        rp = RobotFileParser()
        if r.status_code == 200 and r.content:
            rp.parse(r.text.splitlines())
        else:
            rp.parse([])  # allow all if no robots.txt
        ROBOTS_CACHE[origin] = (rp, now)
        return rp.can_fetch(USER_AGENT, url)
    except Exception as e:
        logging.debug("robots.txt fetch failed for %s: %s", origin, e)
        rp = RobotFileParser()
        rp.parse([])
        ROBOTS_CACHE[origin] = (rp, now)
        return True


def _url_heuristic_stream(url: str) -> bool:
    """True for URLs that are commonly infinite HTTP streams (Icecast/Shoutcast-style)."""
    try:
        p = urlparse(url)
        path = (p.path or "").lower().rstrip("/")
        last_seg = path.split("/")[-1] if path else ""
        if last_seg == "stream":
            return True
        port = p.port
        if port and "stream" in path:
            if port in {8000, 8001, 8443, 2020, 8088}:
                return True
    except Exception:
        pass
    return False


def _skip_body_for_content_type(content_type: str) -> bool:
    """Do not buffer body for obvious non-HTML media (streams)."""
    ct = (content_type or "").lower()
    if ct.startswith("audio/") or ct.startswith("video/"):
        return True
    if "application/vnd.apple.mpegurl" in ct or "application/x-mpegurl" in ct:
        return True
    return False


class _BodyDecodeError(Exception):
    """Wire bytes could not be decoded per Content-Encoding (retry may help)."""


def _decode_http_body_raw(body: bytes, resp_headers: httpx.Headers) -> bytes:
    """
    Apply Content-Encoding manually after aiter_raw().
    Avoids httpx/httpcore auto-decode (which logs zlib warnings and may not retry).
    If header says gzip but bytes look like plain HTML, trust the bytes.
    """
    ce = (resp_headers.get("content-encoding") or "").strip().lower()
    if not ce or ce == "identity":
        return body
    out = body
    try:
        if "gzip" in ce or "x-gzip" in ce:
            if len(out) >= 2 and out[:2] != b"\x1f\x8b":
                # Mislabeled: common CDN bug — body already uncompressed
                return out
            out = gzip.decompress(out)
        elif "deflate" in ce:
            try:
                out = zlib.decompress(out, +zlib.MAX_WBITS)
            except zlib.error:
                out = zlib.decompress(out, -zlib.MAX_WBITS)
        elif "br" in ce:
            try:
                import brotli

                out = brotli.decompress(out)
            except ImportError:
                logging.warning(
                    "Content-Encoding br but brotli not installed; passing raw bytes for url decode"
                )
                return out
        else:
            return body
    except (zlib.error, OSError, EOFError) as e:
        raise _BodyDecodeError(str(e)) from e
    except Exception as e:
        raise _BodyDecodeError(str(e)) from e
    return out


async def _fetch_http_page_bytes_once(
    client: httpx.AsyncClient,
    url: str,
    *,
    accept_encoding: str,
    extra_headers: dict | None = None,
):
    """Stream GET; read wire bytes via aiter_raw(), then decode Content-Encoding ourselves."""
    headers = {
        "Accept-Language": "en-US, en;q=0.5",
        "Accept-Charset": "utf-8",
        "Accept-Encoding": accept_encoding,
        "User-Agent": USER_AGENT,
    }
    if extra_headers:
        headers.update(extra_headers)
    timeout = httpx.Timeout(10.0, connect=10.0)
    chunks: list[bytes] = []
    total = 0
    status_code = 0
    resp_headers: httpx.Headers | None = None
    async with client.stream(
        "GET",
        url,
        headers=headers,
        timeout=timeout,
        follow_redirects=True,
    ) as resp:
        status_code = resp.status_code
        resp_headers = resp.headers
        ct = str(resp_headers.get("content-type", "")).lower()
        if _skip_body_for_content_type(ct):
            return status_code, resp_headers, b""

        async for chunk in resp.aiter_raw():
            if not chunk:
                continue
            remaining = MAX_PAGE_FETCH_BYTES - total
            if remaining <= 0:
                break
            take = chunk[:remaining]
            chunks.append(take)
            total += len(take)
            if total >= MAX_PAGE_FETCH_BYTES:
                logging.info(
                    "response truncated at %d bytes for %s",
                    MAX_PAGE_FETCH_BYTES,
                    url,
                )
                break

    assert resp_headers is not None
    raw_body = b"".join(chunks)
    try:
        decoded = _decode_http_body_raw(raw_body, resp_headers)
    except _BodyDecodeError:
        raise
    return status_code, resp_headers, decoded


async def _fetch_http_page_bytes(client: httpx.AsyncClient, url: str):
    """
    Prefer identity + raw wire + manual decode (fixes broken gzip from many CDNs).
    Retries: no-cache headers, then ask for gzip (smaller) if decode still fails.
    """
    strategies: list[tuple[str, dict | None]] = [
        ("identity", None),
        ("identity", {"Cache-Control": "no-cache", "Pragma": "no-cache"}),
        ("gzip", None),
    ]
    last_err: _BodyDecodeError | None = None
    for enc, extra in strategies:
        try:
            return await _fetch_http_page_bytes_once(
                client, url, accept_encoding=enc, extra_headers=extra
            )
        except _BodyDecodeError as e:
            last_err = e
            logging.debug(
                "fetch %s decode failed (%s), trying next strategy (%s)",
                url,
                e,
                enc,
            )
            continue
    if last_err:
        raise last_err
    raise RuntimeError("fetch strategies exhausted")


class GracefulKiller:
  kill_now = False
  def __init__(self):
    signal.signal(signal.SIGINT, self.exit_gracefully)
    signal.signal(signal.SIGTERM, self.exit_gracefully)

  def exit_gracefully(self,signum, frame):
    self.kill_now = True


class UrlsFilter():
    """UrlsFilter big sites
       TODO: add big sites automaticaly
    """
    def __init__(self):
        self.filters = []
        self.init_data()

    def clean_url(self, url):
        return url.replace("www.", "")

    def get_values(self, url):
        hostname = urlparse(url).hostname
        data = {"hostname": hostname, "url": url, "visited":0}
        # logging.debug(f"get values {hostname} {url} {data}")
        return data

    def init_data(self):
        filename = 'top500Domains.csv'
        logging.info(f"init_data {filename}")
        with open(filename, newline='') as csv_file:
            spamreader = csv.reader(csv_file, delimiter=',', quotechar='\"')
            for row in spamreader:
                self.filters.append(self.clean_url(''.join(row[1])))
                self.filters.append("mailto")



from bs4 import BeautifulSoup, NavigableString, Tag
def get_text_from_html(html):    
    soup = BeautifulSoup(html, "html.parser", from_encoding="utf-8")
    header = soup.find('header')
    if header:
        header.decompose()
    footer = soup.find('footer')
    if footer:
        footer.decompose()
    text_out = ""
    for header in soup.find_all('h2'):
        nextNode = header
        while True:
            nextNode = nextNode.nextSibling
            if nextNode is None:
                break
            if isinstance(nextNode, NavigableString):
                text_out += nextNode.strip().replace("\n","").replace("\r","")
                break
            if isinstance(nextNode, Tag):
                if nextNode.name in {'h1', 'h2', 'h3', 'h4', 'h5'}:
                    break
                txt = nextNode.get_text(strip=True).strip().replace("\n","").replace("\r","")
                if len(txt) > 0:
                    text_out += nextNode.get_text(strip=True).strip().replace("\n","").replace("\r","")
                    break
                    # return text_out
                    
    if text_out == "":
        paragraphs = [p.get_text() for p in soup.find_all('p')]
        if len(paragraphs) > 0:
            text_out = paragraphs[0]
                            
    return text_out



class Step():
    def __init__(self, step_number):
        self.number: int = step_number
        self.url: str = ""
        self.src: str = ""
        self.ip: str = ""
        self.status_code: int = 0
        self.headers: str = ""
        self.timestamp = datetime.now().timestamp()
        self.text: str = ""
        # self.html: str = ""
        
    def to_info(self):
        return [f"{self.number}", 
                f"\n{self.url}", 
                f"\n{self.src}", 
                f"\n{self.ip}", 
                f"\n{self.status_code}", 
                f"\n{self.timestamp}"]
            
    def to_data(self):
        data = vars(self)
        #data.pop('text', None)
        data.pop('html', None)
        return vars(self)
    
    def to_osc(self):
        return [self.number, self.url, self.src, self.ip, self.status_code, self.timestamp]
    
    

class NetSpider():
    """NetSpider my spider
       TODO: add sites screenshots
    """
    def __init__(self, sleep_time, osc_address, resolve_coords, count_per_domain = 20):
        self.step = Step(0)
        self.is_active = False
        self.filter = UrlsFilter()
        self.sleep_time = sleep_time
        self.step_number = 0        
        self.count_errors = 0
        self.resolve_coords = resolve_coords
        self.count_per_domain = count_per_domain
        self.do_verbs = False
        
        self.log_events = False
        self.send_events = False
        self.send_step = False
        self.send_osc = False
        self.send_sublinks = False
        self.simulate = False
        self.cfg_src_url = ""

        self.resume_at_restart = False
        
        self.do_save_html = False
        self._step_db_ms = 0.0
        self._step_events_ms = 0.0

        import socket
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()

        logging.info(f"my ip {ip}")
        logging.info(f"osc address ip {osc_address}")
        
        # mask = [0,0,0,255]
        # broadcast = [(ioctet | ~moctet) & 0xff for ioctet, moctet in zip(ip, mask)]
        # logging.info(broadcast)

        self.osc = udp_client.SimpleUDPClient(osc_address, 7001)

    def _http_post_tracked(self, url, data=None, timeout=3):
        t0 = time.perf_counter()
        try:
            with telemetry.http_client_span(url):
                return requests.post(url, data=data, timeout=timeout)
        finally:
            self._step_events_ms += (time.perf_counter() - t0) * 1000.0

    async def _db_execute(self, *args, **kwargs):
        t0 = time.perf_counter()
        try:
            with telemetry.db_span(kwargs, args):
                return await self.database.execute(*args, **kwargs)
        finally:
            self._step_db_ms += (time.perf_counter() - t0) * 1000.0

    async def _db_fetch_all(self, *args, **kwargs):
        t0 = time.perf_counter()
        try:
            with telemetry.db_span(kwargs, args):
                return await self.database.fetch_all(*args, **kwargs)
        finally:
            self._step_db_ms += (time.perf_counter() - t0) * 1000.0

    async def _db_fetch_one(self, *args, **kwargs):
        t0 = time.perf_counter()
        try:
            with telemetry.db_span(kwargs, args):
                return await self.database.fetch_one(*args, **kwargs)
        finally:
            self._step_db_ms += (time.perf_counter() - t0) * 1000.0
    
    '''
        Control realtime
    '''
    def reload_config(self):
        with open(config_file) as file:
            config = yaml.load(file, Loader=SafeLoader)                
            self.sleep_time = config['sleep_time']
            self.log_events = config['log_events']
            self.send_events = config['send_events']            
            self.send_step = config['send_step']
            self.send_osc = config['send_osc']
            self.send_sublinks = config['send_sublinks']
            self.simulate = bool(config.get("simulate", False))
            self.cfg_src_url = str(config.get("src_url") or "")
            self.resume_at_restart = config['resume_at_restart']
            self.do_save_html = config['do_save_html']
            #self.is_active = config['is_active']

    '''
        Init database
    '''
    async def init_db(self):
        logging.info("init_db")
        now = datetime.now()
        date_time = now.strftime("%Y-%m-%d_%H-%M-%S")
        self.db_name = f"db_{date_time}.db"
        self.db_name = "data/database.db"
        self.resumed = self.resume_at_restart and os.path.exists(self.db_name)
        if not self.resumed:
            try:
                os.remove(self.db_name)
            except FileNotFoundError:
                logging.info("db not exist")
        else:
            logging.info("resume db")
            
        self.database = Database(f'sqlite+aiosqlite:///{self.db_name}')
        await self.database.connect()
        if not self.resumed:
            logging.info("create new db")
            query = """CREATE TABLE Urls (id INTEGER PRIMARY KEY, hostname VARCHAR(127), url VARCHAR(127) unique, src_url VARCHAR(127), visited INTEGER)"""
            await self.database.execute(query=query)
        else:
            try:
                query = """SELECT count(*) FROM Urls WHERE visited=1"""
                count_res = await self.database.fetch_one(query=query)
                logging.info(f"resume db from {count_res} {count_res[0]}")
                count = int(count_res[0])
                logging.info(f"resume db from {count}")
                self.step_number = count
            except Exception as e:
                logging.warning(f"resume failed ({e}), creating new db")
                self.resumed = False
                query = """CREATE TABLE Urls (id INTEGER PRIMARY KEY, hostname VARCHAR(127), url VARCHAR(127) unique, src_url VARCHAR(127), visited INTEGER)"""
                await self.database.execute(query=query)
        await self._ensure_urls_indexes()

    async def _ensure_urls_indexes(self):
        """Speed up next-url pick, per-host counts, and collect_links checks."""
        for stmt in (
            "CREATE INDEX IF NOT EXISTS idx_urls_visited_hostname "
            "ON Urls(visited, hostname)",
            "CREATE INDEX IF NOT EXISTS idx_urls_hostname ON Urls(hostname)",
        ):
            try:
                await self.database.execute(query=stmt)
            except Exception as e:
                logging.warning("Could not create url index (%s): %s", stmt[:48], e)

    async def set_visited(self, url):
        logging.info("set_visited", url)
        try:
            values = self.filter.get_values(url)
            query = "INSERT INTO Urls(hostname, url, visited) VALUES (:hostname, :url, :visited)"
            await self._db_execute(query=query, values=values)
        except Exception as e:
            print("Exception set_visited:", e)
            pass
    
    async def insert(self, url, src_url):
        #logging.info(f"insert {url}")
        try:
            #logging.info(f"self.filter {self.filter}")
            values = self.filter.get_values(url)
            values['src_url'] = src_url            
            #logging.info(f"insert values to db {url}")
            query = "INSERT INTO Urls(hostname, url, src_url, visited) VALUES (:hostname, :url, :src_url, :visited)"
            await self._db_execute(query=query, values=values)
        except Exception as e:
            logging.error(f"Exception insert {traceback.print_exc()}")
            pass
        
    async def retrieve_stored_links_for_domain(self, current_base_domain):
        query = "SELECT * FROM Urls WHERE hostname = :hostname"
        rows = await self._db_fetch_all(query=query, values={"hostname": current_base_domain})
        stored_lnks = []
        for row in rows:
            stored_lnks.append(row[2])
        return stored_lnks

    async def _urls_row_exists(self, url: str) -> bool:
        row = await self._db_fetch_one(
            query="SELECT 1 FROM Urls WHERE url = :url LIMIT 1",
            values={"url": url},
        )
        return row is not None

    async def _count_urls_for_hostname(self, hostname: str) -> int:
        row = await self._db_fetch_one(
            query="SELECT COUNT(*) FROM Urls WHERE hostname = :hostname",
            values={"hostname": hostname},
        )
        return int(row[0]) if row else 0

    '''
        notify step
    '''                        
    def notify_about_step(self, step: Step):
        if self.send_step:
            try:
                with telemetry.step_post_span(step.number):
                    r = self._http_post_tracked(STEP_URL, data=step.to_data(), timeout=10)
            except Exception as e0:
                logging.error(f"error send step data {STEP_URL}")
                self.send_step = False
            
        if self.send_osc:
            try:   
                self.osc.send_message("/step", step.to_osc())
            except Exception as e0:
                logging.error(f"error send OSC: {e0} {step.to_osc()}")


    '''
        notify event
    '''                            
    def notify_about_eventp(self, event_name, data):
        
        if self.log_events:
            logging.info(f"event: {event_name} {data}")

        with telemetry.event_span(event_name):
            if self.send_events:
                try:
                    url = EVENT_URL + "/" + quote(str(event_name), safe="") + "/"
                    r = self._http_post_tracked(url, data={"data": data}, timeout=3)
                    if r.status_code != 200:
                        logging.warning(f"event {event_name} status {r.status_code} {url}")
                except Exception as e0:
                    logging.error(f"error send eventp {event_name}: {e0} url={EVENT_URL}")
            if self.send_osc:
                try:
                    osc_seg = str(event_name).replace(" ", "_")
                    self.osc.send_message(f"/events/{osc_seg}/", [])
                except Exception as e0:
                    logging.error(f"error send OSC: {e0}")
                

    '''    
        notify sublinks
    '''                            
    def notify_about_sublink(self, data):
        if self.send_sublinks:      
            try:      
                payload = json.dumps(data)
                get_redis_client().publish(SUBLINK_CHANNEL, payload)
            except Exception as e0:
                logging.error(f"error publish sublink to redis channel {SUBLINK_CHANNEL}: {e0}")
                self.send_sublinks = False
            
            
            
            
            
            
            
            
    '''
    
    
        collect_links 
    ''' 
    async def collect_links(self, link_elements, current_site, current_url, current_base_domain):

        '''
            already added link for current domain

            No explicit database.transaction(): aiosqlite/SQLite often already has an
            open implicit txn after UPDATE visited; nested BEGIN →
            "cannot start a transaction within a transaction" and status 801.
            Per-row INSERT OR IGNORE is enough for crawl correctness.
        '''
        host_count_cache = {}

        for link_element in link_elements:

            url = link_element['href']
            href = link_element['href']

            mimetype = mimetypes.guess_type(url)

            if mimetype[0] == "text/html" or mimetype[0] == None:
                new_link_element = ""
                full_url = None
                if not "javascript" in url and not "mailto" in url:
                    new_hostname = urlparse(url).hostname
                    if not new_hostname:
                        full_url = requests.compat.urljoin(current_site, url)
                        url = self.filter.clean_url(full_url)

                    if not new_hostname:
                        new_link_element = self.filter.get_values(full_url)['url']
                    else:
                        if self.filter.clean_url(new_hostname) in self.filter.filters:
                            # logging.debug(f"skip href {href} because host {new_hostname}")
                            ...
                        else:
                            new_link_element = href

                if new_link_element == "":
                    continue
                if not domain_is_en(new_link_element) or is_domain_blocked(new_link_element):
                    continue
                if await self._urls_row_exists(new_link_element):
                    continue

                hostname = get_second_level_domain(new_link_element)
                if hostname not in host_count_cache:
                    host_count_cache[hostname] = await self._count_urls_for_hostname(hostname)
                if host_count_cache[hostname] > self.count_per_domain:
                    logging.debug(f"skip add")
                    continue

                values = self.filter.get_values(href)
                values['url'] = new_link_element
                values['src_url'] = current_url
                values['hostname'] = hostname

                try:
                    self.notify_about_sublink(
                        {"hostname": hostname, "src_url": current_url, "url": new_link_element}
                    )
                except Exception:
                    ...

                query = (
                    "INSERT OR IGNORE INTO Urls(hostname, url, src_url, visited) "
                    "VALUES (:hostname, :url, :src_url, :visited)"
                )
                await self._db_execute(query=query, values=values)
                host_count_cache[hostname] += 1


    #
    #
    #   Step
    #
    async def do_step(self):
        #logging.info(f"self.step {str(self.step_number)}")
        self.step_number = self.step_number + 1
        self.step = Step(self.step_number)
        self._step_db_ms = 0.0
        self._step_events_ms = 0.0

        try:
            with telemetry.root_do_step_span(self.step_number):
                
                #
                #  Calc next step retrieve_next_url()
                #  
                #
                #
                
                self.notify_about_eventp("retrieve_next_url", self.step_number)

                if self.simulate:
                    current_url = SIMULATE_PAGE_URL
                    src_url = self.cfg_src_url or current_url
                    self.step.url = current_url
                    self.step.src = src_url
                    self.notify_about_eventp("steps_forwards", -1)
                else:
                    # Host with fewest unvisited rows, then one row (uses idx_urls_visited_hostname).
                    pick_host_sql = (
                        "SELECT hostname FROM Urls WHERE visited = 0 "
                        "GROUP BY hostname ORDER BY COUNT(*) ASC, hostname ASC LIMIT 1"
                    )
                    host_row = await self._db_fetch_one(query=pick_host_sql)
                    pick_row_sql = (
                        "SELECT id, hostname, url, src_url FROM Urls "
                        "WHERE visited = 0 AND hostname = :hostname ORDER BY id ASC LIMIT 1"
                    )
                    rows = (
                        await self._db_fetch_all(
                            query=pick_row_sql,
                            values={"hostname": host_row[0]},
                        )
                        if host_row
                        else []
                    )

                    steps_forwards_query = "SELECT COUNT(*) FROM Urls WHERE visited=0"
                    steps_forwards_result = await self._db_fetch_one(query=steps_forwards_query)
                    steps_forwards = steps_forwards_result[0] if steps_forwards_result else 0
                    self.notify_about_eventp("steps_forwards", steps_forwards)
                    # logging.info(f"steps_forwards {steps_forwards}")

                    if not rows:
                        # Queue empty (or host pick lost the race) — nothing to crawl this tick.
                        self.notify_about_eventp("sleep", "queue_empty")
                        return

                    url_id = rows[0][0]
                    # domain = get_second_level_domain(rows[0][1])
                    current_url = rows[0][2]
                    src_url = rows[0][3]

                    self.step.url = current_url
                    self.step.src = src_url

                    #
                    #  Set visited
                    #
                    self.notify_about_eventp("set_visited", url_id)
                    #
                    query = "UPDATE Urls SET visited=1 WHERE id = :id"
                    await self._db_execute(query=query, values={"id": url_id})
                
                
                #
                #   Validate URL
                # 
                self.notify_about_eventp("validate_url", current_url)
                #             
                current_site = urlparse(current_url).scheme + "://" + urlparse(current_url).netloc
                valid = validators.url(current_site)
                
                if valid:
                
                    if is_domain_blocked(current_url):
                        logging.warning(f"step {self.step_number} \t BLOCK \t {current_url} \t domain in blocklist")
                        self.step.status_code = 403
                        self.notify_about_eventp("error_blocked_domain", current_url)
                        self.notify_about_step(self.step)
                        return
                
                    import tld
                    try:
                        res = get_tld(current_url, as_object=True)
                        current_base_domain = res.fld
                        current_base_domain = get_second_level_domain(current_base_domain)
                
                    except tld.exceptions.TldBadUrl:
                        logging.warning(f"step {self.step_number} \t ERR \t {src_url} > {current_url} \t bad url")
                        self.step.status_code = 900
                        self.notify_about_eventp("error_retrieve_url", {})
                        self.notify_about_step(self.step)
                        return
                
                    except tld.exceptions.TldDomainNotFound:
                        logging.warning(f"step {self.step_number} \t ERR \t {src_url} > {current_url} \t domain not found")
                        self.step.status_code = 901
                        self.notify_about_eventp("error_retrieve_url", {})
                        self.notify_about_step(self.step)
                        return
                
                    try:
                
                        #
                        #
                        #       Retrieve page (respect robots.txt)
                        #
                        #
                        self.notify_about_eventp("retrieve_page", current_url)
                        logging.debug(f"start load  {current_url}")

                        if _url_heuristic_stream(current_url):
                            logging.warning(
                                f"step {self.step_number} \t SKIP \t {current_url} \t heuristic stream URL"
                            )
                            self.step.status_code = 908
                            self.notify_about_eventp("error_stream_url_heuristic", current_url)
                            self.notify_about_step(self.step)
                            return

                        async with httpx.AsyncClient(follow_redirects=True) as client:
                            if not await robots_can_fetch(client, current_url):
                                logging.warning(f"step {self.step_number} \t ROBOTS \t {current_url} \t disallowed by robots.txt")
                                self.step.status_code = 403
                                self.notify_about_eventp("error_robots_disallow", current_url)
                                self.notify_about_step(self.step)
                                return
                            async with telemetry.fetch_page_span(current_url) as fetch_span:
                                status_code, resp_headers, body = await _fetch_http_page_bytes(
                                    client, current_url
                                )
                                if fetch_span is not None and fetch_span.is_recording():
                                    fetch_span.set_attribute(
                                        "http.response.status_code",
                                        status_code,
                                    )
                        # Resolve hostname to IP for geo (response.extensions is not the remote IP)
                        ip_addr = "0"
                        try:
                            hostname = urlparse(current_url).hostname
                            if hostname:
                                loop = asyncio.get_event_loop()
                                infos = await loop.run_in_executor(
                                    None,
                                    lambda: socket.getaddrinfo(hostname, None, socket.AF_INET),
                                )
                                if infos:
                                    ip_addr = infos[0][4][0]
                        except (socket.gaierror, OSError, ValueError):
                            pass
                        ip = (ip_addr, 0)
                
                
                        headers_dump = json.dumps(dict(resp_headers))
                        #logging.info(f"headers: {headers_dump}")
                
                        self.notify_about_eventp("headers", headers_dump)
                
                        text = ""
                        link_elements = []
                
                        self.step.status_code = status_code
                        self.step.headers = f"{headers_dump}"
                        self.step.ip = ip[0]
                
                        content_type = str(resp_headers.get("Content-Type", "").lower())
                
                        if "html" not in content_type:
                
                            logging.warning(f"step {self.step_number} \t {current_url} \t bad content-type: {content_type}")                        
                            self.notify_about_eventp("step_error_content", content_type)                        
                            self.notify_about_step(self.step)
                
                        elif status_code != 200 :
                            logging.warning(f"step {self.step_number} \t {status_code} \t {current_base_domain} \t {src_url} > {current_url} \t {ip}")                                                
                            self.notify_about_eventp("step_error_status", status_code)                        
                            self.notify_about_step(self.step)
                
                        else:
                            page_response = httpx.Response(
                                status_code, headers=resp_headers, content=body
                            )
                            encoding = page_response.charset_encoding or "utf-8"
                            self.notify_about_eventp("analyze_page_fix_codepage", encoding)
                            html_content = body.decode("utf-8", errors="replace")
                
                
                            #
                            #   Get Text
                            #
                            self.notify_about_eventp("analyze_page_fast_text_exxtract", content_type)
                
                            text = get_text_from_html(html_content)
                
                
                            self.notify_about_eventp("save_html_to_file", content_type)
                
                            self.step.html = html_content
                            self.step.text = text
                
                
                            do_save_html = False
                            if do_save_html:
                                html_path = f'data/path/html/{str(self.step.number).zfill(8)}.html'
                                with open(html_path, 'w') as file:
                                    file.write(html_content)                        
                
                                text_path = f'data/path/txt/{str(self.step.number).zfill(8)}.txt'                           
                                with open(text_path, 'w') as file:
                                    file.write(text)
                
                                step_path = f'data/path/steps/{str(self.step.number).zfill(8)}.info'                           
                                with open(step_path, 'w') as file:                            
                                    file.writelines(self.step.to_info())
                
                
                
                            soup = BeautifulSoup(body, "html.parser", from_encoding="utf-8")                         
                            self.notify_about_eventp("analyze_page_remove_nav", content_type) 
                
                
                            # Remove navigation text
                            for tag in soup(['button', 'nav', 'footer', 'header', 'aside']):
                                tag.decompose()                            
                
                
                            self.notify_about_eventp("analyze_page_collect_links_elements", content_type) 
                
                            link_elements = soup.select("a[href]")[0:20]
                
                            self.notify_about_eventp("analyze_page_finish", content_type)
                
                            logging.info(f"step {self.step.number} \t {status_code} \t {current_base_domain} \t {src_url} > {current_url} \t {len(link_elements)} \t {ip}")
                
                
                
                
                            #
                            #
                            #       Collect links
                            #
                            self.notify_about_eventp("collect_links", link_elements)
                            #  
                            await self.collect_links(link_elements, 
                                               current_site, 
                                               current_url, 
                                               current_base_domain)
                
                
                            #
                            #
                            #       Say finish
                            #
                            self.notify_about_eventp("say_finish", len(link_elements))
                            self.notify_about_step(self.step)
                
                
                    except Exception as e1:
                        logging.warning(e1)
                        logging.warning(
                            f"step {self.step_number} \t ERR \t {current_base_domain} \t "
                            f"{src_url} > {current_url} \t e1 line {e1.__traceback__.tb_lineno}"
                        )
                        # 801 = exception after validate (often collect_links), not HTTP retrieve.
                        self.notify_about_eventp("error_step_pipeline", {"error": str(e1)[:200]})
                        self.step.status_code = 801
                        self.notify_about_step(self.step)
                
        except IndexError as e2:
            self.count_errors += 1
            logging.error(f"IndexError step 2 {e2} line:{e2.__traceback__.tb_lineno}")
            self.step.status_code = 803
            self.notify_about_step(self.step)

        except Exception as e2:
            self.count_errors += 1
            logging.error(f"Exception step 2 {e2} line:{e2.__traceback__.tb_lineno}")
            self.step.status_code = 802
            self.notify_about_step(self.step)

    """
        Controls
    """
    async def start(self, start_url, src_url):
        
        await self.init_db()
        if not self.resumed:
            await self.insert(start_url, src_url)
            self.step_number = 0
            logging.info(f"start with {start_url}")
            
        try:
            self.osc.send_message("/start", {})
        except Exception as e0:
            logging.error(f"error send OSC: {e0}")

    def stop(self):
        try:
            self.osc.send_message("/stop", {})
        except Exception as e0:
            logging.error(f"error send OSC: {e0}")
        pass

    def reset(self):
        pass



async def main():
    global STEP_URL, EVENT_URL, REDIS_CLIENT
    
    #
    # Init app
    #
    
    with open(config_file) as file:
        config = yaml.load(file, Loader=SafeLoader)

    apply_step_event_urls(config)
    telemetry.init_telemetry()
    logging.info("step/event URLs: %s | %s", STEP_URL, EVENT_URL)
    logging.info(f"init bot version: {config['version']}")
    
    pubsub = None
    if config['receive_events']:        
        for _attempt in range(30):
            try:
                redis = get_redis_client()
                redis.ping()
                REDIS_CLIENT = redis
                pubsub = redis.pubsub()
                CHANNEL_NAME = 'ctrl'
                pubsub.subscribe(CHANNEL_NAME)
                logging.info("Connected to Redis")
                break
            except Exception as e:
                logging.warning(f"Redis not ready, retrying in 2s... ({e})")
                await asyncio.sleep(2)
        else:
            logging.error("Could not connect to Redis after 60s, continuing without event control")
    
    killer = GracefulKiller()
    
    _sleep_base = float(config.get('sleep_time', 2.0))
    _count_cfg = config.get('count_per_domain', 15)
    count_per_domain = max(5, min(25, _count_cfg)) if isinstance(_count_cfg, (int, float)) else random.randint(5, 25)
    spider = NetSpider(_sleep_base,
                       config['osc_adress'],
                       config['resolve_coords'],
                       count_per_domain=count_per_domain)
    spider.resume_at_restart = config['resume_at_restart']
    spider.is_active = config['is_active']
    spider.reload_config()  # Load send_events, send_step etc from config before first step

    # from omegaconf import OmegaConf
    # from osc_server import OSCServer
    # osc_config = OmegaConf.load("osc_server.yml")
    # osc_server = OSCServer(osc_config)
    # osc_server.run_osc_reciver()
    
    #feature_states = self.osc_feature_controler.feature_states

    _seed_url = SIMULATE_PAGE_URL if spider.simulate else config["start_url"]
    await spider.start(_seed_url, config["src_url"])
    
    
        
    try:
        
        #
        # Main loop
        #        
        while True:
            spider._step_db_ms = 0.0
            spider._step_events_ms = 0.0

            #
            # CTRL from REDIS
            #
            try:
                                
                if config['receive_events'] and pubsub is not None:
                    message = pubsub.get_message()                                    
                    if message:                                        
                        logging.info(f"message {message} - {message["data"]}")
                          
                        if message["data"] == 1:                        
                            logging.error(f"skip {message["data"]}")
                        else:                    
                            data = json.loads(message["data"])                                                    
                            logging.info(f"message {data}")
                                                    
                            if data == "start":
                                logging.info("start") 
                                spider.is_active = True
                                
                            if data == "stop":
                                logging.info("stop") 
                                spider.is_active = False
                                
                            if data == "step":                                
                                await spider.do_step()
                                    
                            if data == "restart":
                                logging.info(f"restart")
                                spider.reload_config()
                                _restart_seed = (
                                    SIMULATE_PAGE_URL if spider.simulate else config["start_url"]
                                )
                                await spider.start(_restart_seed, config["src_url"])


            except Exception as e:
                logging.error(f"main loop {e}")

            #
            # Automative 
            #
            if spider.is_active:
                await spider.do_step()
            
            # else:
            #     logging.info("iddle")
                                          
            spider.reload_config()
            apply_step_event_urls(config)

            random_span = 2.0
            try:
                r = get_redis_client()
                redis_sleep = r.get('sleep_time')
                if redis_sleep is not None:
                    spider.sleep_time = float(redis_sleep)
                raw_rnd = r.get('random_time')
                if raw_rnd is not None:
                    random_span = float(raw_rnd)
            except Exception:
                pass

            delay = spider.sleep_time + random.uniform(0, max(0.0, random_span))
            db_ms = int(round(spider._step_db_ms))
            ev_ms = int(round(spider._step_events_ms))
            spider.notify_about_eventp(f"db_time {db_ms}ms", {})
            spider.notify_about_eventp(f"events_time {ev_ms}ms", {})
            spider.notify_about_eventp(f"sleep {delay:.1f}s", {})
            await asyncio.sleep(delay)
            
            if killer.kill_now:
                # osc_server.stop_osc_receiver()
                break
            
    except KeyboardInterrupt as ex:
        # osc_server.stop_osc_receiver()
        print('goodbye!')




if __name__ == '__main__':

    # now = datetime.now()
    # date_time = now.strftime("%Y-%m-%d_%H-%M-%S")
    # log_file_name = f"db_{date_time}.log"
    # log_file_name = f"db.log"
    
    logging.basicConfig(format='%(asctime)s %(levelname)-8s %(message)s',
                        handlers=[
                            # logging.FileHandler(log_file_name),
                            logging.StreamHandler(sys.stdout)
                        ],
                        # filemode='a',
                        encoding='utf-8',
                        level=logging.INFO,
                        datefmt='%Y-%m-%d %H:%M:%S')

    logging.getLogger("httpx").setLevel(logging.WARNING)

    asyncio.run(main())