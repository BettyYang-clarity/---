import {
  BaziChartResult,
  ClientProfile,
  HolisticChartSummaryPayload,
  HoroscopeScope,
  TarotChartResult,
  ZiweiChartResult,
} from '../types/holistic';
import { getSanFangSiZhengIndices } from './ziweiEngine';
import { calculateLifeGuidance } from './lifeGuidanceEngine';
import { calculateTenYearTrend } from './tenYearTrendEngine';
import { calculateUpcomingAlerts } from './upcomingAlertsEngine';

export const SCOPE_LABELS: Record<HoroscopeScope, string> = {
  origin: '本命原局',
  decadal: '大限・大運',
  yearly: '流年運勢',
  monthly: '流月節律',
  daily: '流日氣場',
};

function formatStarList(
  stars: Array<{ name: string; brightness?: string; mutagen?: string }>
): string[] {
  return stars.map((s) => {
    const parts = [s.name];
    if (s.brightness) parts.push(`(${s.brightness})`);
    if (s.mutagen) parts.push(`[化${s.mutagen}]`);
    return parts.join('');
  });
}

function formatPalaceMajors(p: {
  majorStars: Array<{ name: string; brightness?: string; mutagen?: string }>;
  isEmptyPalace?: boolean;
  borrowedMajorStars?: Array<{ name: string; brightness?: string; mutagen?: string }>;
  borrowedFromPalaceName?: string;
}): string[] {
  if (p.majorStars.length > 0) {
    return formatStarList(p.majorStars);
  }
  if (p.borrowedMajorStars && p.borrowedMajorStars.length > 0) {
    return [
      `空宮借對宮${p.borrowedFromPalaceName ?? ''}：${formatStarList(p.borrowedMajorStars).join('、')}`,
    ];
  }
  return ['空宮'];
}

