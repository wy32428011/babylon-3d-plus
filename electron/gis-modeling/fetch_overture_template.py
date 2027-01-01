# -*- coding: utf-8 -*-
"""
fetch_overture_template.py — Overture Maps STAC 分片精准检索脚本（DuckDB httpfs + spatial）。
自动解析 STAC manifest.geojson，只查询与目标项目 BBOX 相交的 1~2 个 S3 parquet 分片。
支持 Parquet（默认）与标准 GeoJSON（--format geojson，供编辑器主进程直接零依赖合并建模）两种输出格式。

用法：
  python -I -X utf8 fetch_overture_template.py <lon_min> <lat_min> <lon_max> <lat_max> <out_path> [building|water|place|segment] [--format parquet|geojson] [--release <ver>]
"""
import json
import sys
import urllib.request
from pathlib import Path

OVERTURE_RELEASES = (
    "2026-12-16.0",
    "2026-04-15.0",
    "2026-03-18.0",
    "2026-02-18.0",
    "2025-12-17.0",
)


def _sql_quote(value: str) -> str:
    return "'" + str(value).replace("'", "''") + "'"


def _discover_latest_stac_releases():
    """从 Overture STAC catalog.json 动态发现最新 release 列表，网络失败时静默返回空列表走预置回退。"""
    try:
        with urllib.request.urlopen("https://stac.overturemaps.org/catalog.json", timeout=10) as resp:
            cat = json.loads(resp.read().decode("utf-8"))
        found = []
        for lk in cat.get("links", []):
            if lk.get("rel") != "child":
                continue
            href = str(lk.get("href") or "").strip()
            rel = href.lstrip("./").split("/")[0]
            if rel and len(rel) >= 10 and rel[0].isdigit() and rel not in found:
                found.append(rel)
        found.sort(reverse=True)
        return found[:4]
    except Exception:
        return []


def _fetch_manifest(preferred_release: str = ""):
    candidates = [preferred_release] if preferred_release else []
    if not preferred_release:
        for rel in _discover_latest_stac_releases():
            if rel not in candidates:
                candidates.append(rel)
    for rel in OVERTURE_RELEASES:
        if rel not in candidates:
            candidates.append(rel)
    last_err = None
    for rel in candidates:
        url = f"https://stac.overturemaps.org/{rel}/manifest.geojson"
        try:
            with urllib.request.urlopen(url, timeout=25) as resp:
                return rel, json.loads(resp.read().decode("utf-8"))
        except Exception as err:
            last_err = err
    raise RuntimeError(f"Unable to fetch Overture STAC manifest: {last_err}")


def _build_select_sql(files: str, bbox, ovt_type: str, as_geojson: bool) -> str:
    geom_expr = "ST_AsGeoJSON(geometry) AS geojson" if as_geojson else "ST_AsWKB(geometry) AS wkb"
    where_clause = (
        f"WHERE bbox.xmin <= {bbox[2]} AND bbox.xmax >= {bbox[0]} "
        f"AND bbox.ymin <= {bbox[3]} AND bbox.ymax >= {bbox[1]}"
    )
    if ovt_type == "building":
        return f"""
          SELECT id, {geom_expr}, height, num_floors,
                 CAST(class AS VARCHAR) AS bclass, CAST(subtype AS VARCHAR) AS subtype,
                 names.primary AS name, roof_shape, roof_color, facade_color
          FROM read_parquet({files})
          {where_clause}
          LIMIT 6000
        """
    if ovt_type == "water":
        return f"""
          SELECT id, {geom_expr}, CAST(class AS VARCHAR) AS wclass,
                 CAST(subtype AS VARCHAR) AS subtype, names.primary AS name
          FROM read_parquet({files})
          {where_clause}
          LIMIT 1500
        """
    return f"""
      SELECT id, {geom_expr}, names.primary AS name
      FROM read_parquet({files})
      {where_clause}
      LIMIT 2000
    """


