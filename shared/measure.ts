// The SDK gives us the actual card DIP size, but no native text measuring API.
// CJK takes one em in YaHei UI. Reserve wider advances for Latin capitals.
export function textWidth(text: string, size: number) {
  let units = 0;
  for (const ch of text) {
    units += /[MW@%]/.test(ch) ? 1.08 : /[A-Z]/.test(ch) ? 0.83 :
      /[0-9]/.test(ch) ? 0.64 : /[ .,:;!iIl|]/.test(ch) ? 0.36 :
      /[a-z]/.test(ch) ? 0.68 : 1;
  }
  return Math.ceil(units * size);
}

export function linesOf(value: string, width: number, size: number) {
  const lines: string[] = [];
  for (const paragraph of value.replace(/\r\n?/g, "\n").split("\n")) {
    let line = "", used = 0;
    for (const ch of paragraph) {
      const advance = textWidth(ch, size);
      if (line && used + advance > width) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += ch;
      used += advance;
    }
    if (line) lines.push(line);
  }
  return lines;
}
