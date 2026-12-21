// Default design-system tokens for architecture drawings: bdesign (light + dark).
//
// Every drawing gets these roles. A target project with its own DESIGN.md or token
// file overrides them in drawing.mjs and sets TOKENS_SOURCE = "project" — but the
// contrast floors and the face-lightness order below still apply.
export const TOKEN_ROLES = [
  "page",
  "surface",
  "ink",
  "accent",
  "top",
  "left",
  "right",
  "edge",
  "etch",
  "name",
  "file",
];

export const BDESIGN_TOKENS = {
  light: {
    page: "#fafdfd", // surface.page
    surface: "#f8fafa", // surface.default
    ink: "#191c1d", // content.primary
    accent: "#8c4382", // accent.text (brand.plum)
    top: "#f8fafa", // surface.default — lightest face
    left: "#f1f2f2", // surface 3% toward ink
    right: "#e8eaea", // surface 7% toward ink
    edge: "#b1b3b3", // surface 32% toward ink
    etch: "#d4d6d6", // surface 16% toward ink
    name: "#697274", // content.tertiary (on the page)
    file: "#697274", // content.tertiary (on a light top face)
  },
  dark: {
    page: "#101415", // surface.page
    surface: "#101415", // surface.default
    ink: "#e1e3e3", // content.primary
    accent: "#ffabee", // accent.text (brand.plum-light)
    top: "#323536", // surface.raised-highest — must stay the lightest face
    left: "#272b2b", // surface.raised-high
    right: "#1d2021", // surface.raised
    edge: "#747778", // cool edge line on dark
    etch: "#4a4e4f", // 32% ink over page
    name: "#8d9698", // content.tertiary (on the page)
    file: "#bfc8ca", // content.secondary: tertiary drops below AA on raised surfaces
  },
};

const HEX = /^#[0-9a-f]{6}$/;

export function luminance(hex) {
  const v = hex
    .replace("#", "")
    .match(/../g)
    .map((h) => parseInt(h, 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** OKLab mix used for page chrome and derived hexes. pct = share of `a` (0..100). */
export function mixOklab(a, pct, b) {
  const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255);
  const toOklab = (h) => {
    const [r, g, bl] = rgb(h).map((c) => toLinear(c));
    const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl;
    const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl;
    const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl;
    const [l_, m_, s_] = [Math.cbrt(l), Math.cbrt(m), Math.cbrt(s)];
    return [
      0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
      1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
      0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
    ];
  };
  const fromOklab = ([L, A, B]) => {
    const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
    const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
    const s_ = L - 0.0894841775 * A - 1.291485548 * B;
    const l = l_ ** 3;
    const m = m_ ** 3;
    const s = s_ ** 3;
    const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    return [r, g, bl].map((c) => toSrgb(c) * 255);
  };
  const p = pct / 100;
  const A = toOklab(a);
  const B = toOklab(b);
  const mixed = A.map((v, i) => v * p + B[i] * (1 - p));
  return (
    "#" +
    fromOklab(mixed)
      .map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0"))
      .join("")
  );
}

/**
 * Contrast floors and face-lightness order for both themes.
 * Returns a list of human-readable failures; an empty list means the tokens pass.
 */
export function tokenGates(tokens) {
  const problems = [];
  for (const theme of ["light", "dark"]) {
    const t = tokens && tokens[theme];
    if (!t) {
      problems.push(`${theme}: missing theme`);
      continue;
    }
    let valid = true;
    for (const role of TOKEN_ROLES) {
      if (!HEX.test(t[role] || "")) {
        problems.push(`${theme}.${role}: not a 6-digit lowercase hex`);
        valid = false;
      }
    }
    if (!valid) continue;
    const floor = (a, b, min, label) => {
      const c = contrast(t[a], t[b]);
      if (c < min) problems.push(`${theme} ${label}: ${c.toFixed(2)} < ${min}`);
    };
    floor("ink", "surface", 7, "value text (ink on surface)");
    floor("ink", "page", 7, "value text (ink on the page)");
    floor("name", "surface", 4.5, "name text on a surface");
    floor("name", "page", 4.5, "name text on the page");
    floor("file", "top", 4.5, "file name on a top face");
    floor("accent", "surface", 4.5, "accent on surface");
    floor("edge", "surface", 1.8, "edge lines on surface");
    floor("etch", "surface", 1.3, "etch detail on surface");
    floor("accent", "top", 3, "accent stroke on a top face");
    if (!(luminance(t.top) > luminance(t.left)))
      problems.push(`${theme}: top face must be lighter than left face`);
    if (!(luminance(t.left) > luminance(t.right)))
      problems.push(`${theme}: left face must be lighter than right face`);
    const step = luminance(t.right) - luminance(t.surface);
    if (theme === "dark" ? !(step > 0) : !(step < 0))
      problems.push(
        `${theme}: faces must step ${theme === "dark" ? "lighter" : "darker"} than the page`,
      );
  }
  return problems;
}
