import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MOTION_LEVEL,
  addMotionToSlide,
  applyShowPr,
  buildTimingXml,
  buildTransitionXml,
  collectSlideShapes,
  slideOrderFromPresentation,
  transitionFor,
} from '../pptx-motion';

const SLIDE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="Slide 2"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:pic><p:nvPicPr><p:cNvPr id="2" name="Image 0"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr></p:pic><p:sp><p:nvSpPr><p:cNvPr id="3" name="Text 0"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="4" name="Text 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

describe('collectSlideShapes', () => {
  it('按文档顺序取形状，并区分图片与文字', () => {
    expect(collectSlideShapes(SLIDE_XML)).toEqual([
      { id: 2, kind: 'pic' },
      { id: 3, kind: 'text' },
      { id: 4, kind: 'text' },
    ]);
  });
});

describe('transitionFor', () => {
  it('封面永远淡入', () => {
    expect(transitionFor('cinematic', 0)).toBe('fade');
    expect(transitionFor('subtle', 0)).toBe('fade');
  });

  it('克制档只用淡入，不换气', () => {
    for (let i = 0; i < 20; i += 1) expect(transitionFor('subtle', i)).toBe('fade');
  });

  it('电影感每隔几页推一次', () => {
    expect(transitionFor('cinematic', 4)).toBe('pushUp');
    expect(transitionFor('cinematic', 7)).toBe('pushLeft');
  });
});

describe('buildTransitionXml', () => {
  it('none 且不自动翻页时不生成', () => {
    expect(buildTransitionXml({ level: 'none', slideIndex: 0 })).toBe('');
  });

  it('自动翻页时写 advTm', () => {
    const xml = buildTransitionXml({ level: 'subtle', slideIndex: 1, advanceMs: 6000 });
    expect(xml).toContain('advTm="6000"');
    expect(xml).toContain('p14:dur');
    expect(xml).toContain('<mc:Fallback>');
  });
});

describe('buildTimingXml', () => {
  it('none 时不生成动画', () => {
    expect(buildTimingXml({ level: 'none', shapes: [{ id: 2, kind: 'pic' }] })).toBe('');
  });

  it('照片用缓慢推近，文字用淡入', () => {
    const xml = buildTimingXml({
      level: 'subtle',
      shapes: [
        { id: 2, kind: 'pic' },
        { id: 3, kind: 'text' },
      ],
      slideDurationMs: 8000,
    });
    expect(xml).toContain('<p:animScale>');
    expect(xml).toContain('spid="3"');
    expect(xml).toContain('nodeType="withEffect"');
    expect(xml).toContain('<p:bldLst>');
  });

  it('文字逐条错开延迟', () => {
    const xml = buildTimingXml({
      level: 'cinematic',
      shapes: [
        { id: 3, kind: 'text' },
        { id: 4, kind: 'text' },
      ],
    });
    expect(xml).toContain('delay="260"');
    // cinematic 的 textStepMs 是 320，第二条应该是 260 + 320
    expect(xml).toContain('delay="580"');
  });
});

describe('addMotionToSlide', () => {
  it('插在 clrMapOvr 之后（schema 要求的顺序）', () => {
    const out = addMotionToSlide({ slideXml: SLIDE_XML, level: 'subtle', slideIndex: 1 });
    const clr = out.indexOf('</p:clrMapOvr>');
    const trans = out.indexOf('<p:transition');
    const timing = out.indexOf('<p:timing>');
    expect(clr).toBeGreaterThan(-1);
    expect(trans).toBeGreaterThan(clr);
    expect(timing).toBeGreaterThan(trans);
    expect(out.trimEnd().endsWith('</p:sld>')).toBe(true);
  });

  it('重导一次不会把动效叠起来', () => {
    const once = addMotionToSlide({ slideXml: SLIDE_XML, level: 'subtle', slideIndex: 1 });
    const twice = addMotionToSlide({ slideXml: once, level: 'subtle', slideIndex: 1 });
    expect(twice.match(/<p:timing>/g)?.length).toBe(1);
    expect(twice.match(/<mc:AlternateContent/g)?.length).toBe(1);
  });

  it('level=none 且不自动翻页时原样返回', () => {
    expect(addMotionToSlide({ slideXml: SLIDE_XML, level: 'none', slideIndex: 1 })).toBe(SLIDE_XML);
  });

  it('默认档位是克制', () => {
    expect(DEFAULT_MOTION_LEVEL).toBe('subtle');
  });
});

describe('applyShowPr', () => {
  const PRES = `<?xml version="1.0"?><p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:extLst/></p:presentationPr>`;

  it('循环时写入 loop=1', () => {
    const out = applyShowPr(PRES, true);
    expect(out).toContain('<p:showPr loop="1"');
    expect(out.indexOf('<p:showPr')).toBeLessThan(out.indexOf('<p:extLst'));
  });

  it('不循环时把已有的 showPr 去掉', () => {
    const withShow = applyShowPr(PRES, true);
    expect(applyShowPr(withShow, false)).not.toContain('<p:showPr');
  });

  it('根节点是自闭合时先展开再插（否则会拼出两个根节点）', () => {
    const selfClosed =
      '<?xml version="1.0"?><p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>';
    const out = applyShowPr(selfClosed, true);
    expect(out.match(/<p:presentationPr/g)?.length).toBe(1);
    expect(out.trimEnd().endsWith('</p:presentationPr>')).toBe(true);
    expect(out).toContain('<p:showPr loop="1"');
  });

  it('根节点没声明 a: 前缀时，在 showPr 上补一份', () => {
    const noA = '<?xml version="1.0"?><p:presentationPr xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:extLst/></p:presentationPr>';
    expect(applyShowPr(noA, true)).toContain('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"');
  });
});

describe('slideOrderFromPresentation', () => {
  it('按 sldIdLst 的顺序还原页序', () => {
    const order = slideOrderFromPresentation({
      presentationXml:
        '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
      presentationRelsXml:
        '<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>',
    });
    expect(order).toEqual(['ppt/slides/slide2.xml', 'ppt/slides/slide1.xml']);
  });
});
