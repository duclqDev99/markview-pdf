# MarkView PDF — Sample Document

A quick sample to exercise the renderer and the **PDF export**. Open the `samples` folder
in the app, click this file, tweak the theme/font/margins, then hit **Export PDF**.

## Text & inline formatting

This paragraph has **bold**, *italic*, ~~strikethrough~~, `inline code`, and a
[link to the reference tool](https://markdownutils.com/markdown-to-pdf/).

> Blockquotes render with a left border and muted text.
> They flow across lines naturally.

## Lists

- Bullet one
- Bullet two
  - Nested bullet
  - Another nested item
- Bullet three

1. Ordered first
2. Ordered second
3. Ordered third

### Task list (GFM)

- [x] Render markdown to HTML
- [x] Show a paginated, PDF-like preview
- [ ] Export to PDF that matches the preview
- [ ] Batch export (future)

## Code with syntax highlighting

```js
function greet(name) {
  // a fenced code block, highlighted by highlight.js
  const msg = `Hello, ${name}!`;
  console.log(msg);
  return msg;
}

greet('world');
```

```python
def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a
```

## Table (GFM)

| Feature              | Status | Notes                              |
| -------------------- | :----: | ---------------------------------- |
| GitHub-flavored MD   |   ✅   | tables, task lists, code           |
| Syntax highlighting  |   ✅   | via highlight.js                   |
| Themes               |   ✅   | Light / Dark / Sepia / Minimal / Ocean |
| Page numbers & cover |   ✅   | toggleable export extras           |

## Headings keep their place

#### A level-4 heading

Some trailing text so there is content after the deepest heading, ensuring the table of
contents and page-break rules have something to work with.

---

*Thanks for trying MarkView PDF.*
