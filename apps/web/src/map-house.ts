/** Home on the maps: a house, never a numbered circle. The same shape as a pin (SVG) and on the thumbnails (canvas). */
const HOUSE = "M12 2.2 1.8 11.1c-.5.5-.2 1.3.5 1.3H4.6v8.1c0 .7.5 1.2 1.2 1.2h3.7v-5.6c0-.4.3-.7.7-.7h3.6c.4 0 .7.3.7.7v5.6h3.7c.7 0 1.2-.5 1.2-1.2v-8.1h2.3c.7 0 1-.8.5-1.3z";
const FILL = "#1a1d24";
const EDGE = "#ffffff";

/** The house for a pin: dark with a white edge, so it reads on light and dark maps. */
export function houseSvg(size = 30): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "-1 0 26 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", HOUSE);
  path.setAttribute("fill", FILL);
  path.setAttribute("stroke", EDGE);
  path.setAttribute("stroke-width", "3");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("paint-order", "stroke");
  svg.append(path);
  return svg;
}

/** The house as a MapLibre image, drawn at three times its size (add it with pixelRatio 3). */
export function houseImage(size = 18): { width: number; height: number; data: Uint8Array } {
  const px = size * 3;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(px / 26, px / 26);
  ctx.translate(1, 1);
  const path = new Path2D(HOUSE);
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = EDGE;
  ctx.stroke(path);
  ctx.fillStyle = FILL;
  ctx.fill(path);
  return { width: px, height: px, data: new Uint8Array(ctx.getImageData(0, 0, px, px).data.buffer) };
}
