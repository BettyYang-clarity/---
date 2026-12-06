import { jsPDF } from 'jspdf';
import {
  AISynastryAnalysis,
  SynastryResult,
  SynastryTone,
} from '../types/holistic';
import { SYNASTRY_RELATION_LABELS } from '../engines/synastryEngine';

export interface SynastryPdfExportInput {
  synastry: SynastryResult;
  aiAnalysis: AISynastryAnalysis | null;
  brandName?: string;
}

// High-DPI A4 backing resolution scaled by 1.28x (+~2pt readable A4 typography)
const BACKING_W = 1588;
const BACKING_H = 2246;
const PDF_FONT_SCALE = 1.28;
const PAGE_W = Math.round(BACKING_W / PDF_FONT_SCALE);
const PAGE_H = Math.round(BACKING_H / PDF_FONT_SCALE);
const MARGIN_X = 68;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const HEADER_SAFE_Y = 124;
const FOOTER_SAFE_Y = PAGE_H - 114;

const FONT_SERIF = '"Noto Serif TC", Georgia, serif';
const FONT_SANS = '"Noto Sans TC", -apple-system, BlinkMacSystemFont, sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, monospace';

const COLORS = {
  paper: '#FAF8F3',
  white: '#FFFFFF',
  inkGreen: '#152924',
  pine: '#2B5B4C',
  gold: '#9A7B3E',
  goldLight: '#C9A861',
  vermilion: '#A63A2B',
  slateBlue: '#244E70',
  textPrimary: '#1A2421',
  textBody: '#2F3E39',
  textMuted: '#64736D',
  hairline: '#DDD6C7',
  hairlineSoft: '#ECE6DA',
  surfaceSoft: '#F5F1E7',
  green: '#1E6B4B',
};

const TONE_COLOR: Record<SynastryTone, string> = {
  harmony: COLORS.green,
  complement: COLORS.pine,
  dynamic: COLORS.gold,
  caution: COLORS.vermilion,
};

class SynastryCanvasDoc {
  pages: HTMLCanvasElement[] = [];
  ctx!: CanvasRenderingContext2D;
  y = 0;
  private pairTitle: string;
  private relationLabel: string;
  private targetDate: string;
  private brandName: string;
  private chapterCounter = 0;

  constructor(
    pairTitle: string,
    relationLabel: string,
    targetDate: string,
    brandName = ''
  ) {
    this.pairTitle = pairTitle;
    this.relationLabel = relationLabel;
    this.targetDate = targetDate;
    this.brandName = brandName.trim();
    this.newPage(true);
  }

  nextChapterNum(): string {
    this.chapterCounter += 1;
    return String(this.chapterCounter).padStart(2, '0');
  }

  resetTextState() {
    this.ctx.textAlign = 'left';
    this.ctx.textBaseline = 'top';
    this.ctx.setLineDash([]);
  }

