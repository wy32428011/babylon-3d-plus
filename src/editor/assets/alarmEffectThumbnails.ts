const SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="320" viewBox="0 0 220 160" fill="none">' +
  '<defs>' +
  '<linearGradient id="bgGrad" x1="0" y1="0" x2="220" y2="160" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#061221"/><stop offset="50%" stop-color="#0b1f35"/><stop offset="100%" stop-color="#092338"/>' +
  '</linearGradient>';

const COMMON_DEFS_TAIL =
  '<linearGradient id="floorFill" x1="110" y1="76" x2="110" y2="154" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#0e2940" stop-opacity="0.72"/><stop offset="100%" stop-color="#143a52" stop-opacity="0.92"/>' +
  '</linearGradient>' +
  '<filter id="glowSoft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4.2" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
  '<filter id="glowTight" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.0" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
  '<filter id="glowWide" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="6.5"/></filter>' +
  '<filter id="blurMed" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3.4"/></filter>';

const COMMON_STAGE =
  '</defs>' +
  '<rect width="220" height="160" fill="url(#bgGrad)"/>' +
  '<rect width="220" height="160" fill="url(#ambientGlow)"/>' +
  '<g fill="#7dd3fc" opacity="0.28"><circle cx="28" cy="25" r="0.95"/><circle cx="193" cy="24" r="1.05"/><circle cx="43" cy="47" r="0.8"/><circle cx="197" cy="63" r="0.85"/></g>' +
  '<g stroke="#2c7a96" stroke-width="1.2" stroke-linecap="round" opacity="0.72"><path d="M10 21 V10 H23"/><path d="M210 21 V10 H197"/><path d="M10 139 V150 H23"/><path d="M210 139 V150 H197"/></g>' +
  '<g opacity="1"><path d="M12 115 L110 77 L208 115 L110 153 Z" fill="url(#floorFill)" stroke="#29647d" stroke-width="0.9"/><g stroke="#295f78" stroke-width="0.65" opacity="0.62"><path d="M36.5 124.5 L134.5 86.5"/><path d="M61 134 L159 96"/><path d="M85.5 143.5 L183.5 105.5"/><path d="M36.5 105.5 L134.5 143.5"/><path d="M61 96 L159 134"/><path d="M85.5 86.5 L183.5 124.5"/></g></g>';

type AmbientConfig = readonly [cy: string, c0: string, o0: string, c1: string];

function renderAmbientGlow([cy, c0, o0, c1]: AmbientConfig): string {
  return (
    `<radialGradient id="ambientGlow" cx="50%" cy="${cy}" r="54%">` +
    `<stop offset="0%" stop-color="${c0}" stop-opacity="${o0}"/>` +
    `<stop offset="52%" stop-color="${c1}" stop-opacity="0.1"/>` +
    `<stop offset="100%" stop-color="#061221" stop-opacity="0"/>` +
    `</radialGradient>`
  );
}

const MODEL_OUTLINE_PATH =
  'M108 42.7 L126 50 L126 60 L146 68 L146 106.5 L110 121 L74 106.5 L74 68 L90 61.5 L90 50 Z';

const ALARM_ZONE_SEGMENTS = [
  ['M173.8 107.9 A64 23.5 0 0 1 166.5 117', '#ef4444'],
  ['M158.6 121.3 A64 23.5 0 0 1 138.1 127.1', '#fb923c'],
  ['M124.8 128.9 A64 23.5 0 0 1 98.9 129.1', '#ef4444'],
  ['M85.4 127.7 A64 23.5 0 0 1 64 122.3', '#fb923c'],
  ['M55.4 118.2 A64 23.5 0 0 1 46.6 109.3', '#ef4444'],
  ['M46.2 104.1 A64 23.5 0 0 1 53.5 95', '#fb923c'],
  ['M61.4 90.7 A64 23.5 0 0 1 81.9 84.9', '#ef4444'],
  ['M95.2 83.1 A64 23.5 0 0 1 121.1 82.9', '#fb923c'],
  ['M134.6 84.3 A64 23.5 0 0 1 156 89.7', '#ef4444'],
  ['M164.6 93.8 A64 23.5 0 0 1 173.4 102.7', '#fb923c'],
]
  .map(([d, stroke]) => `<path d="${d}" stroke="${stroke}" stroke-width="5.6" stroke-linecap="butt"/>`)
  .join('');

const ALARM_ZONE_TRIANGLE = 'M110 88 L135 113.5 Q136.5 115.5 133.5 115.5 H86.5 Q83.5 115.5 85 113.5 Z';

const ALARM_ROUTE_PATH = 'M48 112 L88 127.6 Q94 130 100 127.6 L157 105.5';
const ALARM_ROUTE_ARROW = '<path d="M-5.5 -4.8 L5.2 0 L-5.5 4.8 L-2.2 0 Z"/>';

interface AlarmThumbnailSpec {
  ambient: AmbientConfig;
  defs: string;
  body: string;
}

