/** Browser-only: saves text as a file. The BOM makes Excel read UTF-8 names (Ñ, é) correctly. */
const UTF8_BOM = "﻿";

export function downloadTextFile(fileName: string, text: string, mime = "text/csv;charset=utf-8"): void {
  const url = URL.createObjectURL(new Blob([UTF8_BOM, text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
