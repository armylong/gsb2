/**
 * SVG element and attribute allow-lists for the sanitizer.
 *
 * The lists are deliberately positive (allow-list) rather than negative
 * (deny-list): anything not named here is dropped and reported. That keeps
 * unknown future elements from slipping through silently.
 */

export const ALLOWED_ELEMENTS = new Set<string>([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polygon',
  'polyline',
  'text',
  'tspan',
  'textPath',
  'title',
  'desc',
  'defs',
  'symbol',
  'use',
  'marker',
  'pattern',
  'clipPath',
  'mask',
  'linearGradient',
  'radialGradient',
  'stop',
  'filter',
  'feBlend',
  'feColorMatrix',
  'feComponentTransfer',
  'feComposite',
  'feConvolveMatrix',
  'feDiffuseLighting',
  'feDisplacementMap',
  'feDistantLight',
  'feDropShadow',
  'feFlood',
  'feFuncA',
  'feFuncB',
  'feFuncG',
  'feFuncR',
  'feGaussianBlur',
  'feImage',
  'feMerge',
  'feMergeNode',
  'feMorphology',
  'feOffset',
  'fePointLight',
  'feSpecularLighting',
  'feSpotLight',
  'feTile',
  'feTurbulence',
  'style',
  'image',
]);

/** Namespace attribute values we tolerate; everything else is rejected. */
export const ALLOWED_NAMESPACE_VALUES = new Set<string>([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
  'http://www.w3.org/2000/xmlns/',
]);

export const ALLOWED_ATTRIBUTES = new Set<string>([
  // core geometry & positioning
  'id', 'class', 'style', 'transform', 'transform-origin', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height', 'points', 'pathLength',
  'viewBox', 'preserveAspectRatio', 'width', 'height', 'version', 'xmlns', 'xmlns:xlink',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'opacity', 'visibility', 'display', 'color', 'color-interpolation', 'color-rendering',
  'shape-rendering', 'image-rendering', 'text-rendering', 'vector-effect', 'paint-order',
  'clip-path', 'clip-rule', 'mask', 'mask-type', 'filter', 'flood-color', 'flood-opacity',
  'lighting-color', 'mix-blend-mode', 'isolation', 'pointer-events', 'overflow',
  // gradients
  'gradientUnits', 'gradientTransform', 'spreadMethod', 'offset', 'stop-color', 'stop-opacity',
  // patterns & markers
  'patternUnits', 'patternContentUnits', 'patternTransform', 'markerUnits', 'refX', 'refY',
  'orient', 'markerWidth', 'markerHeight',
  // clipping
  'clipPathUnits',
  // filters
  'filterUnits', 'primitiveUnits', 'in', 'in2', 'result', 'stdDeviation', 'dx', 'dy',
  'scale', 'xChannelSelector', 'yChannelSelector', 'mode', 'operator', 'k1', 'k2', 'k3', 'k4',
  'order', 'kernelMatrix', 'divisor', 'bias', 'targetX', 'targetY', 'preserveAlpha',
  'surfaceScale', 'diffuseConstant', 'specularConstant', 'specularExponent', 'azimuth',
  'elevation', 'pointsAtX', 'pointsAtY', 'pointsAtZ', 'z', 'limitingConeAngle', 'baseFrequency',
  'numOctaves', 'seed', 'stitchTiles', 'type', 'tableValues', 'slope', 'intercept', 'amplitude',
  'exponent', 'radius', 'values', 'edgeMode', 'kernelUnitLength',
  // text
  'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'font-stretch',
  'letter-spacing', 'word-spacing', 'kerning', 'text-anchor', 'text-decoration', 'writing-mode',
  'direction', 'unicode-bidi', 'dominant-baseline', 'alignment-baseline', 'baseline-shift',
  'glyph-orientation-horizontal', 'glyph-orientation-vertical', 'textLength', 'lengthAdjust',
  'font', 'rotate',
  // refs & working elements
  'href', 'xlink:href', 'startOffset', 'method', 'spacing', 'side', 'marker-start', 'marker-mid',
  'marker-end', 'pathLength', 'refX', 'refY',
  // container / symbol / pattern / image
  'viewBox', 'preserveAspectRatio', 'overflow', 'clip', 'clip-path', 'systemLanguage',
  'requiredFeatures', 'requiredExtensions', 'externalResourcesRequired',
  'xlink:title', 'xlink:type', 'xlink:show', 'xlink:actuate', 'xml:space', 'xml:lang', 'role',
]);

/** Attributes whose values may legitimately start with a paint/resource reference. */
export const PAINT_ATTRIBUTES = new Set<string>([
  'fill', 'stroke', 'color', 'flood-color', 'lighting-color', 'bgcolor',
]);

