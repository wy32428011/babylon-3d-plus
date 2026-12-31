import type { GisBasemapProviderKind, GisCoordinateSystem } from '../../../electron/shared/sceneGisContract.ts';

export type GisBasemapPreset = {
  readonly id: string;
  readonly label: string;
  readonly providerKind: GisBasemapProviderKind;
  readonly crs: GisCoordinateSystem;
  readonly urlTemplate: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly description: string;
};

export const GIS_BASEMAP_PRESETS: readonly GisBasemapPreset[] = Object.freeze([
  {
    id: 'osm-dark',
    label: '暗色科技矢量底图（Carto Dark）',
    providerKind: 'online-xyz',
    crs: 'WGS84',
    urlTemplate: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
    minZoom: 1,
    maxZoom: 19,
    description: 'WGS-84 暗色底图，适合工业数字孪生深色背景。',
  },
  {
    id: 'osm-standard',
    label: '标准矢量底图（OpenStreetMap）',
    providerKind: 'online-xyz',
    crs: 'WGS84',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    minZoom: 1,
    maxZoom: 19,
    description: 'WGS-84 公共开源路网底图。',
  },
  {
    id: 'amap-sat',
    label: '高德卫星影像（GCJ-02）',
    providerKind: 'online-xyz',
    crs: 'GCJ02',
    urlTemplate: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
    minZoom: 3,
    maxZoom: 18,
    description: 'GCJ-02 坐标系卫星影像，自动与 WGS-84 锚点双向纠偏。',
  },
  {
    id: 'tianditu-img',
    label: '天地图影像模板（需替换 tk）',
    providerKind: 'online-xyz',
    crs: 'WGS84',
    urlTemplate: 'https://t{s}.tianditu.gov.cn/img_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=img&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=YOUR_TIANDITU_TOKEN',
    minZoom: 1,
    maxZoom: 18,
    description: '国家地理信息公共服务平台 WGS-84 影像底图（需填入业务 tk）。',
  },
  {
    id: 'platform-relative',
    label: '中台 / 同源内网相对路径瓦片',
    providerKind: 'platform-relative-xyz',
    crs: 'WGS84',
    urlTemplate: '/tiles/{z}/{x}/{y}.png',
    minZoom: 1,
    maxZoom: 19,
    description: '适用于纯内网部署，从同源静态网关或数据中台加载瓦片。',
  },
  {
    id: 'custom',
    label: '自定义模板 / 本地离线目录',
    providerKind: 'online-xyz',
    crs: 'WGS84',
    urlTemplate: '',
    minZoom: 1,
    maxZoom: 19,
    description: '自行填写 HTTP(S) 模板、内网相对路径或选择桌面本地 XYZ 目录。',
  },
]);