export function buildHolisticPayload(
  client: ClientProfile,
  ziwei: ZiweiChartResult,
  bazi: BaziChartResult,
  tarot: TarotChartResult,
  targetDate: string,
  activeScope: HoroscopeScope,
  includeFutureContext = false
): HolisticChartSummaryPayload {
  const mingPalace = ziwei.palaces[ziwei.mingPalaceIndex];
  const bodyPalace = ziwei.palaces[ziwei.bodyPalaceIndex];

  const sf = getSanFangSiZhengIndices(ziwei.mingPalaceIndex);
  const sanFangIndices = [sf.self, sf.opposite, sf.triadA, sf.triadB];
  const sanFangSiZhengSummary = sanFangIndices.map((idx) => {
    const p = ziwei.palaces[idx];
    const majors = formatPalaceMajors(p).join('、');
    const minors = p.minorStars.map((s) => s.name).join('、');
    return `${p.name}(${p.heavenlyStem}${p.earthlyBranch})：主星[${majors}]${
      minors ? ` 輔星[${minors}]` : ''
    }`;
  });

  const keyPalaceNames = ['命宮', '財帛', '官祿', '遷移', '夫妻', '福德', '疾厄'];
  const keyPalaces = keyPalaceNames
    .map((targetName) => ziwei.palaces.find((p) => p.name === targetName))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .map((p) => {
      const mutagens = [...p.majorStars, ...p.minorStars]
        .filter((s) => s.mutagen)
        .map((s) => `${s.name}化${s.mutagen}`);
      return {
        name: p.name,
        ganZhi: `${p.heavenlyStem}${p.earthlyBranch}`,
        majorStars: formatPalaceMajors(p),
        mutagens,
      };
    });

  // Bazi pillars ordered Year Month Day Hour for standard reading string
  const yearP = bazi.pillars.find((p) => p.label === '年柱');
  const monthP = bazi.pillars.find((p) => p.label === '月柱');
  const dayP = bazi.pillars.find((p) => p.label === '日柱');
  const hourP = bazi.pillars.find((p) => p.label === '時柱');
  const fourPillars = [yearP, monthP, dayP, hourP]
    .filter(Boolean)
    .map((p) => `${p!.stem}${p!.branch}`)
    .join(' ');

  const activeDecade = bazi.targetFlow.activeDecade;
  const currentDecadeStr = activeDecade
    ? `${activeDecade.ganZhi}（${activeDecade.tenStar}，${activeDecade.startAge}~${activeDecade.endAge}歲，${activeDecade.startYear}~${activeDecade.endYear}年）`
    : '尚未起運（童限階段）';

  const decPalace = ziwei.palaces[ziwei.activeDecadalInfo.index];
  const yrPalace = ziwei.palaces[ziwei.activeYearlyInfo.index];
  const moPalace = ziwei.palaces[ziwei.activeMonthlyInfo.index];
  const dyPalace = ziwei.palaces[ziwei.activeDailyInfo.index];

  return {
    client: {
      name: client.name,
      gender: client.gender,
      solarBirthDate: client.birthDate,
      birthTime: client.birthTime,
      lunarBirthDate: ziwei.lunarDate,
      ...(client.notes?.trim()
        ? { realWorldNotes: client.notes.trim().slice(0, 2500) }
        : {}),
    },
    targetContext: {
      targetDate,
      activeScope,
      activeScopeLabel: SCOPE_LABELS[activeScope],
    },
    ziwei: {
      fiveElementsClass: ziwei.fiveElementsClass,
      soulLord: ziwei.soulLord,
      bodyLord: ziwei.bodyLord,
      mingPalace: {
        ganZhi: `${mingPalace.heavenlyStem}${mingPalace.earthlyBranch}`,
        majorStars: formatPalaceMajors(mingPalace),
        minorStars: mingPalace.minorStars.map((s) => s.name),
        sanFangSiZhengSummary,
      },
      bodyPalace: {
        name: bodyPalace.name,
        ganZhi: `${bodyPalace.heavenlyStem}${bodyPalace.earthlyBranch}`,
        majorStars: formatPalaceMajors(bodyPalace),
      },
      keyPalaces,
      mutagenTable: ziwei.mutagenTable,
      currentDecadal: `大限命宮落本命${decPalace.name}(${ziwei.activeDecadalInfo.ganZhi}，${ziwei.activeDecadalInfo.range[0]}-${ziwei.activeDecadalInfo.range[1]}歲)，主星：${formatPalaceMajors(decPalace).join('、')}`,
      currentYearly: `流年命宮落本命${yrPalace.name}(${ziwei.activeYearlyInfo.ganZhi})，主星：${formatPalaceMajors(yrPalace).join('、')}`,
      currentMonthly: `流月命宮落本命${moPalace.name}(${ziwei.activeMonthlyInfo.ganZhi})，主星：${formatPalaceMajors(moPalace).join('、')}`,
      currentDaily: `流日命宮落本命${dyPalace.name}(${ziwei.activeDailyInfo.ganZhi})`,
    },
    bazi: {
      fourPillars,
      dayMaster: `${bazi.dayMaster.stem}（${bazi.dayMaster.yinYang}${bazi.dayMaster.element}）`,
      dayKongWang: bazi.dayKongWang,
      elementCounts: bazi.elementCounts,
      strengthVerdict: `${bazi.strengthAnalysis.verdict}（生扶 ${bazi.strengthAnalysis.supportScore}% / 剋洩耗 ${bazi.strengthAnalysis.drainScore}%）`,
      favorableElements: bazi.strengthAnalysis.favorableElements,
      unfavorableElements: bazi.strengthAnalysis.unfavorableElements,
      strengthRationale: `${bazi.strengthAnalysis.rationale} ${bazi.strengthAnalysis.climateNote}`,
      natalInteractions: bazi.natalInteractions.map(
        (it) => `${it.kind}・${it.label}（${it.pillars}）`
      ),
      pillarDetails: bazi.pillars.map((p) => ({
        label: p.label,
        ganZhi: `${p.stem}${p.branch}`,
        tenStar: p.tenStar,
        hiddenStems: p.hiddenStems.map((h) => `${h.stem}(${h.tenStar})`),
        terrain: p.terrain,
        sound: p.sound,
        shenSha: p.shenSha.map((s) => s.name),
      })),
      currentDecade: currentDecadeStr,
      currentFlow: {
        year: `${bazi.targetFlow.yearGanZhi}（${bazi.targetFlow.yearTenStar}，神煞：${bazi.targetFlow.yearPillar.shenSha.map((s) => s.name).join('、') || '無'}）`,
        month: `${bazi.targetFlow.monthGanZhi}（${bazi.targetFlow.monthTenStar}）`,
        day: `${bazi.targetFlow.dayGanZhi}（${bazi.targetFlow.dayTenStar}）`,
      },
    },
    tarot: {
      constellation: `${tarot.constellation.id} 號${tarot.constellation.name}（${tarot.constellation.title}）`,
      constellationTheme: tarot.constellation.theme,
      personalityCard: `${tarot.personalityCard.displayNumber} ${tarot.personalityCard.name} (${tarot.personalityCard.englishName})`,
      soulCard: `${tarot.soulCard.displayNumber} ${tarot.soulCard.name} (${tarot.soulCard.englishName})`,
      isSpecialCase19: tarot.isSpecialCase19,
      shadowCards: tarot.shadowCards.map(
        (c) => `${c.displayNumber} ${c.name} (${c.englishName})`
      ),
      currentYearCard: `${tarot.currentYearCard.card.displayNumber} ${tarot.currentYearCard.card.name}`,
      currentYearRootCard: tarot.currentYearCard.rootCard
        ? `${tarot.currentYearCard.rootCard.displayNumber} ${tarot.currentYearCard.rootCard.name}`
        : null,
      currentMonthCard: `${tarot.currentMonthCard.month}月流月牌：${tarot.currentMonthCard.card.displayNumber} ${tarot.currentMonthCard.card.name}（${tarot.currentMonthCard.formula}）`,
      yearCyclePeriod: `${tarot.currentYearCard.periodStart} 至 ${tarot.currentYearCard.periodEnd}`,
      nextSwitchDate: tarot.nextSwitchDate,
    },
    ...(includeFutureContext
      ? (() => {
          const guidance = calculateLifeGuidance(
            client,
            ziwei,
            bazi,
            tarot,
            targetDate
          );
          const trend = calculateTenYearTrend(client, targetDate);
          const alerts = calculateUpcomingAlerts(client, targetDate);
          const sp = guidance.stagePosition;
          return {
            futureContext: {
              actualAge: sp.actualAge,
              decadeProgress: `${sp.decadeTitle}（${sp.currentStage.yearRange}），目前第 ${sp.yearInDecade}/10 年（${sp.phaseLabel}），剩餘 ${sp.yearsRemaining} 年`,
              currentDecadeTheme: sp.currentStage.plainTheme,
              nextDecadeShift: sp.nextShiftYear
                ? `預計 ${sp.nextShiftYear} 年（實歲 ${sp.nextShiftAge} 歲）進入下一段十年`
                : '目前處於穩定累積階段',
              nextDecadeTheme: sp.nextStage
                ? `${sp.nextStage.ageRange}（${sp.nextStage.yearRange}）：${sp.nextStage.plainTheme} [${sp.nextStage.technicalLabel}]`
                : '尚未進入下一大限換軌區間',
              upcomingYears: trend.points.slice(0, 6).map((pt) => ({
                year: pt.year,
                age: pt.age,
                ganZhi: pt.ganZhi,
                compositeScore: pt.compositeScore,
                ziweiYearlyPalace: `${pt.ziweiYearlyPalaceName}（${pt.ziweiYearlyMajorStars.join('、') || '空宮'}）${pt.ziweiYearlyMutagenSummary ? `｜${pt.ziweiYearlyMutagenSummary}` : ''}`,
                baziTenStar: `${pt.baziYearTenStar}・${pt.baziYearTerrain}${pt.baziBranchRelation ? `（${pt.baziBranchRelation}）` : ''}`,
                tarotYearCard: `${pt.tarotYearCardDisplayNumber} ${pt.tarotYearCardName}${pt.tarotRootCardName ? `（輔：${pt.tarotRootCardName}）` : ''}`,
                turningLabel: pt.turningPoint?.label ?? null,
                highlight: pt.highlightSummary,
              })),
              tenYearPeak: `${trend.peakPoint.year} 年（${trend.peakPoint.ganZhi}，綜合動能 ${trend.peakPoint.compositeScore}）：${trend.peakPoint.highlightSummary}`,
              tenYearTrough: `${trend.troughPoint.year} 年（${trend.troughPoint.ganZhi}，綜合動能 ${trend.troughPoint.compositeScore}）：${trend.troughPoint.highlightSummary}`,
              next90DaysHighlights: alerts.items
                .slice(0, 4)
                .map(
                  (a) =>
                    `${a.date} ${a.title}（${a.signalLabel}）：${a.summary} 建議：${a.actionTip}`
                ),
            },
          };
        })()
      : {}),
  };
}
