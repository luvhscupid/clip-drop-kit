import qrcode from "qrcode-generator";

export function qrSvg(text) {
  const code = qrcode(0, "L"); // the size it needs; the picture is on a clean screen, so the lightest correction will do
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}
