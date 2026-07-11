# Code & Table check

```js
async function exportPdf(win, opts) {
  const data = await win.webContents.printToPDF({
    printBackground: true,
    preferCSSPageSize: true, // CSS @page drives size + margins
  });
  return data; // Buffer of a real PDF
}
```

| Engine            | WYSIWYG | Notes                         |
| ----------------- | :-----: | ----------------------------- |
| Chromium printPDF |   Yes   | same engine renders preview   |
| WeasyPrint        |  Partly | no JS; pre-render mermaid/math |
| wkhtmltopdf       |   No    | deprecated, avoid             |
