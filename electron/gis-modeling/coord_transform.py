# -*- coding: utf-8 -*-
"""
coord_transform.py — 通用 WGS84 椭球局部切平面（Local ENU: East-North-Up）双向坐标转换与 GCJ-02 纠偏。
遵循 gis-blender-1to1-modeling 技能规范：
  - 自动读取 `gis/processed/site_origin.json` 中的 `origin_lat` / `origin_lon`；
  - 坐标系约定：x = East (m), y = North (m), z = Up (m)，1 Blender unit = 1 m。
"""
import json
import math
from pathlib import Path
from typing import Any, Dict, Tuple

WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = 2.0 * WGS84_F - WGS84_F * WGS84_F

DEFAULT_LAT0 = 31.230400
DEFAULT_LON0 = 121.473700


def _geodetic_to_ecef(lat_rad: float, lon_rad: float, h: float = 0.0) -> Tuple[float, float, float]:
    s = math.sin(lat_rad)
    c = math.cos(lat_rad)
    N = WGS84_A / math.sqrt(1.0 - WGS84_E2 * s * s)
    return (
        (N + h) * c * math.cos(lon_rad),
        (N + h) * c * math.sin(lon_rad),
        (N * (1.0 - WGS84_E2) + h) * s,
    )


def _ecef_to_geodetic(X: float, Y: float, Z: float) -> Tuple[float, float, float]:
    lon = math.atan2(Y, X)
    p = math.hypot(X, Y)
    lat = math.atan2(Z, p * (1.0 - WGS84_E2))
    for _ in range(10):
        s = math.sin(lat)
        N = WGS84_A / math.sqrt(1.0 - WGS84_E2 * s * s)
        h = p / math.cos(lat) - N
        lat_new = math.atan2(Z, p * (1.0 - WGS84_E2 * N / (N + h)))
        if abs(lat_new - lat) < 1e-15:
            lat = lat_new
            break
        lat = lat_new
    s = math.sin(lat)
    N = WGS84_A / math.sqrt(1.0 - WGS84_E2 * s * s)
    h = p / math.cos(lat) - N
    return lat, lon, h


class LocalENUProjector:
    def __init__(self, lat0: float = DEFAULT_LAT0, lon0: float = DEFAULT_LON0):
        self.lat0 = float(lat0)
        self.lon0 = float(lon0)
        self.lat0_rad = math.radians(self.lat0)
        self.lon0_rad = math.radians(self.lon0)
        self.sin_lat0 = math.sin(self.lat0_rad)
        self.cos_lat0 = math.cos(self.lat0_rad)
        self.sin_lon0 = math.sin(self.lon0_rad)
        self.cos_lon0 = math.cos(self.lon0_rad)
        self.X0, self.Y0, self.Z0 = _geodetic_to_ecef(self.lat0_rad, self.lon0_rad, 0.0)
        w0 = math.sqrt(1.0 - WGS84_E2 * self.sin_lat0 ** 2)
        self.M0 = WGS84_A * (1.0 - WGS84_E2) / (w0 ** 3)
        self.N0 = WGS84_A / w0
        self.k_x = self.N0 * self.cos_lat0
        self.k_y = self.M0

    def lonlat_to_local(self, lat: float, lon: float, elev: float = 0.0) -> Tuple[float, float, float]:
        X, Y, Z = _geodetic_to_ecef(math.radians(lat), math.radians(lon), float(elev))
        dX, dY, dZ = X - self.X0, Y - self.Y0, Z - self.Z0
        sl, cl = self.sin_lat0, self.cos_lat0
        so, co = self.sin_lon0, self.cos_lon0
        return (
            -so * dX + co * dY,
            -sl * co * dX - sl * so * dY + cl * dZ,
            cl * co * dX + cl * so * dY + sl * dZ,
        )

    def lonlat_to_local_2d(self, lat: float, lon: float) -> Tuple[float, float]:
        x, y, _ = self.lonlat_to_local(lat, lon, 0.0)
        return (x, y)

    def local_to_lonlat(self, x: float, y: float, z: float = 0.0) -> Tuple[float, float, float]:
        sl, cl = self.sin_lat0, self.cos_lat0
        so, co = self.sin_lon0, self.cos_lon0
        dX = -so * x - sl * co * y + cl * co * z
        dY = co * x - sl * so * y + cl * so * z
        dZ = cl * y + sl * z
        lat_rad, lon_rad, h = _ecef_to_geodetic(self.X0 + dX, self.Y0 + dY, self.Z0 + dZ)
        return (math.degrees(lat_rad), math.degrees(lon_rad), h)

    def local_to_lonlat_2d(self, x: float, y: float) -> Tuple[float, float]:
        lat, lon, _ = self.local_to_lonlat(x, y, 0.0)
        return (lat, lon)

    def metadata(self) -> Dict[str, Any]:
        utm_zone = int(math.floor((self.lon0 + 180.0) / 6.0)) + 1
        epsg = (32600 + utm_zone) if self.lat0 >= 0 else (32700 + utm_zone)
        return {
            "projection": "WGS84_Local_ENU_Tangent_Plane",
            "ellipsoid": "WGS84",
            "origin_lat": self.lat0,
            "origin_lon": self.lon0,
            "meters_per_deg_lon": round(self.k_x * math.pi / 180.0, 6),
            "meters_per_deg_lat": round(self.k_y * math.pi / 180.0, 6),
            "axes": {"x": "East (m)", "y": "North (m)", "z": "Up (m)"},
            "blender_unit": "1 unit = 1 meter",
            "reference_utm": f"EPSG:{epsg} (UTM Zone {utm_zone})",
        }