/** Attributes that must never carry any reference or protocol. */
export const PROTOCOL_SENSITIVE_ATTRIBUTES = new Set<string>([
  'href', 'xlink:href', 'src', 'action', 'formaction', 'poster', 'data', 'codebase', 'cite',
  'background', 'longdesc', 'usemap', 'profile', 'manifest', 'icon',
]);

export const URL_REFERENCE_ATTRIBUTES = new Set<string>([
  'href', 'xlink:href', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid',
  'marker-end', 'fill', 'stroke', 'style',
]);

/** Attributes that can pull in or execute external code in some browsers. */
export const HIGH_RISK_ATTRIBUTE_NAMES = new Set<string>([
  'content', 'http-equiv', 'srcdoc', 'src', 'code', 'codebase', 'formaction', 'action',
  'dynsrc', 'lowsrc', 'poster', 'background', 'data', 'xlink:href', 'href', 'type',
]);

const ALLOWED_ATTRIBUTE_NAMES = new Set<string>(Array.from(ALLOWED_ATTRIBUTES).map((n) => n.toLowerCase()));
const ALLOWED_ATTRIBUTE_LOCAL = new Set<string>(Array.from(ALLOWED_ATTRIBUTES).map((n) => n.toLowerCase().replace(/^xlink:/, '')));

/**
 * Whether an attribute survives the allow-list. The full name is accepted
 * (e.g. `xlink:href`, `xml:space`) as is the local name after a known prefix;
 * `aria-*` and `role` stay because they are inert.
 */
export function isAllowedAttribute(name: string): boolean {
  const lower = name.toLowerCase();
  if (ALLOWED_ATTRIBUTE_NAMES.has(lower)) return true;
  if (lower === 'role' || lower.startsWith('aria-')) return true;
  if (lower.includes(':')) {
    const prefix = lower.slice(0, lower.indexOf(':'));
    if (!['xlink', 'xml', 'svg', 'ns0', 'ns1'].includes(prefix)) return false;
    const local = lower.slice(lower.indexOf(':') + 1);
    return ALLOWED_ATTRIBUTE_LOCAL.has(local);
  }
  return false;
}

/** Events cover on* plus a few legacy scriptable attributes. */
export const LEGACY_EVENT_ATTRIBUTES = new Set<string>([
  'onfocusin', 'onfocusout', 'onactivate', 'onbeforeactivate', 'onbeforedeactivate',
  'ondeactivate', 'onreadystatechange', 'onpropertychange', 'onpopstate', 'onmousewheel',
  'onscroll', 'onresize', 'onabort', 'onerror', 'onload', 'onunload', 'onbegin', 'onend',
  'onrepeat', 'onclick', 'ondblclick', 'onmousedown', 'onmouseup', 'onmouseover',
  'onmousemove', 'onmouseout', 'onkeydown', 'onkeyup', 'onkeypress', 'onwheel',
  'onauxclick', 'oncontextmenu', 'onpointerdown', 'onpointerup', 'onpointermove',
  'onpointerover', 'onpointerout', 'onpointerenter', 'onpointerleave', 'onpointercancel',
  'ongotpointercapture', 'onlostpointercapture', 'ontouchstart', 'ontouchmove', 'ontouchend',
  'ontouchcancel', 'onblur', 'onchange', 'oninput', 'oninvalid', 'onreset', 'onsubmit',
  'oncopy', 'oncut', 'onpaste', 'ondrag', 'ondragend', 'ondragenter', 'ondragleave',
  'ondragover', 'ondragstart', 'ondrop', 'oncanplay', 'oncanplaythrough', 'oncuechange',
  'ondurationchange', 'onemptied', 'onended', 'onloadeddata', 'onloadedmetadata',
  'onloadstart', 'onpause', 'onplay', 'onplaying', 'onprogress', 'onratechange',
  'onseeked', 'onseeking', 'onstalled', 'onsuspend', 'ontimeupdate', 'onvolumechange',
  'onwaiting', 'onhashchange', 'onmessage', 'onmessageerror', 'onoffline', 'ononline',
  'onpagehide', 'onpageshow', 'onrejectionhandled', 'onstorage', 'onunhandledrejection',
  'onanimationstart', 'onanimationend', 'onanimationiteration', 'onanimationcancel',
  'ontransitionend', 'ontransitionrun', 'ontransitionstart', 'ontransitioncancel',
  'ontoggle', 'onbeforetoggle', 'onbeforeinput', 'oncompositionstart', 'oncompositionupdate',
  'oncompositionend', 'onsearch', 'onselect', 'onwheel', 'onfullscreenchange',
  'onfullscreenerror', 'onslotchange', 'onwebkitanimationend', 'onwebkitanimationiteration',
  'onwebkitanimationstart', 'onwebkittransitionend', 'onpointerrawupdate',
]);
