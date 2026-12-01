"""Authenticated AMap district proxy for the loopback gas preview."""
from __future__ import annotations

from dataclasses import dataclass, field
import hmac
import json
import os
from pathlib import Path
import re
import stat
import time
from urllib.parse import parse_qsl, urlencode

import httpx


DISTRICT_PATH = "/_AMapService/v3/config/district"
DISTRICT_UPSTREAM = "https://restapi.amap.com/v3/config/district"
_WEB_CREDENTIAL = re.compile(r"[a-fA-F0-9]{32}")
_CHONGQING_ADCODE = re.compile(r"500(?:000|[12]\d{2})")
_CALLBACK = re.compile(r"[A-Za-z_$][\w$.]{0,95}", re.ASCII)
_BODY_LIMIT = 5_000_000
DISTRICT_UPSTREAM_TIMEOUT = 30.0
DISTRICT_CACHE_TTL = 7 * 86400
# Note: only the AMap JS SDK signs requests acceptably to the provider. Hand-built
# requests are rejected with infocode 10009, so the cache can only be warmed by a browser.


@dataclass(frozen=True)
class PreviewAmap:
    key: str = field(repr=False)
    security_code: str = field(repr=False)
    cache_root: Path = field(repr=False)

    @classmethod
    def from_runtime(cls, root: Path) -> PreviewAmap | None:
        path = root / "amap-credentials.json"
        try:
            info = path.lstat()
        except FileNotFoundError:
            return None
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_size > 1024:
            raise RuntimeError("AMap preview credentials require a private runtime file")
        try:
            values = json.loads(path.read_text())
            key, code = values["key"], values["security_js_code"]
            if not all(isinstance(value, str) and _WEB_CREDENTIAL.fullmatch(value) for value in (key, code)):
                raise ValueError
        except (OSError, TypeError, KeyError, ValueError):
            raise RuntimeError("Invalid AMap preview credentials") from None
        cache = root / "amap-cache"
        cache.mkdir(mode=0o700, exist_ok=True)
        if not stat.S_ISDIR(cache.lstat().st_mode) or cache.is_symlink():
            raise RuntimeError("AMap cache must be a private local directory")
        return cls(key, code, cache)

    def configure_page(self, html: bytes) -> bytes:
        runtime = json.dumps({"key": self.key, "serviceHost": "/_AMapService", "version": "2.0"})
        config = b"<script>window.__WPN_AMAP_CONFIG__=" + runtime.encode() + b";</script>"
        return html.replace(b"</head>", config + b"</head>", 1)

    def district_parameters(self, query: str) -> dict[str, str]:
        if len(query) > 2048:
            raise ValueError("invalid district query")
        items = parse_qsl(query, keep_blank_values=True, max_num_fields=32)
        params = dict(items)
        # JS API 2.0 repeats key and s with identical values.
        if (any(params[name] != value for name, value in items) or "jscode" in params
            or not hmac.compare_digest(params.get("key", "").encode(), self.key.encode())
            or not _CHONGQING_ADCODE.fullmatch(params.get("keywords", ""))
            or params.get("subdistrict") != "0" or params.get("extensions") != "all"
            or ("callback" in params and not _CALLBACK.fullmatch(params["callback"]))):
            raise ValueError("invalid district query")
        return params

    def _cache_file(self, adcode: str) -> Path | None:
        if not _CHONGQING_ADCODE.fullmatch(adcode):
            return None
        return self.cache_root / (adcode + ".json")

    def _read_cache(self, adcode: str, callback: str | None) -> DistrictResponse | None:
        path = self._cache_file(adcode)
        if path is None or (callback is not None and not _CALLBACK.fullmatch(callback)):
            return None
        try:
            info = path.lstat()
            if (path.is_symlink() or not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077
                    or info.st_size > _BODY_LIMIT or time.time() - info.st_mtime > DISTRICT_CACHE_TTL):
                return None
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict) or str(payload.get("infocode", "")) != "10000":
                return None
            return self._respond(200, payload, callback, from_cache=True)
        except (OSError, ValueError, TypeError):
            return None

    def _write_cache(self, adcode: str, payload: dict) -> None:
        path = self._cache_file(adcode)
        if path is None:
            return
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                json.dump(payload, stream, ensure_ascii=True, separators=(",", ":"))
        except (OSError, ValueError, TypeError):
            pass

    def _respond(self, status: int, payload: dict, callback: str | None, *, from_cache: bool = False) -> DistrictResponse:
        code = str(payload.get("infocode", ""))
        payload_bytes = json.dumps(payload, ensure_ascii=True, separators=(",", ":")).encode()
        if callback:
            payload_bytes = callback.encode() + b"(" + payload_bytes + b");"
        return DistrictResponse(status, payload_bytes, "application/javascript" if callback else "application/json",
                                code if re.fullmatch(r"\d{5}", code) else None, from_cache)

    def request_district(self, params: dict[str, str], referer: str) -> DistrictResponse:
        adcode = params.get("keywords", "")
        callback = params.get("callback")
        cached = self._read_cache(adcode, callback)
        if cached is not None:
            return cached
        query = urlencode({**params, "jscode": self.security_code})
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=DISTRICT_UPSTREAM_TIMEOUT) as client:
            with client.stream("GET", DISTRICT_UPSTREAM + "?" + query,
                               headers={"Referer": referer, "Accept": "*/*"}) as response:
                status = response.status_code
                # Only the provider's JSON/JSONP is forwarded to the script consumer.
                if status != 200:
                    return DistrictResponse(status if 400 <= status < 600 else 502)
                body = bytearray()
                for chunk in response.iter_bytes():
                    body.extend(chunk)
                    if len(body) > _BODY_LIMIT:
                        return DistrictResponse(502)
        if self.security_code.lower().encode() in body.lower():
            return DistrictResponse(502)
        payload = parse_district_payload(bytes(body), callback)
        if payload is None:
            return DistrictResponse(502)
        if str(payload.get("infocode", "")) == "10000":
            self._write_cache(adcode, payload)
        return self._respond(status, payload, callback)


def parse_district_payload(body: bytes, callback: str | None) -> dict | None:
    body = body.strip()
    if callback and not body.startswith(b"{"):
        prefix = callback.encode() + b"("
        if not body.startswith(prefix) or not body.removesuffix(b";").endswith(b")"):
            return None
        body = body.removesuffix(b";")[len(prefix):-1]
    try:
        result = json.loads(body)
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None
    return result if isinstance(result, dict) else None


@dataclass(frozen=True)
class DistrictResponse:
    status: int
    body: bytes = b""
    content_type: str = "application/json"
    provider_code: str | None = None
    from_cache: bool = False
