import type { ConveyorArrowEffectKind } from '../model/components';
import { isConveyorArrowEffectKind } from '../model/conveyorArrowEffect';

const SVG_HEADER =
  '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="320" viewBox="0 0 220 160" fill="none">' +
  '<defs>' +
  '<linearGradient id="bgGrad" x1="0" y1="0" x2="220" y2="160" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#061221"/><stop offset="50%" stop-color="#0b1f35"/><stop offset="100%" stop-color="#092338"/>' +
  '</linearGradient>' +
  '<radialGradient id="ambientGlow" cx="50%" cy="50%" r="54%">' +
  '<stop offset="0%" stop-color="#22d3ee" stop-opacity="0.24"/><stop offset="52%" stop-color="#0284c7" stop-opacity="0.1"/><stop offset="100%" stop-color="#061221" stop-opacity="0"/>' +
  '</radialGradient>' +
  '<linearGradient id="floorFill" x1="110" y1="76" x2="110" y2="154" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#0e2940" stop-opacity="0.72"/><stop offset="100%" stop-color="#143a52" stop-opacity="0.92"/>' +
  '</linearGradient>' +
  '<filter id="glowSoft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4.2" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
  '<filter id="glowTight" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.0" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
  '<filter id="glowWide" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="6.5"/></filter>' +
  '<filter id="blurMed" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3.4"/></filter>' +
  '<linearGradient id="beltDeck" x1="35" y1="108" x2="185" y2="54" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#0b1e30"/><stop offset="50%" stop-color="#102b40"/><stop offset="100%" stop-color="#0c2438"/>' +
  '</linearGradient>' +
  '<linearGradient id="beltFront" x1="65" y1="115" x2="195" y2="70" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#1a3b52"/><stop offset="55%" stop-color="#27506c"/><stop offset="100%" stop-color="#153247"/>' +
  '</linearGradient>' +
  '<linearGradient id="beltLeft" x1="20" y1="96" x2="74" y2="122" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#12283a"/><stop offset="100%" stop-color="#0c1d2b"/>' +
  '</linearGradient>' +
  '<linearGradient id="cyanArrowGrad" x1="46" y1="106" x2="178" y2="56" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#0ea5e9"/><stop offset="48%" stop-color="#22d3ee"/><stop offset="86%" stop-color="#67e8f9"/><stop offset="100%" stop-color="#ecfeff"/>' +
  '</linearGradient>' +
  '<linearGradient id="cyanTailGrad" x1="42" y1="108" x2="165" y2="62" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#06b6d4" stop-opacity="0.1"/><stop offset="45%" stop-color="#22d3ee" stop-opacity="0.72"/><stop offset="100%" stop-color="#ecfeff" stop-opacity="1"/>' +
  '</linearGradient>' +
  '</defs>' +
  '<rect width="220" height="160" fill="url(#bgGrad)"/>' +
  '<rect width="220" height="160" fill="url(#ambientGlow)"/>' +
  '<g fill="#7dd3fc" opacity="0.28"><circle cx="28" cy="25" r="0.95"/><circle cx="193" cy="24" r="1.05"/><circle cx="43" cy="47" r="0.8"/><circle cx="197" cy="63" r="0.85"/></g>' +
  '<g stroke="#2c7a96" stroke-width="1.2" stroke-linecap="round" opacity="0.72"><path d="M10 21 V10 H23"/><path d="M210 21 V10 H197"/><path d="M10 139 V150 H23"/><path d="M210 139 V150 H197"/></g>' +
  '<g opacity="0.72"><path d="M12 115 L110 77 L208 115 L110 153 Z" fill="url(#floorFill)" stroke="#29647d" stroke-width="0.9"/><g stroke="#295f78" stroke-width="0.65" opacity="0.62"><path d="M36.5 124.5 L134.5 86.5"/><path d="M61 134 L159 96"/><path d="M85.5 143.5 L183.5 105.5"/><path d="M36.5 105.5 L134.5 143.5"/><path d="M61 96 L159 134"/><path d="M85.5 86.5 L183.5 124.5"/></g></g>';