const ALARM_THUMBNAIL_SPECS: Record<string, AlarmThumbnailSpec> = {
  'model-color': {
    ambient: ['54%', '#f97316', '0.26', '#dc2626'],
    defs:
      '<radialGradient id="floorHeat" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fb923c" stop-opacity="0.46"/><stop offset="55%" stop-color="#ef4444" stop-opacity="0.18"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="redTop" x1="76" y1="45" x2="144" y2="75" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fed7aa"/><stop offset="45%" stop-color="#fb923c"/><stop offset="100%" stop-color="#ea580c"/></linearGradient>' +
      '<linearGradient id="redLeft" x1="76" y1="62" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#dc2626"/><stop offset="100%" stop-color="#7f1d1d"/></linearGradient>' +
      '<linearGradient id="redRight" x1="144" y1="62" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f97316"/><stop offset="55%" stop-color="#ef4444"/><stop offset="100%" stop-color="#991b1b"/></linearGradient>' +
      '<linearGradient id="capTop" x1="88" y1="44" x2="116" y2="60" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ffedd5"/><stop offset="100%" stop-color="#fb923c"/></linearGradient>' +
      '<radialGradient id="colorOrb" cx="35%" cy="35%" r="65%"><stop offset="0%" stop-color="#fef3c7"/><stop offset="48%" stop-color="#fb923c"/><stop offset="100%" stop-color="#dc2626"/></radialGradient>',
    body:
      '<ellipse cx="110" cy="113" rx="64" ry="22.5" fill="url(#floorHeat)"/>' +
      '<ellipse cx="110" cy="113" rx="49" ry="17" stroke="#fb923c" stroke-width="1.2" opacity="0.45"/>' +
      '<ellipse cx="110" cy="84" rx="44" ry="34" fill="#ef4444" opacity="0.24" filter="url(#glowWide)"/>' +
      '<g>' +
      '<path d="M72.8 107.9 L110 122.5 L110 128.6 L72.8 114 Z" fill="url(#redLeft)" stroke="#fca5a5" stroke-width="1.08" stroke-linejoin="round"/>' +
      '<path d="M147.2 107.9 L110 122.5 L110 128.6 L147.2 114 Z" fill="url(#redRight)" stroke="#fca5a5" stroke-width="1.08" stroke-linejoin="round"/>' +
      '<path d="M110 93.3 L147.2 107.9 L110 122.5 L72.8 107.9 Z" fill="url(#redRight)" stroke="#fca5a5" stroke-width="1.08" stroke-linejoin="round"/>' +
      '<path d="M75.6 65.7 L110 79.2 L110 121.4 L75.6 107.9 Z" fill="url(#redLeft)" stroke="#fca5a5" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M144.4 65.7 L110 79.2 L110 121.4 L144.4 107.9 Z" fill="url(#redRight)" stroke="#fca5a5" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M110 52.2 L144.4 65.7 L110 79.2 L75.6 65.7 Z" fill="url(#redTop)" stroke="#ffedd5" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<g stroke="#fed7aa" stroke-width="1.2" stroke-linecap="round" opacity="0.65"><path d="M85.2 83 L102.4 89.8"/><path d="M85.2 91.3 L102.4 98.1"/><path d="M85.2 99.7 L102.4 106.4"/><path d="M117.6 88.1 L136.8 80.5 L136.8 104.1 L117.6 111.7 Z" fill="none" stroke-linejoin="round"/></g>' +
      '<path d="M88.7 52.7 L103.8 58.7 L103.8 69.2 L88.7 63.3 Z" fill="url(#redLeft)" stroke="#fca5a5" stroke-width="1.08" stroke-linejoin="round"/>' +
      '<path d="M118.9 52.7 L103.8 58.7 L103.8 69.2 L118.9 63.3 Z" fill="url(#redRight)" stroke="#fca5a5" stroke-width="1.08" stroke-linejoin="round"/>' +
      '<path d="M103.8 46.7 L118.9 52.7 L103.8 58.7 L88.7 52.7 Z" fill="url(#capTop)" stroke="#ffedd5" stroke-width="1.08" stroke-linejoin="round"/>' +
      '<ellipse cx="125.8" cy="65.2" rx="3.7" ry="1.7" fill="#fef08a" opacity="0.92"/>' +
      '</g>' +
      '<g transform="translate(164, 46)"><circle r="13" fill="#f97316" opacity="0.22" filter="url(#glowSoft)"/><circle r="7.5" fill="url(#colorOrb)" stroke="#ffedd5" stroke-width="1.2"/><circle cx="-11" cy="8" r="3.4" fill="#ef4444" stroke="#fecaca" stroke-width="0.9"/><circle cx="-2.5" cy="14" r="2.6" fill="#fb923c" stroke="#fed7aa" stroke-width="0.8"/></g>',
  },
  'model-flash': {
    ambient: ['54%', '#fb923c', '0.3', '#ef4444'],
    defs:
      '<radialGradient id="flashCoreGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fffbeb" stop-opacity="0.75"/><stop offset="35%" stop-color="#fb923c" stop-opacity="0.38"/><stop offset="72%" stop-color="#ef4444" stop-opacity="0.14"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="flashTop" x1="80" y1="48" x2="140" y2="76" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ffffff"/><stop offset="55%" stop-color="#fef08a"/><stop offset="100%" stop-color="#fb923c"/></linearGradient>' +
      '<linearGradient id="flashLeft" x1="78" y1="68" x2="110" y2="115" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c"/><stop offset="55%" stop-color="#ef4444"/><stop offset="100%" stop-color="#991b1b"/></linearGradient>' +
      '<linearGradient id="flashRight" x1="142" y1="68" x2="110" y2="115" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fde047"/><stop offset="50%" stop-color="#f97316"/><stop offset="100%" stop-color="#dc2626"/></linearGradient>',
    body:
      '<ellipse cx="110" cy="114" rx="58" ry="20" fill="#fb923c" opacity="0.22" filter="url(#glowSoft)"/>' +
      '<circle cx="110" cy="83" r="56" fill="url(#flashCoreGlow)"/>' +
      '<g filter="url(#glowSoft)" opacity="0.88"><path d="M56 42 L80 62 L73 67 Z" fill="#fb923c"/><path d="M164 42 L140 62 L147 67 Z" fill="#fb923c"/><path d="M52 115 L77 97 L73 91 Z" fill="#ef4444"/><path d="M168 115 L143 97 L147 91 Z" fill="#ef4444"/><path d="M110 18 L113.2 42 L106.8 42 Z" fill="#fde047"/><path d="M36 78 L66 74.5 L66 81.5 Z" fill="#fb923c"/><path d="M184 78 L154 74.5 L154 81.5 Z" fill="#fb923c"/></g>' +
      '<g filter="url(#glowTight)"><g>' +
      '<path d="M78.5 106.8 L110 119.2 L110 124.4 L78.5 112 Z" fill="url(#flashLeft)" stroke="#fef3c7" stroke-width="1.125" stroke-linejoin="round"/>' +
      '<path d="M141.5 106.8 L110 119.2 L110 124.4 L141.5 112 Z" fill="url(#flashRight)" stroke="#fef3c7" stroke-width="1.125" stroke-linejoin="round"/>' +
      '<path d="M110 94.4 L141.5 106.8 L110 119.2 L78.5 106.8 Z" fill="url(#flashRight)" stroke="#fef3c7" stroke-width="1.125" stroke-linejoin="round"/>' +
      '<path d="M80.9 71.1 L110 82.6 L110 118.3 L80.9 106.8 Z" fill="url(#flashLeft)" stroke="#fef3c7" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<path d="M139.1 71.1 L110 82.6 L110 118.3 L139.1 106.8 Z" fill="url(#flashRight)" stroke="#fef3c7" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<path d="M110 59.6 L139.1 71.1 L110 82.6 L80.9 71.1 Z" fill="url(#flashTop)" stroke="#ffffff" stroke-width="1.25" stroke-linejoin="round"/>' +
      '<g stroke="#fffbeb" stroke-width="1" stroke-linecap="round" opacity="0.72"><path d="M89 85.8 L103.6 91.5"/><path d="M89 92.8 L103.6 98.5"/><path d="M89 99.9 L103.6 105.6"/><path d="M116.4 90 L132.7 83.6 L132.7 103.6 L116.4 110 Z" fill="none" stroke-linejoin="round"/></g>' +
      '<path d="M91.9 60.1 L104.8 65.1 L104.8 74.1 L91.9 69 Z" fill="url(#flashLeft)" stroke="#fef3c7" stroke-width="1.125" stroke-linejoin="round"/>' +
      '<path d="M117.6 60.1 L104.8 65.1 L104.8 74.1 L117.6 69 Z" fill="url(#flashRight)" stroke="#fef3c7" stroke-width="1.125" stroke-linejoin="round"/>' +
      '<path d="M104.8 55.1 L117.6 60.1 L104.8 65.1 L91.9 60.1 Z" fill="#ffffff" stroke="#ffffff" stroke-width="1.125" stroke-linejoin="round"/>' +
      '<ellipse cx="123.4" cy="70.7" rx="3.1" ry="1.4" fill="#ffffff" opacity="0.92"/>' +
      '</g></g>' +
      '<g><path d="M110 16 L112.2 42 L110 47 L107.8 42 Z" fill="#fffbeb"/><path d="M32 78 L65 75.8 L70 78 L65 80.2 Z" fill="#fef08a"/><path d="M188 78 L155 75.8 L150 78 L155 80.2 Z" fill="#fef08a"/><path d="M52 40 L79 59 L75 63 Z" fill="#ffedd5"/><path d="M168 40 L141 59 L145 63 Z" fill="#ffedd5"/><path d="M46 116 L71 97 L68 94 Z" fill="#fed7aa"/><path d="M174 116 L149 97 L152 94 Z" fill="#fed7aa"/><g transform="translate(136, 56)"><path d="M0 -13 L2.2 -2.2 L13 0 L2.2 2.2 L0 13 L-2.2 2.2 L-13 0 L-2.2 -2.2 Z" fill="#ffffff" filter="url(#glowTight)"/><circle r="2.8" fill="#ffffff"/></g><g transform="translate(76, 84)"><path d="M0 -7.5 L1.4 -1.4 L7.5 0 L1.4 1.4 L0 7.5 L-1.4 1.4 L-7.5 0 L-1.4 -1.4 Z" fill="#fef3c7" opacity="0.92"/></g></g>',
  },
  'breathing-ring': {
    ambient: ['66%', '#ef4444', '0.24', '#fb923c'],
    defs:
      '<radialGradient id="breathDisc" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fde68a" stop-opacity="0.34"/><stop offset="40%" stop-color="#fb923c" stop-opacity="0.32"/><stop offset="72%" stop-color="#ef4444" stop-opacity="0.16"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="breathCurtain" x1="110" y1="82" x2="110" y2="115" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c" stop-opacity="0"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0.28"/></linearGradient>' +
      '<linearGradient id="steelTop" x1="85" y1="54" x2="135" y2="78" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#6096b4"/><stop offset="100%" stop-color="#355e78"/></linearGradient>' +
      '<linearGradient id="steelLeft" x1="85" y1="68" x2="110" y2="108" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#23435a"/><stop offset="100%" stop-color="#112536"/></linearGradient>' +
      '<linearGradient id="steelRight" x1="135" y1="68" x2="110" y2="108" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#35607a"/><stop offset="100%" stop-color="#1b374d"/></linearGradient>' +
      '<linearGradient id="ringStrokeGrad" x1="40" y1="114" x2="180" y2="114" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ef4444"/><stop offset="50%" stop-color="#fb923c"/><stop offset="100%" stop-color="#ef4444"/></linearGradient>',
    body:
      '<ellipse cx="110" cy="113" rx="76" ry="27" fill="url(#breathDisc)"/>' +
      '<ellipse cx="110" cy="113" rx="68" ry="24" stroke="#ef4444" stroke-width="6" opacity="0.22" filter="url(#glowWide)"/>' +
      '<ellipse cx="110" cy="113" rx="64" ry="22.4" stroke="#f97316" stroke-width="2.1" opacity="0.58"/>' +
      '<ellipse cx="110" cy="113" rx="50" ry="17.5" stroke="#fb923c" stroke-width="4.5" opacity="0.34" filter="url(#glowSoft)"/>' +
      '<ellipse cx="110" cy="113" rx="50" ry="17.5" stroke="url(#ringStrokeGrad)" stroke-width="2.6" filter="url(#glowTight)"/>' +
      '<ellipse cx="110" cy="113" rx="35" ry="12.2" stroke="#fed7aa" stroke-width="1.9" opacity="0.88" filter="url(#glowTight)"/>' +
      '<path d="M60 113 A50 17.5 0 0 1 160 113 L160 93 A50 17.5 0 0 0 60 93 Z" fill="url(#breathCurtain)" opacity="0.5"/>' +
      '<g>' +
      '<path d="M83.9 104.7 L110 115 L110 119.3 L83.9 109 Z" fill="url(#steelLeft)" stroke="#7ab8d4" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M136.1 104.7 L110 115 L110 119.3 L136.1 109 Z" fill="url(#steelRight)" stroke="#7ab8d4" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M110 94.4 L136.1 104.7 L110 115 L83.9 104.7 Z" fill="url(#steelRight)" stroke="#7ab8d4" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M85.8 75.1 L110 84.6 L110 114.2 L85.8 104.7 Z" fill="url(#steelLeft)" stroke="#7ab8d4" stroke-width="1" stroke-linejoin="round"/>' +
      '<path d="M134.2 75.1 L110 84.6 L110 114.2 L134.2 104.7 Z" fill="url(#steelRight)" stroke="#7ab8d4" stroke-width="1" stroke-linejoin="round"/>' +
      '<path d="M110 65.6 L134.2 75.1 L110 84.6 L85.8 75.1 Z" fill="url(#steelTop)" stroke="#b2e1f5" stroke-width="1" stroke-linejoin="round"/>' +
      '<g stroke="#92cce6" stroke-width="0.8" stroke-linecap="round" opacity="0.5"><path d="M92.6 87.2 L104.7 92"/><path d="M92.6 93.1 L104.7 97.8"/><path d="M92.6 98.9 L104.7 103.7"/><path d="M115.3 90.8 L128.9 85.5 L128.9 102.1 L115.3 107.4 Z" fill="none" stroke-linejoin="round"/></g>' +
      '<path d="M95 65.9 L105.6 70.1 L105.6 77.5 L95 73.4 Z" fill="url(#steelLeft)" stroke="#7ab8d4" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M116.3 65.9 L105.6 70.1 L105.6 77.5 L116.3 73.4 Z" fill="url(#steelRight)" stroke="#7ab8d4" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M105.6 61.7 L116.3 65.9 L105.6 70.1 L95 65.9 Z" fill="url(#steelTop)" stroke="#b2e1f5" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<ellipse cx="121.1" cy="74.7" rx="2.6" ry="1.2" fill="#fb923c" opacity="0.92"/>' +
      '</g>' +
      '<path d="M60 113 A50 17.5 0 0 0 160 113" stroke="#fb923c" stroke-width="5" opacity="0.34" filter="url(#glowSoft)"/>' +
      '<path d="M60 113 A50 17.5 0 0 0 160 113" stroke="#fed7aa" stroke-width="2.1" opacity="0.92"/>' +
      '<path d="M75 113 A35 12.2 0 0 0 145 113" stroke="#fff7ed" stroke-width="1.35" opacity="0.88"/>' +
      '<path d="M46 113 A64 22.4 0 0 0 174 113" stroke="#ef4444" stroke-width="1.6" stroke-dasharray="14 6" opacity="0.65"/>',
  },
  'model-outline': {
    ambient: ['54%', '#ff5733', '0.22', '#0ea5e9'],
    defs:
      '<linearGradient id="darkTop" x1="74" y1="45" x2="146" y2="76" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#1e3a52"/><stop offset="100%" stop-color="#12273a"/></linearGradient>' +
      '<linearGradient id="darkLeft" x1="74" y1="62" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#102233"/><stop offset="100%" stop-color="#08131f"/></linearGradient>' +
      '<linearGradient id="darkRight" x1="146" y1="62" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#163046"/><stop offset="100%" stop-color="#0b1a29"/></linearGradient>' +
      '<linearGradient id="outlineGrad" x1="70" y1="40" x2="150" y2="124" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fde047"/><stop offset="45%" stop-color="#fb923c"/><stop offset="100%" stop-color="#ef4444"/></linearGradient>',
    body:
      '<ellipse cx="110" cy="116" rx="46" ry="16" fill="#040b14" opacity="0.72"/>' +
      '<ellipse cx="110" cy="116" rx="52" ry="18" stroke="#fb923c" stroke-width="1" opacity="0.32"/>' +
      '<g>' +
      '<path d="M74 68 L110 82.5 L110 121 L74 106.5 Z" fill="url(#darkLeft)" stroke="#234863" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M146 68 L110 82.5 L110 121 L146 106.5 Z" fill="url(#darkRight)" stroke="#234863" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M110 53.5 L146 68 L110 82.5 L74 68 Z" fill="url(#darkTop)" stroke="#2c5978" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<path d="M90 50 L108 57.3 L108 67.5 L90 60.2 Z" fill="url(#darkLeft)" stroke="#234863" stroke-width="0.85" stroke-linejoin="round"/>' +
      '<path d="M126 50 L108 57.3 L108 67.5 L126 60.2 Z" fill="url(#darkRight)" stroke="#234863" stroke-width="0.85" stroke-linejoin="round"/>' +
      '<path d="M108 42.7 L126 50 L108 57.3 L90 50 Z" fill="url(#darkTop)" stroke="#2c5978" stroke-width="0.85" stroke-linejoin="round"/>' +
      '<g stroke="#346687" stroke-width="0.95" opacity="0.68"><path d="M81 80 L101 88 M81 88 L101 96 M81 96 L101 104"/><path d="M118 88 L138 80 V102 L118 110 Z" fill="none"/></g>' +
      '</g>' +
      `<g fill="none" stroke-linejoin="round" stroke-linecap="round">` +
      `<path d="${MODEL_OUTLINE_PATH}" stroke="#ef4444" stroke-width="8" opacity="0.56" filter="url(#glowSoft)"/>` +
      `<path d="${MODEL_OUTLINE_PATH}" stroke="url(#outlineGrad)" stroke-width="3.8" filter="url(#glowTight)"/>` +
      `<path d="${MODEL_OUTLINE_PATH}" stroke="#fff7ed" stroke-width="1.45" opacity="0.98"/>` +
      `<path d="M108 38 L130.5 47 L130.5 56.8 L151 65 L151 109.2 L110 125.8 L69 109.2 L69 65 L85.5 58.4 L85.5 47 Z" stroke="#fb923c" stroke-width="0.9" stroke-dasharray="5 4" opacity="0.38"/>` +
      `</g>`,
  },
  'warning-beacon': {
    ambient: ['44%', '#ef4444', '0.28', '#f59e0b'],
    defs:
      '<linearGradient id="beamLeft" x1="106" y1="54" x2="18" y2="38" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fef08a" stop-opacity="0.82"/><stop offset="32%" stop-color="#fb923c" stop-opacity="0.52"/><stop offset="72%" stop-color="#ef4444" stop-opacity="0.18"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="beamRight" x1="114" y1="54" x2="202" y2="38" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fef08a" stop-opacity="0.82"/><stop offset="32%" stop-color="#fb923c" stop-opacity="0.52"/><stop offset="72%" stop-color="#ef4444" stop-opacity="0.18"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="domeGrad" x1="90" y1="34" x2="130" y2="86" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fca5a5" stop-opacity="0.92"/><stop offset="38%" stop-color="#ef4444" stop-opacity="0.88"/><stop offset="85%" stop-color="#991b1b" stop-opacity="0.95"/><stop offset="100%" stop-color="#7f1d1d" stop-opacity="0.96"/></linearGradient>' +
      '<linearGradient id="metalBase" x1="80" y1="90" x2="140" y2="112" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#587b94"/><stop offset="45%" stop-color="#29455c"/><stop offset="100%" stop-color="#132536"/></linearGradient>' +
      '<linearGradient id="metalRing" x1="84" y1="84" x2="136" y2="96" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#94b8cf"/><stop offset="50%" stop-color="#486d87"/><stop offset="100%" stop-color="#1e384d"/></linearGradient>' +
      '<radialGradient id="beaconCore" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffffff"/><stop offset="45%" stop-color="#fde047"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>',
    body:
      '<ellipse cx="110" cy="115" rx="62" ry="21" fill="#ef4444" opacity="0.22" filter="url(#glowSoft)"/>' +
      '<ellipse cx="110" cy="115" rx="46" ry="15.5" stroke="#fb923c" stroke-width="1.2" stroke-dasharray="6 4" opacity="0.58"/>' +
      '<g><path d="M108 55 L16 26 L16 74 L108 61 Z" fill="url(#beamLeft)"/><path d="M112 55 L204 26 L204 74 L112 61 Z" fill="url(#beamRight)"/><path d="M107 58 L26 42" stroke="#fed7aa" stroke-width="1.4" opacity="0.55"/><path d="M113 58 L194 42" stroke="#fed7aa" stroke-width="1.4" opacity="0.55"/></g>' +
      '<g><path d="M77 104 L77 112 A33 11.5 0 0 0 143 112 L143 104 Z" fill="url(#metalBase)" stroke="#6896b3" stroke-width="1"/><ellipse cx="110" cy="104" rx="33" ry="11.5" fill="#32556e" stroke="#85b5d1" stroke-width="1"/><path d="M84 87 L84 102 A26 9 0 0 0 136 102 L136 87 Z" fill="url(#metalRing)" stroke="#7daac4" stroke-width="1"/><ellipse cx="110" cy="87" rx="26" ry="9" fill="#466f8a" stroke="#a6d2eb" stroke-width="1"/><circle cx="85" cy="106" r="1.4" fill="#9ccae3"/><circle cx="110" cy="111.5" r="1.4" fill="#9ccae3"/><circle cx="135" cy="106" r="1.4" fill="#9ccae3"/></g>' +
      '<g><ellipse cx="110" cy="60" rx="30" ry="30" fill="#ef4444" opacity="0.34" filter="url(#glowWide)"/><path d="M88 86 V54 C88 37, 132 37, 132 54 V86 A22 7.6 0 0 1 88 86 Z" fill="url(#domeGrad)" stroke="#fca5a5" stroke-width="1.2"/><ellipse cx="110" cy="58" rx="14" ry="16" fill="url(#beaconCore)" filter="url(#glowTight)"/><path d="M104 79 V50 C104 45, 116 45, 116 50 V79 Z" fill="#fef08a" opacity="0.88"/><circle cx="110" cy="57" r="6.2" fill="#ffffff" filter="url(#glowTight)"/><path d="M90 67 A20 6 0 0 0 130 67" stroke="#fecaca" stroke-width="0.9" opacity="0.45"/><path d="M90 76 A20 6 0 0 0 130 76" stroke="#fecaca" stroke-width="0.9" opacity="0.38"/><path d="M94 79 V55 C94 46, 100 42, 105 41" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" opacity="0.65"/><ellipse cx="110" cy="40.5" rx="8.5" ry="2.8" fill="#5e86a1" stroke="#c3e4f7" stroke-width="0.9"/></g>' +
      '<g opacity="0.88"><path d="M77 32 A36 10.5 0 0 1 141 29" stroke="#fde047" stroke-width="1.6" stroke-linecap="round" filter="url(#glowTight)"/><path d="M136 25.5 L143.5 29.5 L136.5 32.8" fill="none" stroke="#fffbeb" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></g>',
  },
  'alarm-icon': {
    ambient: ['40%', '#ef4444', '0.25', '#fb923c'],
    defs:
      '<linearGradient id="triFace" x1="110" y1="22" x2="110" y2="79" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c" stop-opacity="0.9"/><stop offset="48%" stop-color="#ef4444" stop-opacity="0.82"/><stop offset="100%" stop-color="#991b1b" stop-opacity="0.92"/></linearGradient>' +
      '<linearGradient id="triBorder" x1="110" y1="18" x2="110" y2="80" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fef08a"/><stop offset="50%" stop-color="#fb923c"/><stop offset="100%" stop-color="#f87171"/></linearGradient>' +
      '<linearGradient id="hoverBeam" x1="110" y1="74" x2="110" y2="100" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c" stop-opacity="0.42"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="sTop6" x1="80" y1="88" x2="140" y2="108" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#5386a3"/><stop offset="100%" stop-color="#2c536c"/></linearGradient>' +
      '<linearGradient id="sLeft6" x1="80" y1="98" x2="110" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#203e54"/><stop offset="100%" stop-color="#102333"/></linearGradient>' +
      '<linearGradient id="sRight6" x1="140" y1="98" x2="110" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#2f5770"/><stop offset="100%" stop-color="#193347"/></linearGradient>',
    body:
      '<ellipse cx="110" cy="122" rx="46" ry="14.5" fill="#071320" opacity="0.62"/>' +
      '<g>' +
      '<path d="M87.7 92.6 L110 101.4 L110 128.8 L87.7 120 Z" fill="url(#sLeft6)" stroke="#6ca9c7" stroke-width="1" stroke-linejoin="round"/>' +
      '<path d="M132.3 92.6 L110 101.4 L110 128.8 L132.3 120 Z" fill="url(#sRight6)" stroke="#6ca9c7" stroke-width="1" stroke-linejoin="round"/>' +
      '<path d="M110 83.8 L132.3 92.6 L110 101.4 L87.7 92.6 Z" fill="url(#sTop6)" stroke="#a9def5" stroke-width="1" stroke-linejoin="round"/>' +
      '<g stroke="#8ecae6" stroke-width="0.8" stroke-linecap="round" opacity="0.45"><path d="M93.9 103.9 L105.1 108.2"/><path d="M93.9 109.3 L105.1 113.6"/><path d="M93.9 114.7 L105.1 119"/><path d="M114.9 107.2 L127.4 102.2 L127.4 117.5 L114.9 122.5 Z" fill="none" stroke-linejoin="round"/></g>' +
      '<ellipse cx="120.3" cy="92.3" rx="2.4" ry="1.1" fill="#fb923c" opacity="0.92"/>' +
      '</g>' +
      '<ellipse cx="110" cy="92" rx="17" ry="6.2" fill="#ef4444" opacity="0.48" filter="url(#glowTight)"/>' +
      '<ellipse cx="110" cy="92" rx="9" ry="3.2" fill="#fed7aa" opacity="0.72"/>' +
      '<path d="M98 76 L94 92 L126 92 L122 76 Z" fill="url(#hoverBeam)"/>' +
      '<line x1="110" y1="77" x2="110" y2="91" stroke="#fb923c" stroke-width="1.1" stroke-dasharray="2.5 2.5" opacity="0.75"/>' +
      '<g><circle cx="110" cy="52" r="34" fill="#ef4444" opacity="0.3" filter="url(#glowWide)"/><path d="M113 18.5 L147 74.5 Q149 78 145 78 H81 Q77 78 79 74.5 Z" fill="#7f1d1d" stroke="#f87171" stroke-width="1" opacity="0.85"/><path d="M110 16.5 L144 73.5 Q146 77 142 77 H78 Q74 77 76 73.5 Z" fill="url(#triFace)" stroke="url(#triBorder)" stroke-width="2.6" stroke-linejoin="round" filter="url(#glowTight)"/><path d="M110 23.5 L137.5 71.5 H82.5 Z" fill="none" stroke="#ffedd5" stroke-width="0.9" opacity="0.48" stroke-linejoin="round"/><rect x="106.7" y="36" width="6.6" height="21" rx="3.3" fill="#ffffff" filter="url(#glowTight)"/><circle cx="110" cy="65.2" r="3.8" fill="#fef08a" filter="url(#glowTight)"/><circle cx="110" cy="65.2" r="2.2" fill="#ffffff"/></g>',
  },
  'light-pillar': {
    ambient: ['52%', '#fb923c', '0.28', '#ef4444'],
    defs:
      '<linearGradient id="pillarOuter" x1="110" y1="0" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c" stop-opacity="0"/><stop offset="18%" stop-color="#fb923c" stop-opacity="0.06"/><stop offset="45%" stop-color="#f97316" stop-opacity="0.24"/><stop offset="82%" stop-color="#ef4444" stop-opacity="0.46"/><stop offset="100%" stop-color="#fde047" stop-opacity="0.64"/></linearGradient>' +
      '<linearGradient id="pillarMid" x1="110" y1="0" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fef08a" stop-opacity="0"/><stop offset="22%" stop-color="#fb923c" stop-opacity="0.22"/><stop offset="56%" stop-color="#fb923c" stop-opacity="0.54"/><stop offset="88%" stop-color="#ef4444" stop-opacity="0.76"/><stop offset="100%" stop-color="#fffbeb" stop-opacity="0.94"/></linearGradient>' +
      '<linearGradient id="pillarCore" x1="110" y1="0" x2="110" y2="118" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ffffff" stop-opacity="0"/><stop offset="24%" stop-color="#fef3c7" stop-opacity="0.3"/><stop offset="56%" stop-color="#fef3c7" stop-opacity="0.8"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0.98"/></linearGradient>' +
      '<radialGradient id="pillarBaseGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fffbeb" stop-opacity="0.92"/><stop offset="32%" stop-color="#fb923c" stop-opacity="0.52"/><stop offset="70%" stop-color="#ef4444" stop-opacity="0.16"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>',
    body:
      '<g><ellipse cx="110" cy="117" rx="68" ry="24" fill="url(#pillarBaseGlow)"/><ellipse cx="110" cy="117" rx="60" ry="21" stroke="#ef4444" stroke-width="1.2" stroke-dasharray="5 5" opacity="0.62"/><ellipse cx="110" cy="117" rx="44" ry="15.2" stroke="#fb923c" stroke-width="2" opacity="0.82" filter="url(#glowTight)"/><ellipse cx="110" cy="117" rx="28" ry="9.8" fill="#fb923c" fill-opacity="0.22" stroke="#fed7aa" stroke-width="1.5"/><g stroke="#fed7aa" stroke-width="1.2" stroke-linecap="round" opacity="0.78"><path d="M56 117 H64 M156 117 H164"/><path d="M110 98 V102 M110 132 V136"/></g></g>' +
      '<g><path d="M78 0 H142 L136 117 A26 9 0 0 1 84 117 Z" fill="url(#pillarOuter)"/><path d="M92 0 H128 L125 117 A15 5.2 0 0 1 95 117 Z" fill="url(#pillarMid)"/><line x1="94" y1="22" x2="96" y2="116" stroke="#fed7aa" stroke-width="0.95" opacity="0.52"/><line x1="126" y1="22" x2="124" y2="116" stroke="#fed7aa" stroke-width="0.95" opacity="0.52"/><path d="M106 4 H114 L113.5 117 H106.5 Z" fill="url(#pillarCore)" filter="url(#glowTight)"/><line x1="110" y1="20" x2="110" y2="116" stroke="url(#pillarCore)" stroke-width="2.1"/></g>' +
      '<ellipse cx="110" cy="117" rx="14" ry="5" fill="#fffbeb" filter="url(#glowTight)"/>' +
      '<g><line x1="99" y1="86" x2="99" y2="70" stroke="#fef08a" stroke-width="1.2" stroke-linecap="round" opacity="0.72"/><line x1="121" y1="74" x2="121" y2="56" stroke="#fed7aa" stroke-width="1.2" stroke-linecap="round" opacity="0.68"/><line x1="104" y1="54" x2="104" y2="38" stroke="#ffffff" stroke-width="1" stroke-linecap="round" opacity="0.62"/><circle cx="96" cy="96" r="2.1" fill="#fef08a" filter="url(#glowTight)"/><circle cx="123" cy="88" r="1.9" fill="#fed7aa" filter="url(#glowTight)"/><circle cx="102" cy="64" r="2.3" fill="#ffffff" filter="url(#glowTight)"/><circle cx="119" cy="48" r="1.8" fill="#fef08a"/><circle cx="92" cy="52" r="1.5" fill="#fb923c"/><circle cx="128" cy="64" r="1.4" fill="#fb923c"/><circle cx="114" cy="30" r="1.7" fill="#fffbeb" opacity="0.85"/><circle cx="101" cy="24" r="1.3" fill="#fed7aa" opacity="0.72"/></g>',
  },
  'ripple-ring': {
    ambient: ['64%', '#ef4444', '0.25', '#f97316'],
    defs:
      '<radialGradient id="rippleCenter" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fffbeb" stop-opacity="0.95"/><stop offset="28%" stop-color="#fb923c" stop-opacity="0.65"/><stop offset="65%" stop-color="#ef4444" stop-opacity="0.22"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>',
    body:
      '<ellipse cx="110" cy="110" rx="84" ry="31" fill="url(#rippleCenter)"/>' +
      '<g fill="none"><ellipse cx="110" cy="110" rx="81" ry="29.2" stroke="#ef4444" stroke-width="1.4" opacity="0.36"/><path d="M38 100 A81 29.2 0 0 1 138 82" stroke="#f87171" stroke-width="1.8" stroke-linecap="round" opacity="0.5"/><path d="M182 120 A81 29.2 0 0 1 82 138" stroke="#f87171" stroke-width="1.8" stroke-linecap="round" opacity="0.5"/><ellipse cx="110" cy="110" rx="61" ry="22" stroke="#ef4444" stroke-width="4.4" opacity="0.26" filter="url(#glowSoft)"/><ellipse cx="110" cy="110" rx="61" ry="22" stroke="#f97316" stroke-width="2.2" opacity="0.7"/><ellipse cx="110" cy="110" rx="40" ry="14.4" stroke="#fb923c" stroke-width="5.2" opacity="0.38" filter="url(#glowSoft)"/><ellipse cx="110" cy="110" rx="40" ry="14.4" stroke="#fb923c" stroke-width="2.9" filter="url(#glowTight)"/><ellipse cx="110" cy="110" rx="40" ry="14.4" stroke="#fed7aa" stroke-width="1.2" opacity="0.9"/><ellipse cx="110" cy="110" rx="20" ry="7.2" fill="#fb923c" fill-opacity="0.24" stroke="#fef08a" stroke-width="2.5" filter="url(#glowTight)"/></g>' +
      '<g><ellipse cx="110" cy="110" rx="9" ry="3.4" fill="#ffffff" filter="url(#glowTight)"/><circle cx="110" cy="109.5" r="3.4" fill="#fffbeb"/><g fill="none" stroke="#fed7aa" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.82"><path d="M44 107 L37 110 L44 113"/><path d="M176 107 L183 110 L176 113"/></g><g fill="#fef08a" opacity="0.72"><circle cx="88" cy="92" r="1.4"/><circle cx="133" cy="95" r="1.3"/><circle cx="110" cy="84" r="1.6" fill="#fffbeb"/></g></g>',
  },
  'alarm-zone': {
    ambient: ['64%', '#ef4444', '0.25', '#f97316'],
    defs:
      '<radialGradient id="zoneFill" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ef4444" stop-opacity="0.16"/><stop offset="72%" stop-color="#dc2626" stop-opacity="0.3"/><stop offset="100%" stop-color="#f97316" stop-opacity="0.42"/></radialGradient>',
    body:
      '<ellipse cx="110" cy="106" rx="64" ry="23.5" fill="url(#zoneFill)"/>' +
      `<g fill="none" opacity="0.55" filter="url(#glowSoft)">${ALARM_ZONE_SEGMENTS}</g>` +
      `<g fill="none">${ALARM_ZONE_SEGMENTS}</g>` +
      '<ellipse cx="110" cy="106" rx="54" ry="19.5" stroke="#fed7aa" stroke-width="1.2" opacity="0.72"/>' +
      '<ellipse cx="110" cy="106" rx="48" ry="17" stroke="#ef4444" stroke-width="0.9" stroke-dasharray="4 4" opacity="0.65"/>' +
      `<g><path d="${ALARM_ZONE_TRIANGLE}" fill="#991b1b" fill-opacity="0.78" stroke="#fb923c" stroke-width="2.5" stroke-linejoin="round" filter="url(#glowTight)"/><path d="${ALARM_ZONE_TRIANGLE}" fill="none" stroke="#ffedd5" stroke-width="0.9" opacity="0.75" stroke-linejoin="round"/><path d="M108.3 97.5 H111.7 L111.1 106.5 H108.9 Z" fill="#ffffff"/><ellipse cx="110" cy="110.5" rx="2.4" ry="1.6" fill="#fef08a"/></g>`,
  },
  'alarm-label': {
    ambient: ['46%', '#ef4444', '0.24', '#f97316'],
    defs:
      '<linearGradient id="cardGlass" x1="94" y1="22" x2="196" y2="78" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3b121c" stop-opacity="0.92"/><stop offset="100%" stop-color="#1c0d18" stop-opacity="0.88"/></linearGradient>' +
      '<linearGradient id="cardBorder" x1="94" y1="22" x2="196" y2="78" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fed7aa"/><stop offset="45%" stop-color="#fb923c"/><stop offset="100%" stop-color="#ef4444"/></linearGradient>' +
      '<linearGradient id="sTop10" x1="40" y1="84" x2="88" y2="104" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#588ca8"/><stop offset="100%" stop-color="#2c536c"/></linearGradient>' +
      '<linearGradient id="sLeft10" x1="40" y1="94" x2="64" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#203e54"/><stop offset="100%" stop-color="#102333"/></linearGradient>' +
      '<linearGradient id="sRight10" x1="88" y1="94" x2="64" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#2f5770"/><stop offset="100%" stop-color="#193347"/></linearGradient>',
    body:
      '<ellipse cx="60" cy="121" rx="34" ry="12" fill="#ef4444" opacity="0.22" filter="url(#glowSoft)"/>' +
      '<ellipse cx="60" cy="121" rx="30" ry="10.5" stroke="#fb923c" stroke-width="1.3" opacity="0.72"/>' +
      '<g>' +
      '<path d="M37.7 91.6 L60 100.4 L60 127.8 L37.7 119 Z" fill="url(#sLeft10)" stroke="#6ca9c7" stroke-width="0.95" stroke-linejoin="round"/>' +
      '<path d="M82.3 91.6 L60 100.4 L60 127.8 L82.3 119 Z" fill="url(#sRight10)" stroke="#6ca9c7" stroke-width="0.95" stroke-linejoin="round"/>' +
      '<path d="M60 82.8 L82.3 91.6 L60 100.4 L37.7 91.6 Z" fill="url(#sTop10)" stroke="#a9def5" stroke-width="0.95" stroke-linejoin="round"/>' +
      '<g stroke="#8ecae6" stroke-width="0.8" stroke-linecap="round" opacity="0.45"><path d="M43.9 102.9 L55.1 107.2"/><path d="M43.9 108.3 L55.1 112.6"/><path d="M43.9 113.7 L55.1 118"/><path d="M64.9 106.2 L77.4 101.2 L77.4 116.5 L64.9 121.5 Z" fill="none" stroke-linejoin="round"/></g>' +
      '<path d="M46.2 83.2 L56 87.1 L56 93.9 L46.2 90.1 Z" fill="url(#sLeft10)" stroke="#6ca9c7" stroke-width="0.855" stroke-linejoin="round"/>' +
      '<path d="M65.8 83.2 L56 87.1 L56 93.9 L65.8 90.1 Z" fill="url(#sRight10)" stroke="#6ca9c7" stroke-width="0.855" stroke-linejoin="round"/>' +
      '<path d="M56 79.3 L65.8 83.2 L56 87.1 L46.2 83.2 Z" fill="url(#sTop10)" stroke="#a9def5" stroke-width="0.855" stroke-linejoin="round"/>' +
      '<ellipse cx="70.3" cy="91.3" rx="2.4" ry="1.1" fill="#ef4444" opacity="0.92"/>' +
      '</g>' +
      '<g><path d="M64 83 L82 60 H94" stroke="#fb923c" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.35" filter="url(#glowTight)"/><path d="M64 83 L82 60 H94" stroke="#fed7aa" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="64" cy="83" r="4.6" fill="#ef4444" opacity="0.45" filter="url(#glowTight)"/><circle cx="64" cy="83" r="2.6" fill="#fef08a" stroke="#ffffff" stroke-width="0.9"/><circle cx="82" cy="60" r="2" fill="#fed7aa"/></g>' +
      '<g transform="translate(-4, 0)"><rect x="97" y="23" width="98" height="58" rx="7" fill="#ef4444" opacity="0.2" filter="url(#glowSoft)"/><rect x="97" y="23" width="98" height="58" rx="7" fill="url(#cardGlass)" stroke="url(#cardBorder)" stroke-width="1.8"/><rect x="102" y="29" width="4" height="46" rx="2" fill="#fb923c" filter="url(#glowTight)"/><line x1="112" y1="45" x2="188" y2="45" stroke="#f87171" stroke-width="0.8" opacity="0.35"/><path d="M121 29.5 L129.5 41.5 H112.5 Z" fill="#ef4444" stroke="#fde047" stroke-width="1.2" stroke-linejoin="round"/><line x1="121" y1="33.5" x2="121" y2="37.2" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round"/><circle cx="121" cy="39.5" r="0.9" fill="#fef08a"/><rect x="135" y="32.5" width="38" height="5.5" rx="2.75" fill="#fed7aa" opacity="0.92"/><circle cx="184" cy="35.2" r="3.4" fill="#ef4444" filter="url(#glowTight)"/><circle cx="184" cy="35.2" r="1.6" fill="#fff7ed"/><rect x="113" y="51" width="68" height="4.2" rx="2.1" fill="#fca5a5" opacity="0.82"/><rect x="113" y="59.5" width="50" height="3.8" rx="1.9" fill="#fb923c" opacity="0.62"/><rect x="113" y="68" width="74" height="4.5" rx="2.25" fill="#4c1522"/><rect x="113" y="68" width="52" height="4.5" rx="2.25" fill="#f97316"/></g>',
  },
  'smoke-plume': {
    ambient: ['44%', '#94a3b8', '0.22', '#38bdf8'],
    defs:
      '<radialGradient id="smokeLight" cx="42%" cy="35%" r="62%"><stop offset="0%" stop-color="#f1f5f9" stop-opacity="0.72"/><stop offset="55%" stop-color="#cbd5e1" stop-opacity="0.36"/><stop offset="100%" stop-color="#64748b" stop-opacity="0"/></radialGradient>' +
      '<radialGradient id="smokeMid" cx="48%" cy="40%" r="58%"><stop offset="0%" stop-color="#e2e8f0" stop-opacity="0.6"/><stop offset="60%" stop-color="#94a3b8" stop-opacity="0.28"/><stop offset="100%" stop-color="#475569" stop-opacity="0"/></radialGradient>' +
      '<radialGradient id="ventHeat" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fde68a" stop-opacity="0.85"/><stop offset="48%" stop-color="#fb923c" stop-opacity="0.45"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="ventMetal" x1="86" y1="104" x2="130" y2="124" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#5d839e"/><stop offset="50%" stop-color="#2c4c63"/><stop offset="100%" stop-color="#142738"/></linearGradient>',
    body:
      '<g><ellipse cx="102" cy="119" rx="34" ry="12" stroke="#64748b" stroke-width="1" stroke-dasharray="4 4" opacity="0.58"/><path d="M82 111 L82 119 A20 7.2 0 0 0 122 119 L122 111 Z" fill="url(#ventMetal)" stroke="#7ea8c4" stroke-width="1"/><ellipse cx="102" cy="111" rx="20" ry="7.2" fill="#1e384d" stroke="#9ecae3" stroke-width="1.05"/><ellipse cx="102" cy="111" rx="13.5" ry="4.8" fill="#091521" stroke="#64748b" stroke-width="0.8"/><ellipse cx="102" cy="111" rx="11.5" ry="4" fill="url(#ventHeat)"/></g>' +
      '<g filter="url(#blurMed)" opacity="0.78"><circle cx="102" cy="96" r="15" fill="url(#smokeLight)"/><circle cx="94" cy="78" r="23" fill="url(#smokeMid)"/><circle cx="117" cy="68" r="26" fill="url(#smokeLight)"/><circle cx="104" cy="48" r="27" fill="url(#smokeLight)"/><circle cx="135" cy="42" r="30" fill="url(#smokeMid)"/><circle cx="155" cy="30" r="23" fill="url(#smokeMid)" opacity="0.7"/></g>' +
      '<g><path d="M93 108 C84 102, 85 88, 96 84 C99 74, 115 74, 118 85 C124 91, 120 105, 111 108 Z" fill="url(#smokeLight)" fill-opacity="0.78" stroke="#e2e8f0" stroke-width="0.8" stroke-opacity="0.22"/><path d="M84 86 C70 79, 72 58, 89 55 C94 42, 118 41, 125 54 C140 56, 142 78, 126 85 C115 92, 93 92, 84 86 Z" fill="url(#smokeLight)" fill-opacity="0.72" stroke="#f1f5f9" stroke-width="0.8" stroke-opacity="0.2"/><path d="M97 56 C86 45, 92 25, 111 23 C121 13, 146 15, 151 30 C166 33, 168 54, 151 60 C138 66, 108 66, 97 56 Z" fill="url(#smokeMid)" fill-opacity="0.65" stroke="#f8fafc" stroke-width="0.75" stroke-opacity="0.18"/></g>' +
      '<g fill="none" stroke-linecap="round"><path d="M101 107 C94 94, 108 86, 103 71 C98 58, 116 49, 128 38" stroke="#f8fafc" stroke-width="1.9" opacity="0.58"/><path d="M106 104 C114 93, 106 81, 117 68 C126 57, 138 52, 150 42" stroke="#cbd5e1" stroke-width="1.4" opacity="0.48"/><path d="M89 72 C85 63, 93 57, 102 55" stroke="#ffffff" stroke-width="1.2" opacity="0.45"/><path d="M114 31 C122 24, 136 24, 144 31" stroke="#ffffff" stroke-width="1.15" opacity="0.42"/></g>' +
      '<g fill="#e2e8f0" opacity="0.65"><circle cx="80" cy="52" r="1.8"/><circle cx="158" cy="24" r="2.2" opacity="0.45"/><circle cx="144" cy="68" r="1.6"/><circle cx="75" cy="86" r="1.4"/></g>',
  },
  'alarm-route': {
    ambient: ['58%', '#22d3ee', '0.2', '#ef4444'],
    defs:
      '<linearGradient id="alarmRouteGrad" x1="44" y1="112" x2="162" y2="103" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="68%" stop-color="#22d3ee"/><stop offset="100%" stop-color="#fb923c"/></linearGradient>' +
      '<linearGradient id="faultTri" x1="162" y1="42" x2="162" y2="88" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fb923c"/><stop offset="55%" stop-color="#ef4444"/><stop offset="100%" stop-color="#991b1b"/></linearGradient>' +
      '<radialGradient id="faultGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fb923c" stop-opacity="0.55"/><stop offset="55%" stop-color="#ef4444" stop-opacity="0.22"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/></radialGradient>',
    body:
      '<g><ellipse cx="48" cy="112" rx="15" ry="5.8" fill="#38bdf8" fill-opacity="0.2" stroke="#38bdf8" stroke-width="1.4"/><ellipse cx="48" cy="112" rx="7" ry="2.7" fill="#bae6fd"/></g>' +
      '<g><ellipse cx="162" cy="103.6" rx="34" ry="12.5" fill="url(#faultGlow)"/><ellipse cx="162" cy="103.6" rx="26" ry="9.5" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="5 3" opacity="0.78"/><ellipse cx="162" cy="103.6" rx="14" ry="5.2" fill="#ef4444" fill-opacity="0.3" stroke="#fed7aa" stroke-width="1.3"/></g>' +
      `<g fill="none" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="${ALARM_ROUTE_PATH}" stroke="url(#alarmRouteGrad)" stroke-width="10" opacity="0.34" filter="url(#glowSoft)"/>` +
      `<path d="${ALARM_ROUTE_PATH}" stroke="url(#alarmRouteGrad)" stroke-width="4.6" filter="url(#glowTight)"/>` +
      `<path d="${ALARM_ROUTE_PATH}" stroke="#ecfeff" stroke-width="1.5" opacity="0.95"/>` +
      `</g>` +
      `<g fill="#ffffff" stroke="#67e8f9" stroke-width="0.65" filter="url(#glowTight)">` +
      `<g transform="translate(70, 120.6) rotate(21.4) scale(1.16)">${ALARM_ROUTE_ARROW}</g>` +
      `<g transform="translate(114, 122.2) rotate(-21.2) scale(1.16)">${ALARM_ROUTE_ARROW}</g>` +
      `<g transform="translate(138, 112.9) rotate(-21.2) scale(1.16)">${ALARM_ROUTE_ARROW}</g>` +
      `</g>` +
      '<g><line x1="162" y1="86" x2="162" y2="103" stroke="#fb923c" stroke-width="1.4" stroke-dasharray="2.5 2"/><circle cx="162" cy="64" r="24" fill="#ef4444" opacity="0.28" filter="url(#glowWide)"/><path d="M162 39 L186 81.5 Q187.5 84 184.5 84 H139.5 Q136.5 84 138 81.5 Z" fill="url(#faultTri)" stroke="#fed7aa" stroke-width="2.1" stroke-linejoin="round" filter="url(#glowTight)"/><rect x="159.7" y="53.5" width="4.6" height="14.5" rx="2.3" fill="#ffffff"/><circle cx="162" cy="74.8" r="2.7" fill="#fef08a"/></g>',
  },
};

const thumbnailCache = new Map<string, string>();

/** 固定SVG预览用于库中识别报警类型，不依赖模型截图或外部纹理。 */
export function getAlarmEffectThumbnail(kind: string): string | undefined {
  if (!Object.hasOwn(ALARM_THUMBNAIL_SPECS, kind)) return undefined;
  const cached = thumbnailCache.get(kind);
  if (cached) return cached;
  const spec = ALARM_THUMBNAIL_SPECS[kind];
  const svg = `${SVG_OPEN}${renderAmbientGlow(spec.ambient)}${COMMON_DEFS_TAIL}${spec.defs}${COMMON_STAGE}${spec.body}</svg>`;
  const encoded = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  thumbnailCache.set(kind, encoded);
  return encoded;
}
