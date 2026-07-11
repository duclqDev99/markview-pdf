'use strict';

// PDF outline (bookmarks) engine for MarkView PDF.
// Consumed by PDF export and book export to inject a /Outlines tree into
// an already-rendered PDF byte stream, so bookmarks appear in the viewer.

const { PDFDocument, PDFName, PDFNumber, PDFHexString } = require('pdf-lib');
const { PAPERS, MARGINS } = require('./options');

// 96 dpi: CSS px <-> mm conversion factor.
const PX_PER_MM = 96 / 25.4;

// PAPERS heights are stored as strings like '297mm'; strip the unit.
function _parseMm(mmStr) {
  return parseFloat(mmStr);
}

// ---------------------------------------------------------------------------
// computeOutlineItems
// ---------------------------------------------------------------------------
// headings: Array<{ tag: 'h1'..'h6', id: string, text: string, top: number }>
//   top is the element's offsetTop in CSS px within the rendered document body.
// opts: { paper: 'A4'|'Letter', margin: 'none'|'narrow'|'normal'|'wide', ... }
// Returns: Array<{ title: string, level: number(1-6), pageIndex: number(0-based) }>
function computeOutlineItems(headings, opts) {
  const paper  = (opts && opts.paper)  ? opts.paper  : 'A4';
  const margin = (opts && opts.margin) ? opts.margin : 'normal';

  const paperInfo   = PAPERS[paper]  || PAPERS.A4;
  const marginMm    = typeof MARGINS[margin] === 'number' ? MARGINS[margin] : MARGINS.normal;

  // Content height per page in CSS px (margins applied on top AND bottom).
  const pageHeightMm     = _parseMm(paperInfo.height);
  const contentHeightPx  = (pageHeightMm - 2 * marginMm) * PX_PER_MM;

  const result = [];
  for (const h of headings) {
    // Skip headings with no visible text.
    const text = h.text && h.text.trim();
    if (!text) continue;

    const level = Number(h.tag[1]);           // 'h2' -> 2

    // Divide the heading's offsetTop (in CSS px within the rendered document)
    // by the per-page content height to determine which page it lands on.
    const pageIndex = Math.max(0, Math.floor(h.top / contentHeightPx));
    result.push({ title: text, level, pageIndex });
  }
  return result;
}

// ---------------------------------------------------------------------------
// _buildTree  (internal)
// ---------------------------------------------------------------------------
// Returns a synthetic root node whose .children are the top-level outline items.
// Each node: { title, level, pageIndex, children[], parent, prevSib, nextSib }
function _buildTree(items) {
  const root  = { level: 0, children: [], parent: null };
  const stack = [root];

  for (const item of items) {
    const node = {
      title:     item.title,
      level:     item.level,
      pageIndex: item.pageIndex,
      children:  [],
      parent:    null,
      prevSib:   null,
      nextSib:   null,
    };

    // Pop until we find a node with a strictly lower level (= parent).
    while (stack[stack.length - 1].level >= node.level) stack.pop();

    const parent = stack[stack.length - 1];

    // Link siblings.
    if (parent.children.length > 0) {
      const prev   = parent.children[parent.children.length - 1];
      prev.nextSib = node;
      node.prevSib = prev;
    }

    node.parent = parent;
    parent.children.push(node);
    stack.push(node);
  }

  return root;
}

// Count all descendants (for the /Count entry; positive = open).
function _countDescendants(node) {
  let n = node.children.length;
  for (const child of node.children) n += _countDescendants(child);
  return n;
}

// ---------------------------------------------------------------------------
// injectOutline
// ---------------------------------------------------------------------------
// pdfBytes: Uint8Array  — already rendered PDF
// items:    Array<{ title, level, pageIndex }>  — from computeOutlineItems
// Returns:  Promise<Uint8Array>
// On any error the ORIGINAL pdfBytes are returned unchanged so export still works.
async function injectOutline(pdfBytes, items) {
  try {
    if (!items || items.length === 0) return pdfBytes;

    const pdfDoc   = await PDFDocument.load(pdfBytes);
    const ctx      = pdfDoc.context;
    const pageCount = pdfDoc.getPageCount();

    // Build the JS tree.
    const root = _buildTree(items);
    if (root.children.length === 0) return pdfBytes;

    // Phase 1: Create the /Outlines root dict and register it.
    const outlinesDict = ctx.obj({});
    const outlinesRef  = ctx.register(outlinesDict);

    // Phase 2: Walk tree depth-first and register a dict for every node.
    // We do registration before filling so all refs exist when we wire cross-links.
    function registerNode(node) {
      node.dict = ctx.obj({});
      node.ref  = ctx.register(node.dict);
      for (const child of node.children) registerNode(child);
    }
    for (const child of root.children) registerNode(child);

    // Phase 3: Fill every node's dict fields now that all refs are known.
    const lastPage = pageCount - 1;

    function fillNode(node) {
      const clampedIdx  = Math.min(node.pageIndex, lastPage);
      const page        = pdfDoc.getPage(clampedIdx);
      const pageHeightPts = page.getHeight();

      // /Dest: jump to the top of the target page.
      // [ pageRef /XYZ left top null ]  — null zoom = inherit viewer zoom.
      const dest = ctx.obj([
        page.ref,
        PDFName.of('XYZ'),
        PDFNumber.of(0),
        PDFNumber.of(pageHeightPts),
        null,
      ]);

      // Parent is either the /Outlines root or the parent item.
      const parentRef = (node.parent === root) ? outlinesRef : node.parent.ref;

      node.dict.set(PDFName.of('Title'),  PDFHexString.fromText(node.title));
      node.dict.set(PDFName.of('Parent'), parentRef);
      node.dict.set(PDFName.of('Dest'),   dest);

      if (node.prevSib) node.dict.set(PDFName.of('Prev'), node.prevSib.ref);
      if (node.nextSib) node.dict.set(PDFName.of('Next'), node.nextSib.ref);

      const descCount = _countDescendants(node);
      if (node.children.length > 0) {
        node.dict.set(PDFName.of('First'), node.children[0].ref);
        node.dict.set(PDFName.of('Last'),  node.children[node.children.length - 1].ref);
      }
      // Positive Count means the subtree is open in the viewer.
      node.dict.set(PDFName.of('Count'), PDFNumber.of(descCount));

      for (const child of node.children) fillNode(child);
    }
    for (const child of root.children) fillNode(child);

    // Fill /Outlines root.
    outlinesDict.set(PDFName.of('Type'),  PDFName.of('Outlines'));
    outlinesDict.set(PDFName.of('First'), root.children[0].ref);
    outlinesDict.set(PDFName.of('Last'),  root.children[root.children.length - 1].ref);
    outlinesDict.set(PDFName.of('Count'), PDFNumber.of(_countDescendants(root)));

    // Attach to catalog.
    pdfDoc.catalog.set(PDFName.of('Outlines'),  outlinesRef);
    pdfDoc.catalog.set(PDFName.of('PageMode'),  PDFName.of('UseOutlines'));

    return await pdfDoc.save();
  } catch (_err) {
    // Silently return original bytes — outline is decorative; export must not fail.
    return pdfBytes;
  }
}

module.exports = { computeOutlineItems, injectOutline };
