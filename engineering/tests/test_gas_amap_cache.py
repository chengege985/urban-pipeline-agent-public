"""Offline tests for the private AMap district cache; no network or service is used."""
import json
import os
from pathlib import Path
import stat
import sys

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

from gas_amap_preview import PreviewAmap, DistrictResponse, satellite_tile_coordinates  # noqa: E402

KEY = "a" * 32
CODE = "b" * 32
PAYLOAD = {"status": "1", "infocode": "10000", "districts": [{"adcode": "500000", "polyline": ["x"]}]}


def test_satellite_tiles_are_limited_to_chongqing_preview():
    assert satellite_tile_coordinates("/_AMapService/cq-satellite/18/208643/108535") == (18, 208643, 108535)
    assert satellite_tile_coordinates("/_AMapService/cq-satellite/18/0/0") is None
    assert satellite_tile_coordinates("/_AMapService/cq-satellite/20/834572/434140") is None
    assert satellite_tile_coordinates("/_AMapService/cq-satellite/18/../108535") is None


def amap(tmp_path):
    settings = tmp_path / "amap-credentials.json"
    settings.write_text(json.dumps({"key": KEY, "security_js_code": CODE}))
    settings.chmod(0o600)
    return PreviewAmap.from_runtime(tmp_path)


def test_cache_directory_is_private_and_from_runtime_validates_credentials(tmp_path):
    service = amap(tmp_path)
    cache = tmp_path / "amap-cache"
    assert service.cache_root == cache
    info = cache.lstat()
    assert stat.S_ISDIR(info.st_mode) and not cache.is_symlink()
    assert stat.S_IMODE(info.st_mode) == 0o700
    assert service.key == KEY and service.security_code == CODE


def test_cache_roundtrip_is_adcode_scoped_private_and_grounded(tmp_path):
    service = amap(tmp_path)
    service._write_cache("500000", PAYLOAD)
    path = tmp_path / "amap-cache" / "500000.json"
    assert path.is_file() and stat.S_IMODE(path.lstat().st_mode) == 0o600
    assert CODE not in path.read_text() and KEY not in path.read_text()
    hit = service._read_cache("500000", None)
    assert isinstance(hit, DistrictResponse) and hit.from_cache is True
    assert hit.status == 200 and hit.provider_code == "10000"
    assert json.loads(hit.body)["districts"][0]["adcode"] == "500000"
    assert service._read_cache("500103", None) is None
    assert service._read_cache("110000", None) is None


def test_cache_preserves_valid_jsonp_callback_but_rejects_injection(tmp_path):
    service = amap(tmp_path)
    service._write_cache("500000", PAYLOAD)
    hit = service._read_cache("500000", "cb_1")
    assert hit is not None and hit.content_type == "application/javascript"
    assert hit.body.startswith(b"cb_1(") and hit.body.endswith(b");")
    assert service._read_cache("500000", "x); alert(1)") is None


def test_expired_or_malformed_cache_is_ignored(tmp_path):
    service = amap(tmp_path)
    path = tmp_path / "amap-cache" / "500000.json"
    path.write_text(json.dumps(PAYLOAD))
    old = 1_000_000
    os.utime(path, (old, old))
    assert service._read_cache("500000", None) is None
    path.write_text(json.dumps({"infocode": "10009", "districts": []}))
    assert service._read_cache("500000", None) is None
    path.write_text("not json")
    assert service._read_cache("500000", None) is None


def test_page_configuration_never_exposes_security_code(tmp_path):
    service = amap(tmp_path)
    page = service.configure_page(b"<head></head><body></body>")
    assert service.key in page.decode()
    assert service.security_code not in page.decode()
    assert b"/_AMapService" in page