def _transform_lat(x: float, y: float) -> float:
    ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
    ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
    ret += (20.0 * math.sin(y * math.pi) + 40.0 * math.sin(y / 3.0 * math.pi)) * 2.0 / 3.0
    ret += (160.0 * math.sin(y / 12.0 * math.pi) + 320.0 * math.sin(y * math.pi / 30.0)) * 2.0 / 3.0
    return ret


def _transform_lon(x: float, y: float) -> float:
    ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
    ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
    ret += (20.0 * math.sin(x * math.pi) + 40.0 * math.sin(x / 3.0 * math.pi)) * 2.0 / 3.0
    ret += (150.0 * math.sin(x / 12.0 * math.pi) + 300.0 * math.sin(x / 30.0 * math.pi)) * 2.0 / 3.0
    return ret


def _outside_china(lat: float, lon: float) -> bool:
    return lon < 72.004 or lon > 137.8347 or lat < 0.8293 or lat > 55.8271


def wgs84_to_gcj02(lat: float, lon: float) -> Tuple[float, float]:
    if _outside_china(lat, lon):
        return lat, lon
    a = 6378245.0
    ee = 0.00669342162296594323
    dlat = _transform_lat(lon - 105.0, lat - 35.0)
    dlon = _transform_lon(lon - 105.0, lat - 35.0)
    radlat = lat / 180.0 * math.pi
    magic = 1.0 - ee * (math.sin(radlat) ** 2)
    sqrtmagic = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((a * (1.0 - ee)) / (magic * sqrtmagic) * math.pi)
    dlon = (dlon * 180.0) / (a / sqrtmagic * math.cos(radlat) * math.pi)
    return lat + dlat, lon + dlon


def gcj02_to_wgs84(glat: float, glon: float) -> Tuple[float, float]:
    if _outside_china(glat, glon):
        return glat, glon
    lat, lon = glat, glon
    for _ in range(8):
        mlat, mlon = wgs84_to_gcj02(lat, lon)
        dlat = glat - mlat
        dlon = glon - mlon
        lat += dlat
        lon += dlon
        if abs(dlat) < 1e-10 and abs(dlon) < 1e-10:
            break
    return lat, lon


def _load_default_projector() -> LocalENUProjector:
    origin_file = Path(__file__).resolve().parent.parent / "processed" / "site_origin.json"
    if origin_file.exists():
        try:
            info = json.loads(origin_file.read_text(encoding="utf-8"))
            if "origin_lat" in info and "origin_lon" in info:
                return LocalENUProjector(info["origin_lat"], info["origin_lon"])
        except Exception:
            pass
    return LocalENUProjector(DEFAULT_LAT0, DEFAULT_LON0)


DEFAULT_PROJECTOR = _load_default_projector()