def query_overture(bbox, out_path_posix: str, ovt_type: str = "building", out_format: str = "parquet", release: str = ""):
    import duckdb

    used_release, mf = _fetch_manifest(release)
    shards = []
    for feat in mf.get("features", []):
        p = feat.get("properties", {})
        if p.get("ovt_type") != ovt_type:
            continue
        fb = feat.get("bbox")
        if fb and not (fb[2] < bbox[0] or fb[0] > bbox[2] or fb[3] < bbox[1] or fb[1] > bbox[3]):
            shards.append("s3://overturemaps-us-west-2/" + p["rel_path"])

    if not shards:
        if out_format == "geojson":
            Path(out_path_posix).parent.mkdir(parents=True, exist_ok=True)
            Path(out_path_posix).write_text(
                json.dumps({"type": "FeatureCollection", "features": []}, ensure_ascii=False),
                encoding="utf-8",
            )
        print(f"No Overture {ovt_type} shards intersect bbox {bbox} (release={used_release})")
        return 0

    con = duckdb.connect()
    try:
        con.execute("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;")
        con.execute("SET s3_region='us-west-2'; SET http_timeout=180000; SET threads=8;")
        files = "[" + ",".join(_sql_quote(s) for s in shards) + "]"

        if out_format == "geojson":
            sql = _build_select_sql(files, bbox, ovt_type, as_geojson=True)
            rows = con.execute(sql).fetchall()
            cols = [d[0] for d in con.description]
            features = []
            for row in rows:
                rec = dict(zip(cols, row))
                raw_geom = rec.pop("geojson", None)
                if not raw_geom:
                    continue
                try:
                    geom = json.loads(raw_geom)
                except Exception:
                    continue
                props = {k: v for k, v in rec.items() if v is not None}
                props["_overture_type"] = ovt_type
                if ovt_type == "building" and "building" not in props:
                    props["building"] = props.get("bclass") or props.get("subtype") or "yes"
                elif ovt_type == "water":
                    props["natural"] = "water"
                features.append({
                    "type": "Feature",
                    "id": str(rec.get("id") or len(features) + 1),
                    "properties": props,
                    "geometry": geom,
                })
            out_file = Path(out_path_posix)
            out_file.parent.mkdir(parents=True, exist_ok=True)
            out_file.write_text(
                json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False),
                encoding="utf-8",
            )
            print(f"Exported {len(features)} Overture {ovt_type} features ({used_release}) -> {out_path_posix}")
            return len(features)

        sql = _build_select_sql(files, bbox, ovt_type, as_geojson=False)
        con.execute(f"COPY ({sql}) TO {_sql_quote(out_path_posix)} (FORMAT PARQUET)")
        print(f"Exported Overture {ovt_type} from {len(shards)} shard(s) ({used_release}) -> {out_path_posix}")
        return len(shards)
    finally:
        con.close()


if __name__ == "__main__":
    raw = sys.argv[1:]
    out_format = "parquet"
    release = ""
    pos = []
    idx = 0
    while idx < len(raw):
        if raw[idx] == "--format" and idx + 1 < len(raw):
            out_format = raw[idx + 1].strip().lower()
            idx += 2
        elif raw[idx] == "--release" and idx + 1 < len(raw):
            release = raw[idx + 1].strip()
            idx += 2
        else:
            pos.append(raw[idx])
            idx += 1
    if len(pos) < 5:
        print("Usage: python fetch_overture_template.py <lon_min> <lat_min> <lon_max> <lat_max> <out_path> [ovt_type] [--format parquet|geojson]")
        sys.exit(2)
    bbox = (float(pos[0]), float(pos[1]), float(pos[2]), float(pos[3]))
    ovt_type = pos[5] if len(pos) >= 6 else "building"
    query_overture(bbox, pos[4].replace("\\", "/"), ovt_type, out_format=out_format, release=release)