  newPage(isFirst = false) {
    const canvas = document.createElement('canvas');
    canvas.width = BACKING_W;
    canvas.height = BACKING_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('無法初始化合盤 PDF 畫布');
    ctx.setTransform(BACKING_W / PAGE_W, 0, 0, BACKING_H / PAGE_H, 0, 0);
    this.pages.push(canvas);
    this.ctx = ctx;

    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.strokeStyle = COLORS.hairline;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(36, 36, PAGE_W - 72, PAGE_H - 72);
    this.resetTextState();

    if (!isFirst) {
      ctx.font = `500 20px ${FONT_SERIF}`;
      ctx.fillStyle = COLORS.inkGreen;
      const left = this.fitText(
        `雙人全息合盤報告書・${this.pairTitle}（${this.relationLabel}）`,
        CONTENT_W - 300,
        `500 20px ${FONT_SERIF}`
      );
      ctx.fillText(left, MARGIN_X, 72);

      ctx.font = `400 18px ${FONT_MONO}`;
      ctx.fillStyle = COLORS.textMuted;
      const rw = ctx.measureText(this.targetDate).width;
      ctx.fillText(this.targetDate, PAGE_W - MARGIN_X - rw, 74);

      ctx.strokeStyle = COLORS.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, 108);
      ctx.lineTo(PAGE_W - MARGIN_X, 108);
      ctx.stroke();

      this.y = HEADER_SAFE_Y + 14;
    } else {
      this.y = 76;
    }
  }

  ensureSpace(neededHeight: number) {
    if (this.y + neededHeight > FOOTER_SAFE_Y) {
      this.newPage(false);
    }
  }

  fitText(text: string, maxWidth: number, font: string): string {
    this.ctx.font = font;
    if (this.ctx.measureText(text).width <= maxWidth) return text;
    let trimmed = text;
    while (trimmed.length > 2 && this.ctx.measureText(`${trimmed}…`).width > maxWidth) {
      trimmed = trimmed.slice(0, -1);
    }
    return `${trimmed}…`;
  }

  wrapText(text: string, maxWidth: number, font: string): string[] {
    this.ctx.font = font;
    const safeWidth = Math.max(40, maxWidth - 4);
    const paragraphs = text.split(/\r?\n/);
    const lines: string[] = [];
    for (const para of paragraphs) {
      if (!para.trim()) {
        lines.push('');
        continue;
      }
      let current = '';
      for (const ch of para) {
        const candidate = current + ch;
        if (this.ctx.measureText(candidate).width > safeWidth && current) {
          lines.push(current);
          current = ch;
        } else {
          current = candidate;
        }
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  drawCardBox(
    x: number,
    y: number,
    w: number,
    h: number,
    fill = COLORS.white,
    stroke = COLORS.hairline
  ) {
    const ctx = this.ctx;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x, y, w, h);
  }

  drawSectionHeader(title: string, subtitle?: string) {
    const num = this.nextChapterNum();
    const titleFont = `700 27px ${FONT_SERIF}`;
    const subFont = `400 17.5px ${FONT_SANS}`;
    const titleLines = this.wrapText(title, CONTENT_W - 56, titleFont);
    const subLines = subtitle
      ? this.wrapText(subtitle, CONTENT_W - 56, subFont)
      : [];
    const headerH =
      titleLines.length * 36 +
      (subLines.length > 0 ? 6 + subLines.length * 25 : 0) +
      28;

    this.ensureSpace(headerH + 90);
    const ctx = this.ctx;
    this.resetTextState();

    ctx.font = `600 22px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.gold;
    ctx.fillText(num, MARGIN_X, this.y + 4);

    ctx.font = titleFont;
    ctx.fillStyle = COLORS.inkGreen;
    titleLines.forEach((l) => {
      ctx.fillText(l, MARGIN_X + 50, this.y);
      this.y += 36;
    });

    if (subLines.length > 0) {
      this.y += 4;
      ctx.font = subFont;
      ctx.fillStyle = COLORS.textMuted;
      subLines.forEach((l) => {
        ctx.fillText(l, MARGIN_X + 50, this.y);
        this.y += 25;
      });
    }

    ctx.strokeStyle = COLORS.inkGreen;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, this.y + 6);
    ctx.lineTo(PAGE_W - MARGIN_X, this.y + 6);
    ctx.stroke();

    this.y += 26;
  }

  drawEditorialCard(opts: {
    kicker: string;
    accent: string;
    headline: string;
    bgTint?: string;
    blocks: Array<{ label?: string; labelColor?: string; text: string }>;
  }) {
    const innerW = CONTENT_W - 48;
    const headFont = `700 21px ${FONT_SERIF}`;
    const bodyFont = `400 17.5px ${FONT_SANS}`;

    const hLines = this.wrapText(opts.headline, innerW, headFont);
    const wrapped = opts.blocks.map((b) => ({
      ...b,
      lines: this.wrapText(
        b.label ? `${b.label}：${b.text}` : b.text,
        innerW,
        bodyFont
      ),
    }));

    const headerH = 20 + 26 + hLines.length * 31 + 12;
    const bodyH =
      wrapped.reduce((s, b) => s + b.lines.length * 28 + 10, 0) + 14;
    const totalH = headerH + bodyH;

    this.ensureSpace(totalH + 18);
    this.drawCardBox(MARGIN_X, this.y, CONTENT_W, totalH, COLORS.white, COLORS.hairline);

    const ctx = this.ctx;
    this.resetTextState();

    if (opts.bgTint) {
      ctx.fillStyle = opts.bgTint;
      ctx.fillRect(MARGIN_X + 1, this.y + 1, CONTENT_W - 2, headerH - 4);
      ctx.strokeStyle = COLORS.hairlineSoft;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, this.y + headerH - 4);
      ctx.lineTo(MARGIN_X + CONTENT_W, this.y + headerH - 4);
      ctx.stroke();
    }

    let ly = this.y + 20;
    ctx.font = `600 16px ${FONT_SANS}`;
    ctx.fillStyle = opts.accent;
    ctx.fillText(opts.kicker, MARGIN_X + 24, ly);
    ly += 26;

    ctx.font = headFont;
    ctx.fillStyle = COLORS.inkGreen;
    hLines.forEach((l) => {
      ctx.fillText(l, MARGIN_X + 24, ly);
      ly += 31;
    });
    ly += 12;

    wrapped.forEach((b) => {
      ctx.font = bodyFont;
      b.lines.forEach((l, idx) => {
        ctx.fillStyle = idx === 0 && b.labelColor ? b.labelColor : COLORS.textBody;
        ctx.fillText(l, MARGIN_X + 24, ly);
        ly += 28;
      });
      ly += 10;
    });

    this.y += totalH + 18;
  }

  finalizeFooters() {
    const total = this.pages.length;
    const exportedAt = new Date().toLocaleDateString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });

    this.pages.forEach((canvas, idx) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(BACKING_W / PAGE_W, 0, 0, BACKING_H / PAGE_H, 0, 0);

      const lineY = PAGE_H - 96;
      ctx.setLineDash([]);
      ctx.strokeStyle = COLORS.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, lineY);
      ctx.lineTo(PAGE_W - MARGIN_X, lineY);
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `400 17px ${FONT_SANS}`;
      ctx.fillStyle = COLORS.textMuted;
      const footerLeft = this.brandName
        ? `${this.brandName} · 雙人全息合盤報告書 · 報告生成日 ${exportedAt}`
        : `全息人生地圖工作台｜雙人三系統合盤報告書 · 報告生成日 ${exportedAt}`;
      ctx.fillText(footerLeft, MARGIN_X, lineY + 14);

      const pageText = `第 ${idx + 1} / ${total} 頁`;
      ctx.font = `500 17px ${FONT_MONO}`;
      const pw = ctx.measureText(pageText).width;
      ctx.fillText(pageText, PAGE_W - MARGIN_X - pw, lineY + 14);
    });
  }
}

export async function exportSynastryPdfReport(
  input: SynastryPdfExportInput
): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const { synastry, aiAnalysis, brandName } = input;
  const { clientA, clientB, relationType, targetDate } = synastry;
  const relationLabel = SYNASTRY_RELATION_LABELS[relationType] ?? relationType;
  const pairTitle = `${clientA.name} × ${clientB.name}`;

  const doc = new SynastryCanvasDoc(
    pairTitle,
    relationLabel,
    targetDate,
    brandName ?? ''
  );

  // =========================================================================
  // Cover Masthead
  // =========================================================================
  {
    const ctx = doc.ctx;
    doc.resetTextState();
    const innerW = CONTENT_W - 72;
    const bannerH = 224;

    ctx.fillStyle = COLORS.inkGreen;
    ctx.fillRect(MARGIN_X, doc.y, CONTENT_W, bannerH);
    ctx.strokeStyle = COLORS.goldLight;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(MARGIN_X + 12, doc.y + 12, CONTENT_W - 24, bannerH - 24);

    let by = doc.y + 30;
    ctx.font = `500 18px ${FONT_SANS}`;
    ctx.fillStyle = COLORS.goldLight;
    const kicker = brandName?.trim()
      ? `${brandName.trim()} ｜ 雙人全息合盤報告書（${relationLabel}視角）`
      : `東方命理 × 西方原型 ｜ 雙人全息合盤報告書（${relationLabel}視角）`;
    ctx.fillText(doc.fitText(kicker, innerW, `500 18px ${FONT_SANS}`), MARGIN_X + 36, by);
    by += 38;

    ctx.font = `700 40px ${FONT_SERIF}`;
    ctx.fillStyle = '#FAF8F3';
    ctx.fillText(
      doc.fitText(`${pairTitle}・關係全息合盤指南`, innerW, `700 40px ${FONT_SERIF}`),
      MARGIN_X + 36,
      by
    );
    by += 62;

    ctx.font = `400 18.5px ${FONT_SANS}`;
    ctx.fillStyle = '#C9D7D2';
    ctx.fillText(
      doc.fitText(
        `甲方：${clientA.name}（${clientA.gender} · ${clientA.birthDate} ${clientA.birthTime}）    ｜    乙方：${clientB.name}（${clientB.gender} · ${clientB.birthDate} ${clientB.birthTime}）`,
        innerW,
        `400 18.5px ${FONT_SANS}`
      ),
      MARGIN_X + 36,
      by
    );
    by += 32;

    ctx.font = `400 17px ${FONT_MONO}`;
    ctx.fillStyle = '#A8BCB4';
    ctx.fillText(`關係情境：${relationLabel}  |  推演基準日：${targetDate}`, MARGIN_X + 36, by);

    doc.y += bannerH + 22;

    // 4-Column Executive Strip
    const colW = CONTENT_W / 4;
    const colInnerW = colW - 32;
    const mainFont = `700 19px ${FONT_SERIF}`;
    const subFont = `400 15px ${FONT_SANS}`;
    const anchors = [
      {
        kicker: '八字日主關係',
        main: synastry.bazi.dayMasterRelation.relationLabel,
        sub: `${synastry.bazi.dayMasterRelation.stemA}${synastry.bazi.dayMasterRelation.elementA} × ${synastry.bazi.dayMasterRelation.stemB}${synastry.bazi.dayMasterRelation.elementB}`,
      },
      {
        kicker: '紫微角色互映',
        main: `${clientA.name}落${synastry.ziwei.aInB.landsInTargetPalace}`,
        sub: `${clientB.name}落${synastry.ziwei.bInA.landsInTargetPalace}`,
      },
      {
        kicker: '塔羅合盤主題牌',
        main: `${synastry.tarot.compositeCard.displayNumber} ${synastry.tarot.compositeCard.name}`,
        sub: synastry.tarot.sameConstellation ? '同星座靈魂家族' : '跨家族互補激盪',
      },
      {
        kicker: `${synastry.ziwei.currentYearSync.year} 流年節奏`,
        main: `${synastry.tarot.yearCycleSync.aYearCard} × ${synastry.tarot.yearCycleSync.bYearCard}`,
        sub: '年度個人流年牌對照',
      },
    ].map((a) => ({
      ...a,
      mainLines: doc.wrapText(a.main, colInnerW, mainFont).slice(0, 2),
      subLines: doc.wrapText(a.sub, colInnerW, subFont).slice(0, 2),
    }));

    const maxM = Math.max(1, ...anchors.map((a) => a.mainLines.length));
    const maxS = Math.max(1, ...anchors.map((a) => a.subLines.length));
    const stripH = 44 + maxM * 27 + 6 + maxS * 21 + 16;

    doc.drawCardBox(MARGIN_X, doc.y, CONTENT_W, stripH, COLORS.white, COLORS.hairline);
    anchors.forEach((a, i) => {
      const cx = MARGIN_X + i * colW;
      if (i > 0) {
        ctx.strokeStyle = COLORS.hairlineSoft;
        ctx.beginPath();
        ctx.moveTo(cx, doc.y + 14);
        ctx.lineTo(cx, doc.y + stripH - 14);
        ctx.stroke();
      }
      let ay = doc.y + 16;
      ctx.font = `500 15px ${FONT_SANS}`;
      ctx.fillStyle = COLORS.textMuted;
      ctx.fillText(a.kicker, cx + 16, ay);
      ay += 26;

      ctx.font = mainFont;
      ctx.fillStyle = COLORS.inkGreen;
      a.mainLines.forEach((l) => {
        ctx.fillText(l, cx + 16, ay);
        ay += 27;
      });
      ay += 4;

      ctx.font = subFont;
      ctx.fillStyle = COLORS.textMuted;
      a.subLines.forEach((l) => {
        ctx.fillText(l, cx + 16, ay);
        ay += 21;
      });
    });

    doc.y += stripH + 26;
  }

  // =========================================================================
  // Section 0: Relation-Specific 3-System Context Lens
  // =========================================================================
  doc.drawEditorialCard({
    kicker: `專屬關係焦點 · ${synastry.contextLens.relationLabel}（核心宮位：${synastry.contextLens.keyPalaces.join('・')}）`,
    accent: COLORS.slateBlue,
    headline: synastry.contextLens.focusHeadline,
    bgTint: '#F3F7FA',
    blocks: [
      {
        label: synastry.contextLens.baziLens.title,
        labelColor: COLORS.pine,
        text: `${synastry.contextLens.baziLens.summary} 留意：${synastry.contextLens.baziLens.watchOut}`,
      },
      {
        label: synastry.contextLens.ziweiLens.title,
        labelColor: COLORS.inkGreen,
        text: `${synastry.contextLens.ziweiLens.summary} 留意：${synastry.contextLens.ziweiLens.watchOut}`,
      },
      {
        label: synastry.contextLens.tarotLens.title,
        labelColor: COLORS.gold,
        text: `${synastry.contextLens.tarotLens.summary} 留意：${synastry.contextLens.tarotLens.watchOut}`,
      },
      {
        label: '一句話相處總結',
        labelColor: COLORS.slateBlue,
        text: synastry.contextLens.bottomLineAdvice,
      },
    ],
  });

  // =========================================================================
  // Section 1: AI Deep Synastry Synthesis (if available, put right up front!)
  // =========================================================================
  if (aiAnalysis) {
    doc.drawSectionHeader(
      `AI 雙人深度合盤總評與相處守則（${relationLabel}）`,
      '綜合紫微飛星、八字五行互補與塔羅合盤原型，提煉你們的真實默契、磨合解法與行動守則'
    );

    doc.drawEditorialCard({
      kicker: '關係全息肖像',
      accent: COLORS.gold,
      headline: aiAnalysis.relationshipPortrait.headline,
      bgTint: '#FCF9F0',
      blocks: [
        { text: aiAnalysis.relationshipPortrait.summary },
        ...(aiAnalysis.relationshipPortrait.keywords?.length
          ? [
              {
                label: '關係核心關鍵詞',
                labelColor: COLORS.gold,
                text: aiAnalysis.relationshipPortrait.keywords.join('  ·  '),
              },
            ]
          : []),
      ],
    });

    if (aiAnalysis.synergyHighlights?.length) {
      doc.drawEditorialCard({
        kicker: '一、默契亮點與真實互補',
        accent: COLORS.green,
        headline: '你們天生最容易互相加分的地方',
        bgTint: '#F4FAF7',
        blocks: aiAnalysis.synergyHighlights.map((item, idx) => ({
          label: `亮點 ${idx + 1}・${item.title}`,
          labelColor: COLORS.green,
          text: `${item.insight}（依據：${item.evidence}）`,
        })),
      });
    }

    if (aiAnalysis.frictionPoints?.length) {
      doc.drawEditorialCard({
        kicker: '二、結構性磨合盲點與化解之道',
        accent: COLORS.vermilion,
        headline: '提前看懂最容易踩雷的地方，就能少走許多彎路',
        bgTint: '#FDF6F5',
        blocks: aiAnalysis.frictionPoints.map((item, idx) => ({
          label: `磨合 ${idx + 1}・${item.title}`,
          labelColor: COLORS.vermilion,
          text: `${item.resolution}（依據：${item.evidence}）`,
        })),
      });
    }

    doc.drawEditorialCard({
      kicker: '三、互動角色定位與今年流年節奏',
      accent: COLORS.slateBlue,
      headline: '彼此在對方生命中扮演的真實角色',
      bgTint: '#F3F7FA',
      blocks: [
        {
          label: `${clientA.name} 對 ${clientB.name} 的影響`,
          labelColor: COLORS.inkGreen,
          text: aiAnalysis.roleAndDynamics.aImpactOnB,
        },
        {
          label: `${clientB.name} 對 ${clientA.name} 的影響`,
          labelColor: COLORS.pine,
          text: aiAnalysis.roleAndDynamics.bImpactOnA,
        },
        {
          label: '今年流年互動節奏',
          labelColor: COLORS.gold,
          text: aiAnalysis.roleAndDynamics.currentYearRhythm,
        },
      ],
    });

    if (aiAnalysis.practicalAdvice?.length) {
      doc.drawEditorialCard({
        kicker: '四、帶得走的實務相處守則',
        accent: COLORS.inkGreen,
        headline: `專為「${relationLabel}」設計的落地溝通與合作原則`,
        bgTint: '#F4F7F5',
        blocks: aiAnalysis.practicalAdvice.map((adv, idx) => ({
          label: `守則 ${idx + 1}・${adv.focus}`,
          labelColor: COLORS.pine,
          text: adv.action,
        })),
      });
    }
  }

  // =========================================================================
  // Section 2: Bazi Synastry Energy & Complementarity
  // =========================================================================
  doc.drawSectionHeader(
    '子平八字合盤：能量互動與五行互補',
    '從日主相生相剋、日支內在默契與五行互補，看兩人在一起的能量流動'
  );

  const complementSummary = [
    synastry.bazi.bSupplementsA.length
      ? `${clientB.name} 補足 ${clientA.name} 較缺的五行：${synastry.bazi.bSupplementsA.join('、')}`
      : `${clientA.name} 原局五行未特別依賴對方單一元素補足`,
    synastry.bazi.aSupplementsB.length
      ? `${clientA.name} 補足 ${clientB.name} 較缺的五行：${synastry.bazi.aSupplementsB.join('、')}`
      : `${clientB.name} 原局五行未特別依賴對方單一元素補足`,
    synastry.bazi.sharedMissingElements.length
      ? `雙方共同稀缺五行：${synastry.bazi.sharedMissingElements.join('、')}（建議透過環境或外部夥伴補足）`
      : '雙方五行合計覆蓋完整，無共同空缺元素',
  ].join('；');

  doc.drawEditorialCard({
    kicker: '八字核心結構對照',
    accent: TONE_COLOR[synastry.bazi.dayMasterRelation.tone],
    headline: `日主「${synastry.bazi.dayMasterRelation.relationLabel}」 · 日支「${synastry.bazi.dayBranchRelation.relationLabel}」`,
    bgTint: '#F5FAF7',
    blocks: [
      {
        label: '日主外在互動',
        labelColor: COLORS.pine,
        text: synastry.bazi.dayMasterRelation.summary,
      },
      {
        label: '日支私下默契',
        labelColor: COLORS.inkGreen,
        text: synastry.bazi.dayBranchRelation.summary,
      },
      {
        label: '五行互補結構',
        labelColor: COLORS.gold,
        text: complementSummary,
      },
      ...(synastry.bazi.noblemanLinks.length > 0
        ? [
            {
              label: '天乙／貴人連結',
              labelColor: COLORS.green,
              text: synastry.bazi.noblemanLinks
                .map((n) => `${n.direction}（${n.starName}）：${n.detail}`)
                .join('；'),
            },
          ]
        : []),
    ],
  });

  // =========================================================================
  // Section 3: Ziwei Role Mirror & Flying Mutagens
  // =========================================================================
  doc.drawSectionHeader(
    '紫微斗數合盤：宮位角色互映與飛星四化',
    '看彼此命宮落入對方哪個生活領域，以及互動時的資源流動與在意執念'
  );

  doc.drawEditorialCard({
    kicker: '紫微角色定位與星曜氣場',
    accent: COLORS.inkGreen,
    headline: `${synastry.ziwei.starArchetypeMatch.groupA} × ${synastry.ziwei.starArchetypeMatch.groupB}`,
    bgTint: '#F4F7F5',
    blocks: [
      {
        label: '雙星原型氣場',
        labelColor: COLORS.inkGreen,
        text: synastry.ziwei.starArchetypeMatch.summary,
      },
      {
        label: `${clientA.name} 在 ${clientB.name} 生命中的角色`,
        labelColor: COLORS.pine,
        text: `落入「${synastry.ziwei.aInB.landsInTargetPalace}」——${synastry.ziwei.aInB.roleInterpretation}`,
      },
      {
        label: `${clientB.name} 在 ${clientA.name} 生命中的角色`,
        labelColor: COLORS.gold,
        text: `落入「${synastry.ziwei.bInA.landsInTargetPalace}」——${synastry.ziwei.bInA.roleInterpretation}`,
      },
      ...(synastry.ziwei.aFliesToB.length > 0
        ? [
            {
              label: `${clientA.name} 飛星影響 ${clientB.name}`,
              labelColor: COLORS.slateBlue,
              text: synastry.ziwei.aFliesToB
                .map((h) => `${h.starName}化${h.mutagen}入${h.targetPalaceName}`)
                .join(' · '),
            },
          ]
        : []),
      ...(synastry.ziwei.bFliesToA.length > 0
        ? [
            {
              label: `${clientB.name} 飛星影響 ${clientA.name}`,
              labelColor: COLORS.slateBlue,
              text: synastry.ziwei.bFliesToA
                .map((h) => `${h.starName}化${h.mutagen}入${h.targetPalaceName}`)
                .join(' · '),
            },
          ]
        : []),
    ],
  });

  // =========================================================================
  // Section 4: Tarot Composite Archetype
  // =========================================================================
  doc.drawSectionHeader(
    '生日塔羅合盤：關係靈魂主題與流年同步',
    '以 Mary K. Greer 生日塔羅合盤牌，照見這段關係的共同使命與成長功課'
  );

  doc.drawEditorialCard({
    kicker: `合盤主題牌（${synastry.tarot.compositeFormula}）`,
    accent: COLORS.gold,
    headline: `No.${synastry.tarot.compositeCard.displayNumber} ${synastry.tarot.compositeCard.name}（${synastry.tarot.compositeCard.englishName}）`,
    bgTint: '#FCF9F0',
    blocks: [
      {
        label: '關係核心本質',
        labelColor: COLORS.gold,
        text: synastry.tarot.compositeCard.essence,
      },
      {
        label: '正向顯化（最好狀態）',
        labelColor: COLORS.green,
        text: synastry.tarot.compositeCard.lightSide,
      },
      {
        label: '失衡警訊（需避開的循環）',
        labelColor: COLORS.vermilion,
        text: synastry.tarot.compositeCard.shadowSide,
      },
      {
        label: '共同成長功課',
        labelColor: COLORS.inkGreen,
        text: synastry.tarot.compositeCard.growthLesson,
      },
      {
        label: '星座家族呼應',
        labelColor: COLORS.pine,
        text: synastry.tarot.constellationSummary,
      },
      {
        label: '雙方今年個人流年牌',
        labelColor: COLORS.slateBlue,
        text: `${clientA.name}「${synastry.tarot.yearCycleSync.aYearCard}」（換牌 ${synastry.tarot.yearCycleSync.aNextSwitch}） × ${clientB.name}「${synastry.tarot.yearCycleSync.bYearCard}」（換牌 ${synastry.tarot.yearCycleSync.bNextSwitch}）`,
      },
    ],
  });

  doc.finalizeFooters();

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  doc.pages.forEach((canvas, idx) => {
    if (idx > 0) pdf.addPage('a4', 'portrait');
    const imgData = canvas.toDataURL('image/jpeg', 0.94);
    pdf.addImage(imgData, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
  });

  const safeA = clientA.name.replace(/[\\/:*?"<>|]/g, '_');
  const safeB = clientB.name.replace(/[\\/:*?"<>|]/g, '_');
  pdf.save(`雙人全息合盤_${safeA}x${safeB}_${relationLabel}_${targetDate}.pdf`);
}