interface BeltGeometry {
  shadow: string;
  legs: ReadonlyArray<readonly [string, string, string]>;
  railSide: string;
  railTop: string;
  leftWall: string;
  frontWall: string;
  rollers: ReadonlyArray<readonly [string, string]>;
  topFrame: string;
  deck: string;
  stripes: readonly string[];
  railEdgeBack: string;
  railEdgeFront: string;
  centerDivider?: string;
}

function renderBelt(belt: BeltGeometry): string {
  const legs = belt.legs
    .map(
      ([x, y1, y2]) =>
        `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="#264b63" stroke-width="2.6" stroke-linecap="round"/>`,
    )
    .join('');
  const rollers = belt.rollers
    .map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="1.45" fill="#6aa5c4" opacity="0.72"/>`)
    .join('');
  const stripes = belt.stripes.map((d) => `<path d="${d}"/>`).join('');
  const divider = belt.centerDivider
    ? `<path d="${belt.centerDivider}" stroke="#38bdf8" stroke-width="1.15" stroke-dasharray="5 4" opacity="0.52"/>`
    : '';
  return (
    `<g>` +
    `<path d="${belt.shadow}" fill="#040d18" opacity="0.62" filter="url(#blurMed)"/>` +
    `<g opacity="0.82">${legs}</g>` +
    `<path d="${belt.railSide}" fill="#1a3b52" stroke="#47809e" stroke-width="0.7"/>` +
    `<path d="${belt.railTop}" fill="#356885" stroke="#7dd3fc" stroke-width="0.75" opacity="0.85"/>` +
    `<path d="${belt.leftWall}" fill="url(#beltLeft)" stroke="#4c829e" stroke-width="0.95" stroke-linejoin="round"/>` +
    `<path d="${belt.frontWall}" fill="url(#beltFront)" stroke="#5b9ab8" stroke-width="1" stroke-linejoin="round"/>` +
    `<g>${rollers}</g>` +
    `<path d="${belt.topFrame}" fill="#1d4057" stroke="#6db3d1" stroke-width="1.05" stroke-linejoin="round"/>` +
    `<path d="${belt.deck}" fill="url(#beltDeck)" stroke="#2f6682" stroke-width="0.8"/>` +
    `<g stroke="#39728f" stroke-width="0.65" opacity="0.28">${stripes}</g>` +
    `<path d="${belt.railEdgeBack}" stroke="#7dd3fc" stroke-width="0.8" opacity="0.55"/>` +
    `<path d="${belt.railEdgeFront}" stroke="#7dd3fc" stroke-width="0.9" opacity="0.65"/>` +
    divider +
    `</g>`
  );
}

const STANDARD_BELT = renderBelt({
  shadow: 'M13.1 121.1 L151.8 67.3 L206.9 88.9 L68.2 142.7 Z',
  legs: [
    ['82.3', '123.6', '135.6'],
    ['135.4', '103', '115'],
    ['188.4', '82.4', '94.4'],
    ['31.6', '103.6', '115.6'],
    ['137.7', '62.4', '74.4'],
  ],
  railSide: 'M17.7 97.5 L153.7 44.7 L153.7 47.1 L17.7 99.9 Z',
  railTop: 'M15 96.4 L151 43.6 L153.7 44.7 L17.7 97.5 Z',
  leftWall: 'M15 98.8 L69 120 L69 131 L15 109.8 Z',
  frontWall: 'M69 120 L205 67.2 L205 78.2 L69 131 Z',
  rollers: [
    ['79.9', '121.3'],
    ['94.2', '115.7'],
    ['108.4', '110.2'],
    ['122.7', '104.6'],
    ['137', '99.1'],
    ['151.3', '93.6'],
    ['165.6', '88'],
    ['179.8', '82.5'],
    ['194.1', '76.9'],
  ],
  topFrame: 'M15 98.8 L151 46 L205 67.2 L69 120 Z',
  deck: 'M19.6 99.5 L152.9 47.8 L200.4 66.5 L67.1 118.2 Z',
  stripes: [
    'M29.5 96.1 L76 114.3',
    'M43.8 90.6 L90.3 108.8',
    'M58.1 85 L104.6 103.2',
    'M72.5 79.4 L118.9 97.7',
    'M86.8 73.9 L133.2 92.1',
    'M101.1 68.3 L147.5 86.6',
    'M115.4 62.8 L161.9 81',
    'M129.7 57.2 L176.2 75.4',
    'M144 51.7 L190.5 69.9',
  ],
  railEdgeBack: 'M19.3 99.4 L152.6 47.7',
  railEdgeFront: 'M67.4 118.3 L200.7 66.6',
});

const WIDE_BELT = renderBelt({
  shadow: 'M11.6 117.1 L144.2 65.6 L208.4 90.9 L75.8 142.4 Z',
  legs: [
    ['88.9', '123.3', '135.3'],
    ['139.6', '103.7', '115.7'],
    ['190.3', '84', '96'],
    ['29.7', '100', '112'],
    ['131.1', '60.7', '72.7'],
  ],
  railSide: 'M16.6 93.6 L146.7 43.2 L146.7 45.6 L16.6 96 Z',
  railTop: 'M13.5 92.4 L143.5 42 L146.7 43.2 L16.6 93.6 Z',
  leftWall: 'M13.5 94.8 L76.5 119.6 L76.5 130.6 L13.5 105.8 Z',
  frontWall: 'M76.5 119.6 L206.5 69.2 L206.5 80.2 L76.5 130.6 Z',
  rollers: [
    ['86.9', '121.1'],
    ['100.5', '115.8'],
    ['114.2', '110.5'],
    ['127.8', '105.2'],
    ['141.5', '99.9'],
    ['155.2', '94.6'],
    ['168.8', '89.3'],
    ['182.4', '84'],
    ['196.1', '78.7'],
  ],
  topFrame: 'M13.5 94.8 L143.5 44.4 L206.5 69.2 L76.5 119.6 Z',
  deck: 'M18.6 95.8 L146 46.4 L201.4 68.2 L74 117.6 Z',
  stripes: [
    'M28.2 92.6 L82.4 113.9',
    'M41.9 87.3 L96 108.6',
    'M55.5 81.9 L109.7 103.3',
    'M69.2 76.6 L123.4 98',
    'M82.9 71.3 L137.1 92.7',
    'M96.6 66 L150.8 87.4',
    'M110.3 60.7 L164.5 82.1',
    'M124 55.4 L178.1 76.7',
    'M137.6 50.1 L191.8 71.4',
  ],
  railEdgeBack: 'M18.3 95.7 L145.7 46.3',
  railEdgeFront: 'M74.3 117.7 L201.7 68.3',
  centerDivider: 'M50.2 104.9 L169.8 58.5',
});

type LayeredShapeItem = readonly [
  d: string,
  softOpacity: string,
  fillOpacity: string,
  strokeOpacity: string,
];

function renderLayeredCyanShapes(
  items: readonly LayeredShapeItem[],
  stroke: string,
  strokeWidth: string,
  tailSoft = '',
  tailTight = '',
): string {
  const soft = items
    .map(([d, softOpacity]) => `<path d="${d}" fill="#22d3ee" opacity="${softOpacity}"/>`)
    .join('');
  const tight = items
    .map(
      ([d, , fillOpacity, strokeOpacity]) =>
        `<path d="${d}" fill="url(#cyanArrowGrad)" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-opacity="${strokeOpacity}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
    )
    .join('');
  return `<g><g filter="url(#glowSoft)">${soft}${tailSoft}</g><g filter="url(#glowTight)">${tight}${tailTight}</g></g>`;
}

