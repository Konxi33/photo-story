// electron/page-audit.cjs
// 0.8.9：导出前在隐藏窗口里量一遍版面，回来给渲染进程做「导出体检」。
//
// 为什么要在主进程里量：PDF 是 Chromium 按 HTML 排出来的，同一个 DOM 里
// 元素到底有没有压页边、有没有被裁掉、版心还剩多少白，只有浏览器自己知道。
// 量到的数字拿回渲染进程，再交给 AI 判「这份文档能不能拿给设计师看」。
//
// 只量不猜：所有数字都来自 getBoundingClientRect / scrollHeight，不读配置。
'use strict';

/**
 * 在页面里执行的测量脚本（字符串形式，由 executeJavaScript 注入）。
 * 返回：{ pageCount, pageWidthMm, pageHeightMm, pages: [...] }
 */
const MEASURE_SCRIPT = `(() => {
  var MM = 96 / 25.4;
  var pages = Array.prototype.slice.call(document.querySelectorAll('.page'));
  if (pages.length === 0) pages = Array.prototype.slice.call(document.body.children);

  function kindOf(el) {
    var c = el.classList;
    if (c.contains('cover')) return 'cover';
    if (c.contains('ov')) return 'overview';
    if (c.contains('figure-page')) return 'figure';
    // 积木版（画布/网格）的照片页没有 figure-page，只有 gpage-sheet
    if (c.contains('gpage-sheet') || c.contains('gpage')) return 'figure';
    if (c.contains('chapter-break') || c.contains('chapter-inline')) return 'chapter';
    if (c.contains('prose')) return 'prose';
    if (c.contains('blank') || c.contains('pad')) return 'blank';
    return 'page';
  }

  function padOf(el) {
    var s = getComputedStyle(el);
    return {
      top: parseFloat(s.paddingTop) || 0,
      right: parseFloat(s.paddingRight) || 0,
      bottom: parseFloat(s.paddingBottom) || 0,
      left: parseFloat(s.paddingLeft) || 0
    };
  }

  // 1.0.0.1：页码这类「浮动部件」不能算进版心填充率，也不能拿版心判越界。
  // 它们是 position:absolute + bottom:8mm + right:22mm，钉在页边距里：
  //   · 算进 lowest → 每页 fill 都被顶到 1.06（>1 的荒谬值）、bottomGap 恒为 0，
  //     真正因为内容少而空着的页反而查不出来；
  //   · 拿版心 box 判越界 → 每页都报 outside=1 / over=14mm，用户看到
  //     「每页都压边」会以为排版坏了，其实压的是页码、本来就在页边距里。
  // 注意：**不能把所有 position:absolute 都当浮动** —— 积木版式的 .gitem 也是绝对
  // 定位，那是照片页的主体内容，漏掉它 fill 会全部塌成 0。
  function isFloat(el) {
    var cs = getComputedStyle(el);
    if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
    var host = el.closest ? el.closest('[data-role="folio"], .pg-folio, .page-folio') : null;
    if (host) return true;
    return /(^|[\s-])(folio|page-folio|pageno|page-number)([\s-]|$)/i.test(String(el.className || ''));
  }

  function leafBlocks(page) {
    var out = [];
    var nodes = page.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      if (el.children.length > 0) continue;      // 只看叶子，父层是容器
      var tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BR') continue;
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      var text = (el.textContent || '').trim();
      var isImg = tag === 'IMG' || tag === 'SVG';
      if (!text && !isImg) continue;
      var display = getComputedStyle(el).display;
      out.push({
        el: el,
        rect: rect,
        text: text,
        img: isImg,
        block: display !== 'inline' && display !== 'inline-block',
        floating: isFloat(el)
      });
    }
    return out;
  }

  var measured = [];
  var pageWidthMm = 0;
  var pageHeightMm = 0;

  for (var p = 0; p < pages.length; p += 1) {
    var page = pages[p];
    var pr = page.getBoundingClientRect();
    var pad = padOf(page);
    if (p === 0) {
      pageWidthMm = Math.round(pr.width / MM * 10) / 10;
      pageHeightMm = Math.round(pr.height / MM * 10) / 10;
    }
    var box = {
      left: pr.left + pad.left,
      right: pr.right - pad.right,
      top: pr.top + pad.top,
      bottom: pr.bottom - pad.bottom
    };
    var blocks = leafBlocks(page);

    var outside = 0;
    var overflowMm = 0;
    var clipped = 0;
    var chars = 0;
    var images = 0;
    var lowest = box.top;
    var floatOutside = 0;
    var floatOverflowMm = 0;

    for (var b = 0; b < blocks.length; b += 1) {
      var it = blocks[b];
      var r = it.rect;
      if (it.img) images += 1;
      chars += it.text.length;

      if (it.floating) {
        // 浮动部件（页码）：只按纸面判越界，不计入正文最低点。
        var fo = Math.max(pr.left - r.left, r.right - pr.right, pr.top - r.top, r.bottom - pr.bottom);
        if (fo > 2) {
          floatOutside += 1;
          if (fo > floatOverflowMm * MM) floatOverflowMm = fo / MM;
        }
      } else {
        if (r.bottom > lowest) lowest = r.bottom;

        var overLeft = box.left - r.left;
        var overRight = r.right - box.right;
        var overTop = box.top - r.top;
        var overBottom = r.bottom - box.bottom;
        var over = Math.max(overLeft, overRight, overTop, overBottom);
        if (over > 2) {                 // 2px 以内算抗锯齿误差
          outside += 1;
          if (over > overflowMm * MM) overflowMm = over / MM;
        }
      }

      // 被父级裁掉：自己写着应该多高，实际只有这么高
      var sh = it.el.scrollHeight;
      var ch = it.el.clientHeight;
      if (ch > 0 && sh - ch > 3 && (it.el.clientWidth > 0)) clipped += 1;
    }

    var overlaps = 0;
    for (var i2 = 0; i2 < blocks.length; i2 += 1) {
      if (!blocks[i2].block || blocks[i2].floating) continue;
      for (var j2 = i2 + 1; j2 < blocks.length; j2 += 1) {
        if (!blocks[j2].block || blocks[j2].floating) continue;
        var a = blocks[i2].rect;
        var c = blocks[j2].rect;
        var ox = Math.min(a.right, c.right) - Math.max(a.left, c.left);
        var oy = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
        if (ox <= 2 || oy <= 2) continue;
        var overlap = ox * oy;
        var smaller = Math.min(a.width * a.height, c.width * c.height);
        if (smaller > 0 && overlap / smaller > 0.18) overlaps += 1;
      }
    }

    var contentH = Math.max(1, box.bottom - box.top);
    measured.push({
      page: p + 1,
      kind: kindOf(page),
      blocks: blocks.length,
      images: images,
      chars: chars,
      fill: Math.max(0, Math.min(1.5, (lowest - box.top) / contentH)),
      bottomGapMm: Math.max(0, Math.round((box.bottom - lowest) / MM * 10) / 10),
      outside: outside,
      overflowMm: Math.round(overflowMm * 10) / 10,
      // 页码等浮动部件的越界单独报，交给上层决定要不要提（页边距里的页码是正常的）
      floatOutside: floatOutside,
      floatOverflowMm: Math.round(floatOverflowMm * 10) / 10,
      clipped: clipped,
      overlaps: overlaps
    });
  }

  return { pageCount: measured.length, pageWidthMm: pageWidthMm, pageHeightMm: pageHeightMm, pages: measured };
})()`;

module.exports = { MEASURE_SCRIPT };