const SINGLE_ARROW_PATH =
  'M47.8 102.4 L128 71.2 L116.4 66.7 L168.5 59.5 L149.9 79.8 L138.3 75.2 L58 106.4 Z';
const RIBBON_ARROW_PATH =
  'M38 99.6 L119.6 67.9 L111 64.5 L170.5 58.7 L155.3 81.9 L146.6 78.5 L65 110.2 Z';
const SEGMENTED_HEAD_PATH =
  'M134.1 67.8 L140.2 65.4 L129.4 61.2 L170.5 58.7 L164 74.7 L153.2 70.5 L147.1 72.9 Z';
const SPEED_HEAD_PATH = 'M103.3 69.9 L171.9 58.1 L141.1 84.8 L138.6 71 Z';

const ARROW_LAYERS: Record<ConveyorArrowEffectKind, { belt: string; layer: string }> = {
  'conveyor-arrow-single': {
    belt: STANDARD_BELT,
    layer:
      `<g>` +
      `<path d="${SINGLE_ARROW_PATH}" fill="#22d3ee" opacity="0.46" filter="url(#glowSoft)"/>` +
      `<path d="${SINGLE_ARROW_PATH}" fill="url(#cyanArrowGrad)" stroke="#cffafe" stroke-width="1.3" stroke-linejoin="round" filter="url(#glowTight)"/>` +
      `<path d="M59.7 101.5 L153.5 65.1" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" opacity="0.88"/>` +
      `</g>`,
  },
  'conveyor-arrow-chevron': {
    belt: STANDARD_BELT,
    layer: renderLayeredCyanShapes(
      [
        ['M36.8 97.5 L47.7 93.3 L79.4 94.1 L81.2 106.5 L70.3 110.7 L68.5 98.3 Z', '0.3', '0.64', '0.6'],
        ['M66.1 86.2 L76.9 82 L108.6 82.7 L110.4 95.1 L99.5 99.3 L97.8 87 Z', '0.4', '0.78', '0.7'],
        ['M95.3 74.8 L106.2 70.6 L137.9 71.4 L139.7 83.8 L128.8 88 L127 75.6 Z', '0.4', '0.91', '0.8'],
        ['M124.5 63.5 L135.4 59.3 L167.1 60 L168.9 72.4 L158 76.6 L156.2 64.2 Z', '0.5', '1', '0.9'],
      ],
      '#ecfeff',
      '1.15',
    ),
  },
  'conveyor-arrow-segmented': {
    belt: STANDARD_BELT,
    layer: renderLayeredCyanShapes(
      [
        ['M46.4 101.8 L68.2 93.4 L81.1 98.5 L59.4 106.9 Z', '0.3', '0.62', '0.6'],
        ['M77 90 L98.8 81.5 L111.7 86.6 L90 95 Z', '0.4', '0.79', '0.7'],
        ['M107.6 78.1 L126.6 70.7 L139.6 75.8 L120.6 83.2 Z', '0.4', '0.93', '0.8'],
      ],
      '#cffafe',
      '1.15',
      `<path d="${SEGMENTED_HEAD_PATH}" fill="#67e8f9" opacity="0.58"/>`,
      `<path d="${SEGMENTED_HEAD_PATH}" fill="url(#cyanArrowGrad)" stroke="#ffffff" stroke-width="1.35" stroke-linejoin="round"/>`,
    ),
  },
  'conveyor-arrow-ribbon': {
    belt: STANDARD_BELT,
    layer:
      `<g>` +
      `<path d="${RIBBON_ARROW_PATH}" fill="#06b6d4" opacity="0.46" filter="url(#glowSoft)"/>` +
      `<path d="${RIBBON_ARROW_PATH}" fill="url(#cyanArrowGrad)" fill-opacity="0.64" stroke="#a5f3fc" stroke-width="1.7" stroke-linejoin="round" filter="url(#glowTight)"/>` +
      `<g stroke="#ecfeff" stroke-width="1.05" opacity="0.68"><path d="M45.9 101.5 L127.7 69.7"/><path d="M52.9 104.3 L145.4 68.4"/><path d="M59.9 107 L141.8 75.2"/><path d="M46.7 96.5 L84.9 102"/><path d="M61.7 90.7 L99.8 96.2"/><path d="M76.6 84.9 L114.8 90.4"/><path d="M91.6 79.1 L129.8 84.5"/><path d="M106.6 73.3 L144.7 78.7"/></g>` +
      `<path d="${RIBBON_ARROW_PATH}" fill="none" stroke="#ffffff" stroke-width="0.9" opacity="0.78" stroke-linejoin="round"/>` +
      `</g>`,
  },
  'conveyor-arrow-double': {
    belt: WIDE_BELT,
    layer: renderLayeredCyanShapes(
      [
        ['M35.7 91.1 L46.1 87 L70.2 85.3 L65.6 94.7 L55.2 98.7 L59.8 89.4 Z', '0.3', '0.62', '0.6'],
        ['M74 76.2 L84.4 72.2 L108.5 70.5 L104 79.8 L93.6 83.9 L98.1 74.5 Z', '0.4', '0.84', '0.8'],
        ['M112.4 61.3 L122.8 57.3 L146.9 55.6 L142.3 65 L131.9 69 L136.5 59.6 Z', '0.5', '1', '0.9'],
        ['M64.7 102.5 L75.1 98.4 L99.1 96.7 L94.6 106.1 L84.2 110.2 L88.7 100.8 Z', '0.3', '0.62', '0.6'],
        ['M103 87.6 L113.4 83.6 L137.5 81.9 L133 91.3 L122.6 95.3 L127.1 85.9 Z', '0.4', '0.84', '0.8'],
        ['M141.4 72.7 L151.8 68.7 L175.8 67 L171.3 76.4 L160.9 80.4 L165.4 71 Z', '0.5', '1', '0.9'],
      ],
      '#ecfeff',
      '1.1',
    ),
  },
  'conveyor-arrow-speed': {
    belt: STANDARD_BELT,
    layer:
      `<g>` +
      `<g stroke="url(#cyanTailGrad)" stroke-linecap="round" filter="url(#glowTight)"><path d="M50.2 105.4 L145.4 68.4" stroke-width="3.3" opacity="0.98"/><path d="M47.8 100.2 L123.9 70.6" stroke-width="2.3" opacity="0.88"/><path d="M67.5 104.8 L141 76.2" stroke-width="2.3" opacity="0.88"/><path d="M56.8 91 L111.2 69.9" stroke-width="1.6" opacity="0.72"/><path d="M81.6 105 L140.1 82.3" stroke-width="1.6" opacity="0.72"/></g>` +
      `<path d="M71.9 96.8 L153.5 65.1" stroke="#ffffff" stroke-width="1.45" stroke-linecap="round" opacity="0.92"/>` +
      `<path d="${SPEED_HEAD_PATH}" fill="#38bdf8" opacity="0.62" filter="url(#glowSoft)"/>` +
      `<path d="${SPEED_HEAD_PATH}" fill="url(#cyanArrowGrad)" stroke="#ffffff" stroke-width="1.45" stroke-linejoin="round" filter="url(#glowTight)"/>` +
      `<g><circle cx="75.6" cy="92" r="1.5" fill="#ecfeff" opacity="0.9"/><circle cx="106.9" cy="92.1" r="1.5" fill="#ecfeff" opacity="0.9"/><circle cx="99.8" cy="75.5" r="1.5" fill="#ecfeff" opacity="0.9"/><circle cx="70.8" cy="100.2" r="1.5" fill="#ecfeff" opacity="0.9"/></g>` +
      `</g>`,
  },
};

const thumbnailCache = new Map<ConveyorArrowEffectKind, string>();

/** 固定代码生成的预览，不引入纹理资源、网络请求或用户输入。 */
export function getConveyorArrowThumbnail(kind: string): string | undefined {
  if (!isConveyorArrowEffectKind(kind)) return undefined;
  const cached = thumbnailCache.get(kind);
  if (cached) return cached;
  const { belt, layer } = ARROW_LAYERS[kind];
  const svg = `${SVG_HEADER}${belt}${layer}</svg>`;
  const encoded = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  thumbnailCache.set(kind, encoded);
  return encoded;
}
