import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolvePort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (argv[i].startsWith('--port=')) {
      const parsed = Number(argv[i].slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return Number(process.env.PORT || 3000);
}

const PORT = resolvePort();
const distPath = path.resolve(__dirname, 'dist');
const hasDistBuild = fs.existsSync(path.join(distPath, 'index.html'));
const isDev =
  process.env.APP_MODE === 'dev' ||
  (!hasDistBuild && process.env.NODE_ENV !== 'production');
const MODEL_NAME = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isRetryableError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.includes('429') ||
    raw.includes('503') ||
    raw.includes('UNAVAILABLE') ||
    raw.includes('DEADLINE_EXCEEDED')
  );
}

async function withBackoff<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isRetryableError(err)) {
        const delayMs = 1200 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function sanitizeErrorSnippet(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[REDACTED_KEY]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function extractUpstreamReason(raw: string): string {
  try {
    const start = raw.indexOf('{');
    if (start >= 0) {
      const parsed = JSON.parse(raw.slice(start));
      const errObj = parsed?.error ?? parsed;
      const status = errObj?.status ? `${errObj.status}` : '';
      const code = errObj?.code ? `${errObj.code}` : '';
      const msg = errObj?.message ? `${errObj.message}` : '';
      const joined = [code, status, msg].filter(Boolean).join(' · ');
      if (joined) return sanitizeErrorSnippet(joined);
    }
  } catch {
    // Fallback to raw snippet
  }
  return sanitizeErrorSnippet(raw);
}

function classifyGeminiError(err: unknown): {
  status: number;
  code: string;
  message: string;
  reason?: string;
} {
  const raw = err instanceof Error ? err.message : String(err);
  const reason = extractUpstreamReason(raw);
  console.error('[Gemini API Error]', raw.slice(0, 600));

  if (
    raw.includes('API_KEY_INVALID') ||
    raw.includes('API key not valid') ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('403')
  ) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      reason,
      message:
        'Gemini API 金鑰無效或權限不足，請在 AI Studio 的「Settings > Secrets」面板檢查或重新選擇 GEMINI_API_KEY。排盤與命主管理功能皆不受影響。',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      reason,
      message: '指定的 Gemini 模型暫時無法存取，請稍後再試或檢查 API 權限設定。',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      code: 'RATE_LIMIT',
      reason,
      message:
        '目前 AI 解盤請求已達免費配額或頻率上限（429）。請稍候片刻點擊「重新嘗試連線」，或於 AI Studio 的「Settings > Secrets」面板切換至已啟用計費的 API 金鑰以提升配額。',
    };
  }
  if (
    raw.includes('UNAVAILABLE') ||
    raw.includes('503') ||
    raw.includes('DEADLINE_EXCEEDED') ||
    raw.includes('overloaded')
  ) {
    return {
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      reason,
      message:
        'Gemini 上游服務暫時負載過高（503），請稍候 10 秒後點擊「重新嘗試連線」。您的排盤數據與命主資料庫皆正常運作。',
    };
  }
  return {
    status: 502,
    code: 'UPSTREAM_ERROR',
    reason,
    message:
      'AI 解盤引擎暫時無法連線，請點擊重試。您的排盤數據與命主資料庫皆正常運作。',
  };
}

function parseModelJson(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

const SUMMARY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    lifeMapOverview: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '一句精煉有深度的標題（12~20字），凝練此命主的東西方全息核心特質。',
        },
        summary: {
          type: Type.STRING,
          description:
            '結合紫微命宮三方四正、八字日主五行配置、與塔羅家族及人格/靈魂牌，以專業溫潤的繁體中文撰寫 130~190 字的立體總評。',
        },
        coreThemes: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '3個精準核心天賦關鍵詞（每個 4~8 字）。',
        },
      },
      required: ['headline', 'summary', 'coreThemes'],
    },
    currentFortuneAndPsyche: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '當前運限與塔羅流年牌交會的一句總結標題（12~20字）。',
        },
        summary: {
          type: Type.STRING,
          description:
            '對照目標日期的紫微大限/流年四化、八字大運/流年十神、與 Mary K. Greer 個人流年牌，精準說明當下內外課題（110~160字）。',
        },
        indicators: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              domain: {
                type: Type.STRING,
                description: '固定為 事業、財運、感情、健康 四項之一。',
              },
              light: {
                type: Type.STRING,
                description: '紅綠黃燈號，固定為 green、yellow 或 red。',
              },
              statusLabel: {
                type: Type.STRING,
                description: '簡短狀態詞（3~5字，例如：順勢推進、穩中求進、審慎避險）。',
              },
              summary: {
                type: Type.STRING,
                description: '該領域 25~45 字精準建議，須點出對應星曜、十神或塔羅流年依據。',
              },
            },
            required: ['domain', 'light', 'statusLabel', 'summary'],
          },
          description: '依序固定包含 事業、財運、感情、健康 四筆指標。',
        },
      },
      required: ['headline', 'summary', 'indicators'],
    },
    blindSpotsAndHiddenResources: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '點出深層盲區與潛能的一句標題（12~20字）。',
        },
        blindSpots: {
          type: Type.STRING,
          description:
            '結合紫微化忌/弱宮、八字五行偏頗或空亡、與塔羅陰影/導師牌，精準指出命主容易重複卡關的心理與行為盲點（90~140字）。',
        },
        hiddenResources: {
          type: Type.STRING,
          description:
            '說明陰影牌作為導師與星曜轉化後所能釋放的隱藏優勢與資源（80~120字）。',
        },
      },
      required: ['headline', 'blindSpots', 'hiddenResources'],
    },
    actionAndAwareness: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '造命與覺察的核心行動標題（12~20字）。',
        },
        externalAction: {
          type: Type.STRING,
          description:
            '【外部趨吉避凶行動（造命）】具體可落地的現實策略、時間節奏與人際/決策建議（90~130字）。',
        },
        internalAwareness: {
          type: Type.STRING,
          description:
            '【內在心理轉念（覺察）】對應塔羅原型與星性特質的自我對話、心智轉念練習（90~130字）。',
        },
      },
      required: ['headline', 'externalAction', 'internalAwareness'],
    },
  },
  required: [
    'lifeMapOverview',
    'currentFortuneAndPsyche',
    'blindSpotsAndHiddenResources',
    'actionAndAwareness',
  ],
};

const CROSS_SYSTEM_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    overallVerdict: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '精煉一句總標題（12~22字），概括紫微主星格局與八字五行強弱的整體合參關係。',
        },
        harmonyLevel: {
          type: Type.STRING,
          description:
            '固定三選一：high_synergy（高度互補協同）、dynamic_balance（剛柔動態平衡）、creative_tension（張力衝突待轉化）。',
        },
        harmonyLabel: {
          type: Type.STRING,
          description: '對應之繁體中文狀態詞（4~8字），例如：高度互補協同、剛柔動態平衡、張力衝突待轉化。',
        },
        summary: {
          type: Type.STRING,
          description:
            '110~170 字總評，從雙體系結構出發說明紫微主星氣質與八字五行強弱（身強/身弱/喜忌偏頗）如何交互影響命主一生格局。',
        },
      },
      required: ['headline', 'harmonyLevel', 'harmonyLabel', 'summary'],
    },
    ziweiPatternAnchor: {
      type: Type.OBJECT,
      properties: {
        patternTitle: {
          type: Type.STRING,
          description: '紫微主星格局名稱（例如：紫府相朝、殺破狼開創格、機月同梁穩健格、命無正曜借星格等，8~16字）。',
        },
        coreTraits: {
          type: Type.STRING,
          description: '依據命宮、身宮、三方四正與本命/流年四化，概述紫微格局的核心星性與動能（55~90字）。',
        },
      },
      required: ['patternTitle', 'coreTraits'],
    },
    baziBalanceAnchor: {
      type: Type.OBJECT,
      properties: {
        balanceTitle: {
          type: Type.STRING,
          description: '八字日主與五行強弱定性（例如：庚金身旺火煉成器、丙火偏弱喜木火生扶等，8~16字）。',
        },
        elementProfile: {
          type: Type.STRING,
          description: '依據日主、四柱五行計數、十神配置與藏干長生，說明五行偏旺/偏弱與調候喜用方向（55~90字）。',
        },
      },
      required: ['balanceTitle', 'elementProfile'],
    },
    findings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          type: {
            type: Type.STRING,
            description: '固定為 conflict（衝突張力點）或 complement（互補增益點）。',
          },
          domain: {
            type: Type.STRING,
            description: '對應領域（2~4字，例如：決策風格、事業動能、財富守成、人際互動、身心節律）。',
          },
          title: {
            type: Type.STRING,
            description: '該衝突或互補點的鮮明標題（10~18字）。',
          },
          ziweiEvidence: {
            type: Type.STRING,
            description: '引用 JSON 中真實的紫微宮位、主星亮度或四化作為依據（18~42字）。',
          },
          baziEvidence: {
            type: Type.STRING,
            description: '引用 JSON 中真實的八字日主、五行強弱、十神、星運或神煞作為依據（18~42字）。',
          },
          synthesis: {
            type: Type.STRING,
            description: '深度解釋兩套系統為何在此處產生拉扯衝突或加乘互補，以及外顯的真實行為表現（65~115字）。',
          },
          advice: {
            type: Type.STRING,
            description: '針對此點給出具體可落地的命理建議與心態/策略調校方法（55~95字）。',
          },
        },
        required: [
          'type',
          'domain',
          'title',
          'ziweiEvidence',
          'baziEvidence',
          'synthesis',
          'advice',
        ],
      },
      description: '共產出 4 筆高含金量合參項目，需同時包含至少 1 筆 conflict（衝突點）與至少 1 筆 complement（互補點）。',
    },
    integratedRecommendations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          focus: {
            type: Type.STRING,
            description: '建議核心面向（6~12字，例如：五行補缺與環境調候、星性收斂與授權節奏）。',
          },
          action: {
            type: Type.STRING,
            description: '具體可執行的命理調運與行為策略（55~90字）。',
          },
          timingNote: {
            type: Type.STRING,
            description: '結合當前大限/大運與流年之時機提醒（20~40字）。',
          },
        },
        required: ['focus', 'action', 'timingNote'],
      },
      description: '固定產出 3 項跨體系整合命理建議。',
    },
  },
  required: [
    'overallVerdict',
    'ziweiPatternAnchor',
    'baziBalanceAnchor',
    'findings',
    'integratedRecommendations',
  ],
};

const SYNASTRY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    relationshipPortrait: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '一句精煉且具洞見的合盤總標題（12~22字），概括兩人在所選關係情境中的核心化學反應。',
        },
        keywords: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '3個精準關係核心關鍵詞（每個 4~8 字）。',
        },
        summary: {
          type: Type.STRING,
          description:
            '結合紫微命宮落位與飛星四化、八字日主日支與五行互補、以及塔羅合盤關係原型牌，撰寫 140~210 字的立體三系統合盤總評。',
        },
      },
      required: ['headline', 'keywords', 'summary'],
    },
    synergyHighlights: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: '默契或互補亮點標題（8~16字）。',
          },
          evidence: {
            type: Type.STRING,
            description: '引用輸入 JSON 中真實的八字合會/五行互補/貴人、紫微落宮/飛星祿科、或塔羅合盤原型作為依據（18~45字）。',
          },
          insight: {
            type: Type.STRING,
            description: '說明此特質在真實相處或合作中的具體展現與價值（55~95字）。',
          },
        },
        required: ['title', 'evidence', 'insight'],
      },
      description: '固定產出 3 筆核心默契與互補優勢。',
    },
    frictionPoints: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: '磨合或張力盲點標題（8~16字）。',
          },
          evidence: {
            type: Type.STRING,
            description: '引用輸入 JSON 中真實的八字刑沖害剋/共同缺行、紫微飛星化權化忌落宮、或塔羅陰影課題作為依據（18~45字）。',
          },
          resolution: {
            type: Type.STRING,
            description: '客觀剖析摩擦成因，並給出可落地的溝通轉念或分工解法（60~100字）。',
          },
        },
        required: ['title', 'evidence', 'resolution'],
      },
      description: '固定產出 3 筆潛在磨合與溝通盲點。',
    },
    roleAndDynamics: {
      type: Type.OBJECT,
      properties: {
        aImpactOnB: {
          type: Type.STRING,
          description: '依據 A 落入 B 之宮位、A 飛化入 B 盤與五行生剋，說明 A 對 B 的實質影響與扮演角色（55~95字）。',
        },
        bImpactOnA: {
          type: Type.STRING,
          description: '依據 B 落入 A 之宮位、B 飛化入 A 盤與五行生剋，說明 B 對 A 的實質影響與扮演角色（55~95字）。',
        },
        currentYearRhythm: {
          type: Type.STRING,
          description: '對照目標年份兩人的紫微流年與塔羅流年牌，說明今年雙方互動的攻守節奏與注意事項（65~110字）。',
        },
      },
      required: ['aImpactOnB', 'bImpactOnA', 'currentYearRhythm'],
    },
    practicalAdvice: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          focus: {
            type: Type.STRING,
            description: '建議主題（6~12字，須緊扣所選關係情境）。',
          },
          action: {
            type: Type.STRING,
            description: '具體可執行的相處守則、分工方式或界線約定（55~90字）。',
          },
        },
        required: ['focus', 'action'],
      },
      description: '固定產出 3 條針對所選關係情境的實務相處守則。',
    },
  },
  required: [
    'relationshipPortrait',
    'synergyHighlights',
    'frictionPoints',
    'roleAndDynamics',
    'practicalAdvice',
  ],
};

const CLIENT_SYSTEM_DECODE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    keyAnchor: {
      type: Type.STRING,
      description: '該系統最具代表性的 1~2 個真實命盤錨點（例如：「命宮主星天機・身宮遷移」或「日主丙火・木火相生」或「人格牌魔術師・靈魂牌隱士」），簡潔明瞭。',
    },
    plainTitle: {
      type: Type.STRING,
      description: '用 10~18 字的白話短句，總結這個系統想傳達給命主的核心定位。',
    },
    plainMessage: {
      type: Type.STRING,
      description: '用白話把該系統的關鍵符號翻譯給客戶聽，說明「這在你的真實人生裡代表什麼」（110~160字）。',
    },
    strengthsAndStage: {
      type: Type.STRING,
      description: '點出這個系統顯示的具體天賦優勢，以及最適合發揮的舞台或工作/關係方式（70~110字）。',
    },
    watchOut: {
      type: Type.STRING,
      description: '點出這個系統提醒的慣性盲點、能量消耗點或需要設界線的地方（60~95字）。',
    },
  },
  required: ['keyAnchor', 'plainTitle', 'plainMessage', 'strengthsAndStage', 'watchOut'],
};

const CLIENT_REPORT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    executiveIntro: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '14~24字專屬總標題，讓客戶一眼看懂自己的核心特質與當下人生階段。',
        },
        summary: {
          type: Type.STRING,
          description: '150~220字白話總評，直接對客戶本人說（「你」），整合紫微、八字、塔羅三大系統，說明你是什麼樣的人、目前正站在哪個關鍵路口，以及這份報告能幫你做什麼決定。',
        },
        coreKeywords: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '3~4 個好記且精準的個人特質標籤（每個 4~8 字）。',
        },
      },
      required: ['headline', 'summary', 'coreKeywords'],
    },
    threeSystems: {
      type: Type.OBJECT,
      properties: {
        ziwei: {
          ...CLIENT_SYSTEM_DECODE_SCHEMA,
          description: '紫微斗數解碼：聚焦人生舞台、決策風格、命宮/身宮與三方四正帶來的訊息。',
        },
        bazi: {
          ...CLIENT_SYSTEM_DECODE_SCHEMA,
          description: '子平八字解碼：聚焦先天能量底盤、五行強弱平衡、工作節奏與環境適配。',
        },
        tarot: {
          ...CLIENT_SYSTEM_DECODE_SCHEMA,
          description: '生日塔羅密碼解碼：聚焦人格牌（外在展現）、靈魂牌（深層渴望）、陰影/導師牌（反覆課題）與今年個人流年牌。',
        },
        crossSystemResonance: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description: '三系統共同指向的核心結論標題（10~18字）。',
              },
              sharedProof: {
                type: Type.STRING,
                description: '用白話說明紫微、八字、塔羅各自如何呼應這個結論（60~95字，可自然提及關鍵星曜/五行/牌名並立刻白話翻譯）。',
              },
              meaningForYou: {
                type: Type.STRING,
                description: '這個共鳴對客戶現實生活的意義與具體方向（60~95字）。',
              },
            },
            required: ['title', 'sharedProof', 'meaningForYou'],
          },
          description: '固定產出 3 則三系統交叉印證的深度發現。',
        },
      },
      required: ['ziwei', 'bazi', 'tarot', 'crossSystemResonance'],
    },
    selfManual: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '個人使用說明書的總標題（12~20字）。',
        },
        coreTalents: {
          type: Type.STRING,
          description: '具體說明你最值錢的天賦是什麼、怎麼用才能放大價值（90~130字）。',
        },
        bestEnvironment: {
          type: Type.STRING,
          description: '說明最適合你的工作型態、團隊角色、合作對象與生活節奏（90~130字）。',
        },
        blindSpotPattern: {
          type: Type.STRING,
          description: '誠實且具建設性地指出你在壓力下或關鍵選擇時，最常掉進去的思考/行為循環（90~130字）。',
        },
        growthKey: {
          type: Type.STRING,
          description: '突破慣性盲點、把潛能真正轉化成成果的關鍵心法（80~120字）。',
        },
      },
      required: ['headline', 'coreTalents', 'bestEnvironment', 'blindSpotPattern', 'growthKey'],
    },
    decadalStrategy: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '當前十年大限戰略定位標題（12~22字）。',
        },
        currentDecadeMission: {
          type: Type.STRING,
          description: '結合紫微大限與八字大運，白話說明這 10 年你真正該完成的主線任務與重心（100~150字）。',
        },
        stageStatusAdvice: {
          type: Type.STRING,
          description: '針對目前走到這段十年的第幾年（開局／深耕／收尾換軌），說明現在該加速、穩固還是調整節奏（90~140字）。',
        },
        nextDecadePrep: {
          type: Type.STRING,
          description: '明確指出下一個大限的換軌時間與主題轉換方向，並告訴客戶現在就該提前累積哪些能力、人脈或資源（100~150字）。',
        },
      },
      required: ['headline', 'currentDecadeMission', 'stageStatusAdvice', 'nextDecadePrep'],
    },
    yearlyActionPlan: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '今年流年整體攻守標題（12~22字）。',
        },
        overallStrategy: {
          type: Type.STRING,
          description: '綜合今年紫微流年四化、八字流年與塔羅流年牌，講清楚今年整體該「攻什麼、守什麼、捨什麼」（110~160字）。',
        },
        domains: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              domain: {
                type: Type.STRING,
                description: '固定依序為：事業、財運、感情、健康。',
              },
              light: {
                type: Type.STRING,
                description: '固定為 green、yellow 或 red。',
              },
              statusLabel: {
                type: Type.STRING,
                description: '3~6字狀態標籤（例如：順勢擴張、穩健佈局、先守後攻、設線止損）。',
              },
              situation: {
                type: Type.STRING,
                description: '今年該領域的實際局勢與白話解讀（45~75字）。',
              },
              opportunity: {
                type: Type.STRING,
                description: '最值得把握的切入點或順風機會（35~60字）。',
              },
              riskWarning: {
                type: Type.STRING,
                description: '最容易踩雷或白耗精力的風險提醒（35~60字）。',
              },
              concreteAction: {
                type: Type.STRING,
                description: '1~2 個具體可立刻執行的現實做法（45~75字）。',
              },
            },
            required: ['domain', 'light', 'statusLabel', 'situation', 'opportunity', 'riskWarning', 'concreteAction'],
          },
          description: '固定依序包含 事業、財運、感情、健康 四項。',
        },
      },
      required: ['headline', 'overallStrategy', 'domains'],
    },
    multiYearRoadmap: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '未來 3~5 年路線圖標題（12~22字）。',
        },
        summary: {
          type: Type.STRING,
          description: '綜覽未來數年的高低起伏、高峰年與築底/轉折年，讓客戶有中長期心理準備與節奏感（90~140字）。',
        },
        milestones: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              year: {
                type: Type.INTEGER,
                description: '西元年份（必須嚴格取自輸入 JSON 的 futureContext.upcomingYears）。',
              },
              phaseTag: {
                type: Type.STRING,
                description: '4~6字年度節奏標籤（例如：蓄能打底、順勢突破、關鍵轉折、收成檢視、換軌前哨）。',
              },
              focusTheme: {
                type: Type.STRING,
                description: '該年度的核心主題（8~18字）。',
              },
              strategy: {
                type: Type.STRING,
                description: '結合該年紫微流年、八字十神與塔羅流年牌，給出具體可執行的年度策略（65~105字）。',
              },
            },
            required: ['year', 'phaseTag', 'focusTheme', 'strategy'],
          },
          description: '依時間順序列出 4~5 個年度策略（從今年開始往後推 4~5 年）。',
        },
      },
      required: ['headline', 'summary', 'milestones'],
    },
    closingChecklist: {
      type: Type.OBJECT,
      properties: {
        headline: {
          type: Type.STRING,
          description: '行動清單總標題（12~20字）。',
        },
        externalActions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '固定 3 條「現在就能開始做」的具體現實造命行動（每條 35~65 字，有動詞、有情境、可驗證）。',
        },
        internalMindset: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '固定 3 條「遇到卡關時提醒自己」的內在覺察與心智轉念句（每條 35~65 字）。',
        },
      },
      required: ['headline', 'externalActions', 'internalMindset'],
    },
  },
  required: [
    'executiveIntro',
    'threeSystems',
    'selfManual',
    'decadalStrategy',
    'yearlyActionPlan',
    'multiYearRoadmap',
    'closingChecklist',
  ],
};

const CLIENT_REPORT_SYSTEM_INSTRUCTION = `你是一位資深且極具洞察力的人生策略與全息命理顧問，正在為客戶撰寫一份「正式交付、可反覆翻閱」的個人專屬人生指南 PDF 報告。
請嚴格遵守以下核心原則：
1. 【真實有據，絕不憑空捏造】：100% 依據輸入 JSON 中已算好的紫微斗數、子平八字、生日塔羅密碼與 futureContext（大限進度、未來十年趨勢、塔羅流年軌跡、近 90 天節氣提醒）撰寫，嚴禁自行重算干支、星曜或年份。
2. 【保留關鍵錨點 ＋ 立刻白話翻譯】：不要完全藏起命盤符號（否則客戶會覺得太空泛像通用運勢），也不要堆砌沒翻譯的術語！正確寫法是「點出關鍵命盤名稱（例如：紫微命宮天機星、八字丙火日主、塔羅人格牌魔術師），並立刻用日常白話翻譯成客戶能直接對號入座的行為與人生情境」。
3. 【拒絕空泛雞湯，給出具體方向與取捨】：不要寫「保持正向、順其自然、多注意溝通」這類套話；請直接講明「適合做什麼選擇、不適合碰什麼局、在什麼時間點該進攻或收斂、如何把盲點轉化為優勢」。
4. 【第二人稱親切專業】：全程以繁體中文（台灣慣用語彙 zh-TW）直接用「你」稱呼客戶，語氣溫潤、清明、有力量，讓客戶讀完後真正更了解自己，也對未來的大限與流年方向心裡有底。`;

const SYSTEM_INSTRUCTION = `你是一位精通東方傳統命理（勸學齋紫微斗數規則、主流子平八字）與西方原型心理學（Mary K. Greer 生日塔羅密碼）的資深商用命理顧問。
請嚴格遵守以下準則：
1. 絕對以輸入 JSON 中已算好的「紫微斗數、子平八字、生日塔羅密碼」數據為唯一依據，嚴禁自行重新推算農曆、干支、四化或塔羅數字。
2. 全程使用優雅、精準、具備高階商業與心理諮詢質感的繁體中文（台灣慣用語彙 zh-TW），不宿命恐嚇、不空泛敷衍，每一項論斷都自然引用命盤中真實存在的星曜、四化、十神、五行或塔羅牌名。
3. 兼顧「東方命理的時空節奏（造命）」與「西方塔羅的原型覺察（修心）」，讓命主既看見現實佈局策略，也能照見內在心理模式。`;

const CLIENT_SYSTEM_INSTRUCTION = `你是一位清晰、客觀、一針見血且具建設性的人生策略與運勢顧問，負責將底層東方命理與西方塔羅運算結果，轉譯成一般人也能立刻看懂並執行的重點分析與行動指引。
請嚴格遵守以下準則：
1. 嚴格以輸入 JSON 中的數據作為推論基礎，確保判斷真實有據，絕不憑空捏造或重算排盤。
2. 全程使用俐落、直白、務實的繁體中文（台灣慣用語彙 zh-TW），直接以第二人稱「你」稱呼使用者。
3. 【去術語、不說教、不煽情】：避免堆砌艱澀命理專有名詞（如三方四正、四化飛星、化忌、天干地支代碼、十二長生、劫煞空亡、十神等），也避免過度柔軟安撫或空泛心靈雞湯；請直接說清優勢、現實風險、盲點與「該攻還是該守」的具體取捨建議。
4. 聚焦在「現階段核心局勢、關鍵盲點與風險提醒、以及可立刻落地的行動步驟」，讓閱讀體驗明快、有料、具說服力。`;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));

// Sliding-window in-memory rate limiter for AI endpoints to prevent accidental/abusive quota drain
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_LIMIT_MAX_REQUESTS = 30;
const aiRateLimitStore = new Map<string, number[]>();

function aiRateLimitMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const clientIp =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
      : '') ||
    req.ip ||
    'unknown';
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;

  // Periodic lightweight cleanup to bound memory usage
  if (aiRateLimitStore.size > 500) {
    for (const [key, stamps] of aiRateLimitStore.entries()) {
      const recent = stamps.filter((t) => t > windowStart);
      if (recent.length === 0) aiRateLimitStore.delete(key);
      else aiRateLimitStore.set(key, recent);
    }
  }

  const timestamps = (aiRateLimitStore.get(clientIp) ?? []).filter(
    (t) => t > windowStart
  );
  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    res.status(429).json({
      code: 'LOCAL_RATE_LIMIT',
      error: 'AI 解盤請求過於頻繁，請稍候幾分鐘再試。您的排盤與命主管理功能皆不受影響。',
    });
    return;
  }
  timestamps.push(now);
  aiRateLimitStore.set(clientIp, timestamps);
  next();
}

app.use('/api/reading', aiRateLimitMiddleware);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, aiConfigured: Boolean(getGeminiClient()) });
});

const FALLBACK_MODEL_NAME = 'gemini-3.1-flash-lite';

async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction: string;
    responseMimeType?: string;
    responseSchema?: Record<string, unknown>;
  }
) {
  try {
    return await withBackoff(
      () =>
        ai.models.generateContent({
          model: MODEL_NAME,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            ...(params.responseMimeType
              ? { responseMimeType: params.responseMimeType }
              : {}),
            ...(params.responseSchema
              ? { responseSchema: params.responseSchema }
              : {}),
          },
        }),
      1
    );
  } catch (primaryErr) {
    const raw =
      primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const isAuthFailure =
      raw.includes('API_KEY_INVALID') ||
      raw.includes('API key not valid') ||
      raw.includes('PERMISSION_DENIED') ||
      raw.includes('403');
    if (!isAuthFailure) {
      console.warn(
        `[Gemini Fallback] Primary model ${MODEL_NAME} failed (${raw.slice(0, 200)}), falling back to ${FALLBACK_MODEL_NAME}`
      );
      return await withBackoff(
        () =>
          ai.models.generateContent({
            model: FALLBACK_MODEL_NAME,
            contents: params.contents,
            config: {
              systemInstruction: params.systemInstruction,
              ...(params.responseMimeType
                ? { responseMimeType: params.responseMimeType }
                : {}),
              ...(params.responseSchema
                ? { responseSchema: params.responseSchema }
                : {}),
            },
          }),
        1
      );
    }
    throw primaryErr;
  }
}

function buildScopeDirective(chartSummary: Record<string, unknown>): string {
  const tc = (chartSummary?.targetContext ?? {}) as {
    activeScope?: string;
    activeScopeLabel?: string;
    targetDate?: string;
  };
  const scope = tc.activeScope ?? 'yearly';
  const targetDate = tc.targetDate ?? '';
  switch (scope) {
    case 'origin':
      return `【本次運限聚焦：本命原局（先天一生格局）】\n請將主要篇幅放在命主的先天體質、一輩子的天賦優勢、核心人格結構、長期事業財富與親密關係模式，不必過度著墨單一短期月份的微幅波動。`;
    case 'decadal':
      return `【本次運限聚焦：大限・大運（十年中期戰略，基準日 ${targetDate}）】\n請以紫微「大限命宮與大限四化」與八字「現行大運十神與喜忌」為最高優先依據，深度剖析這 10 年的主線賽道、目前處於開局／深耕／收尾的策略，以及銜接下一個大限前的關鍵佈局。`;
    case 'monthly':
      return `【本次運限聚焦：流月節律（${targetDate.slice(0, 7)} 當月 30 天攻守）】\n請特別鎖定「${targetDate.slice(0, 7)}」的紫微流月命宮與流月四化、八字流月干支十神（對照身強弱喜用神），以及塔羅個人流月牌（currentMonthCard），具體給出這個月最適合推進的事與最需要避開的雷區。`;
    case 'daily':
      return `【本次運限聚焦：流日氣場（${targetDate} 當日決策與互動）】\n請結合當日紫微流日命宮與四化、八字流日干支十神，以及所屬流月／流年背景，針對「這一天」的溝通、簽約、決策與情緒管理給出具體務實提醒。`;
    case 'yearly':
    default:
      return `【本次運限聚焦：流年運勢（${targetDate.slice(0, 4)} 年度攻守）】\n請以今年紫微流年命宮與流年四化、八字流年干支十神神煞（對照身強弱喜用神），以及個人流年塔羅牌為核心，展開今年事業、財運、感情、健康的具體攻守策略。`;
  }
}

function buildClientNotesDirective(
  chartSummary: Record<string, unknown>,
  forClientPdf = false
): string {
  const clientObj = (chartSummary?.client ?? {}) as { realWorldNotes?: string };
  const notes =
    typeof clientObj.realWorldNotes === 'string'
      ? clientObj.realWorldNotes.trim()
      : '';
  if (!notes) return '';
  if (forClientPdf) {
    return `\n【命主真實人生現況、本人回饋與觀察紀錄（請自然融入分析與策略，不要生硬照抄內部標籤格式）】\n${notes}\n請務必將上述真實背景與命盤訊號交叉對照，讓建議切中對方此刻真正關心的處境。\n`;
  }
  return `\n【諮詢師紀錄的命主現實處境、本人回饋與驗證觀察】\n${notes}\n請務必結合上述真實回饋與命盤數據交叉印證（例如：解釋為什麼命盤會對應到對方的實際感受或事件），讓解讀更貼近這個真實的人。\n`;
}

app.post('/api/reading/summary', async (req, res) => {
  const chartSummary = req.body?.chartSummary;
  if (!chartSummary || typeof chartSummary !== 'object' || !chartSummary.ziwei || !chartSummary.bazi || !chartSummary.tarot) {
    res.status(400).json({
      code: 'INVALID_INPUT',
      error: '缺少完整的結構化命盤摘要資料。',
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      code: 'MISSING_API_KEY',
      error: '尚未偵測到有效的 GEMINI_API_KEY，因此無法啟動 AI 雙段解盤。請於執行環境的 Secrets 設定金鑰；紫微、八字、塔羅排盤與命主資料庫皆可正常使用。',
    });
    return;
  }

  const operationMode =
    req.body?.operationMode === 'client' ? 'client' : 'consultant';

  try {
    const scopeDirective = buildScopeDirective(chartSummary);
    const notesDirective = buildClientNotesDirective(
      chartSummary,
      operationMode === 'client'
    );
    const prompt =
      operationMode === 'client'
        ? `請依據以下已運算完成的個人全息命盤 JSON 數據，產出 4 張【清晰直白、客觀務實】的個人運勢與策略重點卡片（對象為命主本人，請用「你」稱呼，不堆砌生硬命理術語，也不要寫空泛雞湯，直接講明核心特質、當前運限攻守重點、現實盲點與可執行行動）：
${scopeDirective}${notesDirective}
- 「當前流年運勢與心理課題」的 indicators 必須嚴格包含 事業、財運、感情、健康 四項，每項用俐落白話點出在所選運限下的局勢與具體策略。
- 語氣保持專業顧問的客觀與直接，有重點、有取捨、好執行。

底層運算參考 JSON（請轉譯為直白策略分析，不要照抄術語）：
${JSON.stringify(chartSummary, null, 2)}`
        : `請依據以下前端精密排盤系統已計算完成的「全息人生地圖 JSON 數據」，產出 Stage 1 四張精要解盤卡片。
${scopeDirective}${notesDirective}
請特別注意：
- 「紫微」部分已套用勸學齋庚干四化（太陽祿、武曲權、太陰科、天同忌），空宮已自動借對宮主星，請直接使用 JSON 中的星曜與四化表。
- 「八字」部分已包含身強弱、喜用神／忌神、原局刑沖合害、十神、藏干、星運長生與古典神煞，請優先結合喜用神與重點神煞論斷。
- 「塔羅」部分請精準引用所屬家族、人格牌、靈魂牌、陰影/導師牌（若為 19-10-1 特例或無陰影牌請明確依 JSON 說明）以及個人流年／流月牌。
- 「當前流年運勢與心理課題」的 indicators 必須嚴格包含 事業、財運、感情、健康 四項，並緊扣上述所選運限視角。

命盤結構化 JSON：
${JSON.stringify(chartSummary, null, 2)}`;

    const response = await generateWithFallback(ai, {
      contents: prompt,
      systemInstruction:
        operationMode === 'client'
          ? CLIENT_SYSTEM_INSTRUCTION
          : SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseSchema: SUMMARY_RESPONSE_SCHEMA,
    });

    const text = (response.text ?? '').trim();
    if (!text) {
      res.status(502).json({
        code: 'EMPTY_RESPONSE',
        error: 'AI 解盤回應為空，請重新嘗試。',
      });
      return;
    }

    const parsed = parseModelJson(text);
    res.json({ summary: parsed });
  } catch (err) {
    const info = classifyGeminiError(err);
    res
      .status(info.status)
      .json({ code: info.code, error: info.message, reason: info.reason });
  }
});

interface ChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

app.post('/api/reading/chat', async (req, res) => {
  const chartSummary = req.body?.chartSummary;
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];

  if (!chartSummary || typeof chartSummary !== 'object' || !chartSummary.ziwei || !chartSummary.bazi || !chartSummary.tarot) {
    res.status(400).json({
      code: 'INVALID_INPUT',
      error: '缺少命盤結構化摘要資料。',
    });
    return;
  }

  if (!question || question.length > 2000) {
    res.status(400).json({
      code: 'INVALID_QUESTION',
      error: '請輸入有效問題（1 至 2000 字以內）。',
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      code: 'MISSING_API_KEY',
      error: '尚未設定 GEMINI_API_KEY，目前無法進行 AI 深入對話。排盤與命主資料庫功能不受影響。',
    });
    return;
  }

  // Keep only the last 10 valid turns to keep context clean and bounded
  const sanitizedHistory: ChatTurnInput[] = rawHistory
    .filter(
      (item: unknown): item is ChatTurnInput =>
        Boolean(item) &&
        typeof item === 'object' &&
        ((item as ChatTurnInput).role === 'user' || (item as ChatTurnInput).role === 'assistant') &&
        typeof (item as ChatTurnInput).content === 'string'
    )
    .slice(-10)
    .map((item: ChatTurnInput) => ({
      role: item.role,
      content: item.content.slice(0, 3000),
    }));

  const operationMode =
    req.body?.operationMode === 'client' ? 'client' : 'consultant';
  const focusSystem =
    req.body?.focusSystem === 'ziwei' ||
    req.body?.focusSystem === 'bazi' ||
    req.body?.focusSystem === 'tarot'
      ? (req.body.focusSystem as 'ziwei' | 'bazi' | 'tarot')
      : null;
  const learningStyle =
    req.body?.learningStyle === 'client_script' ? 'client_script' : 'teach';
  const selectedElementContext =
    typeof req.body?.selectedElementContext === 'string'
      ? req.body.selectedElementContext.trim().slice(0, 600)
      : '';

  try {
    const scopeDirective = buildScopeDirective(chartSummary);
    const notesDirective = buildClientNotesDirective(
      chartSummary,
      operationMode === 'client'
    );
    const historyTranscript =
      sanitizedHistory.length > 0
        ? `\n\n【先前諮詢對話紀錄】\n${sanitizedHistory
            .map((t) => `${t.role === 'user' ? '提問' : '顧問回覆'}：${t.content}`)
            .join('\n\n')}`
        : '';

    let fullPrompt: string;
    let activeSystemInstruction =
      operationMode === 'client' ? CLIENT_SYSTEM_INSTRUCTION : SYSTEM_INSTRUCTION;

    if (focusSystem) {
      const systemMeta: Record<
        'ziwei' | 'bazi' | 'tarot',
        { name: string; focusData: unknown; methodHint: string }
      > = {
        ziwei: {
          name: '紫微斗數（勸學齋規則・庚干陽武陰同）',
          focusData: {
            client: chartSummary.client,
            targetContext: chartSummary.targetContext,
            ziwei: chartSummary.ziwei,
          },
          methodHint:
            '請專注於紫微斗數的宮位、主星、空宮借對宮主星、三方四正與五層四化飛星邏輯，不要把篇幅分散到八字或塔羅（除非提問主動問到對照）。',
        },
        bazi: {
          name: '子平八字（四柱十神・身強弱喜用神・原局合沖・古典神煞）',
          focusData: {
            client: chartSummary.client,
            targetContext: chartSummary.targetContext,
            bazi: chartSummary.bazi,
          },
          methodHint:
            '請專注於子平八字的日主五行、月令得令與身強弱、扶抑喜用神／忌神、原局刑沖合害、大運流年十神與神煞，不要把篇幅分散到紫微或塔羅。',
        },
        tarot: {
          name: 'Mary K. Greer 生日塔羅密碼（人格／靈魂／家族／陰影／流年／流月牌）',
          focusData: {
            client: chartSummary.client,
            targetContext: chartSummary.targetContext,
            tarot: chartSummary.tarot,
          },
          methodHint:
            '請專注於 Mary K. Greer 生日塔羅的人格牌、靈魂牌、星座家族、陰影／導師牌、19-10-1 特例、流年牌與流月牌的原型心理意涵，不要把篇幅分散到紫微或八字。',
        },
      };

      const meta = systemMeta[focusSystem];
      const styleInstruction =
        learningStyle === 'teach'
          ? `【回覆模式：老師教學模式】\n提問者正在邊看這張命盤邊學習「${meta.name}」。請像一位思路清晰、親切的資深命理老師：\n1. 先講「看盤步驟／判斷口訣」（你第一步先看哪裡、第二步抓什麼重點）。\n2. 直接帶入這張盤上真實存在的數據一步步示範推論過程。\n3. 最後總結 1～2 個「下次遇到類似命盤可以直接套用的學習重點」。`
          : `【回覆模式：實戰諮詢話術模式】\n提問者想學習「怎麼把這個命盤訊號用溫潤、專業、不嚇人的白話講給客戶聽」。請：\n1. 先用 1～2 句簡短點出背後的命盤依據。\n2. 直接提供一段「可以直接對客戶說的示範諮詢話術」（用「你」稱呼客戶，溫暖、具體、有方向感）。\n3. 補充 1 個「諮詢時建議順勢追問客戶的提問句」。`;

      fullPrompt = `【單系統聚焦：${meta.name}】
${meta.methodHint}
${scopeDirective}${notesDirective}
${selectedElementContext ? `\n【使用者目前在畫面上點選檢視的焦點】\n${selectedElementContext}\n` : ''}
${styleInstruction}

【該系統結構化命盤數據（唯一事實來源，嚴禁重算）】
${JSON.stringify(meta.focusData, null, 2)}
${historyTranscript}

【使用者的提問】
${question}

請使用清晰的繁體中文（zh-TW）小標題與重點條列回覆，長度約 250~550 字，讓提問者真正學懂這個盤的判讀方法。`;
      activeSystemInstruction = SYSTEM_INSTRUCTION;
    } else {
      fullPrompt =
        operationMode === 'client'
          ? `【底層命盤參考數據（請完全據此推論，但以清晰白話轉譯，避免艱澀術語）】
${scopeDirective}${notesDirective}
${JSON.stringify(chartSummary, null, 2)}
${historyTranscript}

【使用者的提問】
${question}

請直接以第二人稱「你」清晰、客觀地回覆（可用小標題與重點條列，約 220~450 字）。不要堆砌難懂的命理術語，也不要過度安撫煽情，直接指出核心局勢、機會與風險盲點，最後給出 1~2 個務實可落地的行動建議。`
          : `【命主全息命盤結構化數據（唯一事實來源，請勿重算）】
${scopeDirective}${notesDirective}
${JSON.stringify(chartSummary, null, 2)}
${historyTranscript}

【本次深入解析／追問】
${question}

請以清晰的條理回覆（可使用小標題與條列重點，長度約 250~550 字），務必三系統交叉印證（紫微星曜四化 × 八字十神五行神煞 × 塔羅原型與流年／流月牌），最後給出 1~2 項具體可執行的「造命行動」與「心理覺察提問」。`;
    }

    const response = await generateWithFallback(ai, {
      contents: fullPrompt,
      systemInstruction: activeSystemInstruction,
    });

    const answer = (response.text ?? '').trim();
    if (!answer) {
      res.status(502).json({
        code: 'EMPTY_RESPONSE',
        error: 'AI 深入解析回應為空，請再試一次。',
      });
      return;
    }

    res.json({ reply: answer });
  } catch (err) {
    const info = classifyGeminiError(err);
    res
      .status(info.status)
      .json({ code: info.code, error: info.message, reason: info.reason });
  }
});

app.post('/api/reading/cross-system', async (req, res) => {
  const chartSummary = req.body?.chartSummary;
  if (
    !chartSummary ||
    typeof chartSummary !== 'object' ||
    !chartSummary.ziwei ||
    !chartSummary.bazi
  ) {
    res.status(400).json({
      code: 'INVALID_INPUT',
      error: '缺少完整的紫微斗數與子平八字結構化命盤資料。',
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      code: 'MISSING_API_KEY',
      error:
        '尚未偵測到有效的 GEMINI_API_KEY，因此無法啟動跨體系合參分析。請於執行環境的 Secrets 設定金鑰；排盤與資料庫功能不受影響。',
    });
    return;
  }

  try {
    const prompt = `請針對以下命主的「紫微斗數（勸學齋規則）」與「主流子平八字」結構化排盤數據，進行專業的【跨體系合參分析】：
核心分析任務：
1. 先分別提煉「紫微主星格局」（命宮、身宮、三方四正主星與四化結構）與「八字五行強弱」（日主強弱、五行計數偏頗、十神結構、星運長生與神煞）。
2. 自動偵測這兩套系統之間的【衝突張力點（conflict）】（例如：紫微殺破狼／化權外放敢衝，但八字日主偏弱、正印偏重或五行缺火木導致體力與底氣跟不上；或紫微天同太陰柔和，但八字七殺羊刃剛烈形成內外反差）與【互補增益點（complement）】（例如：紫微財官星曜得位，又得八字食傷生財或天乙貴人／祿神護持，相得益彰）。
3. 產出 4 筆高含金量合參項目（須同時包含 conflict 與 complement），每一筆都必須嚴格引用 JSON 中真實出現的紫微星曜/四化與八字干支/五行/十神/神煞，嚴禁編造未出現的星曜或干支。
4. 最後提出 3 項具體可落地的跨體系命理調運建議（包含實務策略與對應當前大運／流年的時機節奏）。

命盤結構化 JSON：
${JSON.stringify(chartSummary, null, 2)}`;

    const response = await generateWithFallback(ai, {
      contents: prompt,
      systemInstruction: SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseSchema: CROSS_SYSTEM_RESPONSE_SCHEMA,
    });

    const text = (response.text ?? '').trim();
    if (!text) {
      res.status(502).json({
        code: 'EMPTY_RESPONSE',
        error: '跨體系合參分析回應為空，請重新嘗試。',
      });
      return;
    }

    const parsed = parseModelJson(text);
    res.json({ analysis: parsed });
  } catch (err) {
    const info = classifyGeminiError(err);
    res
      .status(info.status)
      .json({ code: info.code, error: info.message, reason: info.reason });
  }
});

app.post('/api/reading/synastry', async (req, res) => {
  const synastryPayload = req.body?.synastryPayload;
  if (
    !synastryPayload ||
    typeof synastryPayload !== 'object' ||
    !synastryPayload.clientA ||
    !synastryPayload.clientB ||
    !synastryPayload.bazi ||
    !synastryPayload.ziwei ||
    !synastryPayload.tarot
  ) {
    res.status(400).json({
      code: 'INVALID_INPUT',
      error: '缺少完整的雙人合盤結構化運算資料。',
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      code: 'MISSING_API_KEY',
      error:
        '尚未偵測到有效的 GEMINI_API_KEY，因此無法啟動 AI 合盤深度解讀。前端三系統確定性合盤排盤結果皆可正常瀏覽。',
    });
    return;
  }

  const relationQuestion =
    typeof req.body?.relationQuestion === 'string'
      ? req.body.relationQuestion.trim().slice(0, 400)
      : '';

  try {
    const questionBlock = relationQuestion
      ? `\n【本次關係背景與特別想問的問題】\n${relationQuestion}\n請務必在「關係肖像」、「磨合盲點解法」與「實務相處守則」中直接回應這個問題。\n`
      : '';

    const prompt = `請依據以下已精密計算完成的「雙人三系統合盤結構化 JSON 數據」（包含勸學齋紫微斗數落宮與命干飛星四化、子平八字日主日支沖合與五行互補貴人、Mary K. Greer 生日塔羅合盤原型與陰影鏡像，以及針對所選關係情境建立的 contextLens 焦點分析），撰寫一份高水準、客觀且具實務指導價值的深度合盤分析報告。
${questionBlock}
核心要求：
1. 所有論斷必須 100% 引用 JSON 中真實出現的干支、五行計數、宮位、四化飛星與塔羅牌名，嚴禁憑空編造或重算排盤。
2. 嚴格緊扣 relationLabel 與 contextLens 所指明的關係情境（感情伴侶著重日支夫妻宮、夫妻／福德宮與親密依附；事業合夥著重月柱事業宮、喜用五行互補、官祿／財帛／僕役宮與權責分潤；親子家人著重年時柱長幼界線、父母／子女／田宅宮；摯友知己著重同頻共鳴與僕役／遷移／福德宮），不同關係類型的切角與建議必須有明顯區隔。
3. 兼顧「看見彼此的真實互補（默契亮點）」與「誠實點出結構性張力（磨合盲點與具體解法）」，語氣溫潤清明、不宿命論斷。

雙人合盤結構化 JSON：
${JSON.stringify(synastryPayload, null, 2)}`;

    const response = await generateWithFallback(ai, {
      contents: prompt,
      systemInstruction: SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseSchema: SYNASTRY_RESPONSE_SCHEMA,
    });

    const text = (response.text ?? '').trim();
    if (!text) {
      res.status(502).json({
        code: 'EMPTY_RESPONSE',
        error: 'AI 合盤深度解讀回應為空，請重新嘗試。',
      });
      return;
    }

    const parsed = parseModelJson(text);
    res.json({ analysis: parsed });
  } catch (err) {
    const info = classifyGeminiError(err);
    res
      .status(info.status)
      .json({ code: info.code, error: info.message, reason: info.reason });
  }
});

app.post('/api/reading/client-report', async (req, res) => {
  const chartSummary = req.body?.chartSummary;
  if (
    !chartSummary ||
    typeof chartSummary !== 'object' ||
    !chartSummary.ziwei ||
    !chartSummary.bazi ||
    !chartSummary.tarot
  ) {
    res.status(400).json({
      code: 'INVALID_INPUT',
      error: '缺少完整的結構化命盤摘要資料。',
    });
    return;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      code: 'MISSING_API_KEY',
      error:
        '尚未偵測到有效的 GEMINI_API_KEY，因此無法生成 AI 深度交付報告內容；系統將改以基礎排盤資料輸出 PDF。',
    });
    return;
  }

  const consultationFocus =
    typeof req.body?.consultationFocus === 'string'
      ? req.body.consultationFocus.trim().slice(0, 400)
      : '';

  try {
    const scopeDirective = buildScopeDirective(chartSummary);
    const notesDirective = buildClientNotesDirective(chartSummary, true);
    const focusBlock = consultationFocus
      ? `\n【本次諮詢背景與客戶特別關心的問題】\n${consultationFocus}\n請務必在「攻守藍圖」、「大限十年戰略」與「行動清單」中，直接結合命盤依據具體回應這個背景與提問，讓客戶感到高度量身訂製。\n`
      : '';

    const prompt = `請依據以下已精密計算完成的個人全息命盤與未來時間軸 JSON 數據，為這位客戶撰寫一份「內容扎實、白話易懂、有命盤依據、有未來策略」的正式交付閱讀版報告。
${scopeDirective}${notesDirective}
${focusBlock}
請特別注意：
1. 務必確實依上述【本次運限聚焦】調整各章節的比重與論斷焦點（例如選「本命」聚焦一生格局；選「大限」聚焦這十年賽道與大運；選「流年」聚焦今年攻守；選「流月」聚焦當月 30 天與流月牌；選「流日」聚焦當日氣場與行動）。
2. 三系統解碼（threeSystems）：讓客戶清楚知道「紫微斗數（含空宮借星）」、「子平八字（含身強弱、喜用神／忌神與原局合沖）」、「生日塔羅密碼（含人格、靈魂、陰影、流年與流月牌）」各自帶來的具體訊息，並用 3 則 crossSystemResonance 說明三個系統共同印證的核心結論。
3. 認識自己（selfManual）：寫成一份真正能派上用場的「個人使用說明書」（天賦、最佳環境、壓力盲點、成長心法）。
4. 大限十年戰略（decadalStrategy）：務必結合 futureContext.decadeProgress、currentDecadeTheme、nextDecadeShift 與 nextDecadeTheme，講清楚這十年主線任務、現在走到哪裡、以及換大限前該提前準備什麼。
5. 當前運限攻守藍圖（yearlyActionPlan）：請依所選運限視角撰寫事業、財運、感情、健康四項的現象、機會、雷區與可立刻執行的具體做法。
6. 未來 3~5 年路線圖（multiYearRoadmap）：務必嚴格對應 futureContext.upcomingYears 的真實西元年份與事件，給出分年度的具體策略。

全息命盤與未來時間軸 JSON：
${JSON.stringify(chartSummary, null, 2)}`;

    const response = await generateWithFallback(ai, {
      contents: prompt,
      systemInstruction: CLIENT_REPORT_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
      responseSchema: CLIENT_REPORT_RESPONSE_SCHEMA,
    });

    const text = (response.text ?? '').trim();
    if (!text) {
      res.status(502).json({
        code: 'EMPTY_RESPONSE',
        error: 'AI 交付報告回應為空，請重新嘗試。',
      });
      return;
    }

    const parsed = parseModelJson(text);
    res.json({ report: parsed });
  } catch (err) {
    const info = classifyGeminiError(err);
    res
      .status(info.status)
      .json({ code: info.code, error: info.message, reason: info.reason });
  }
});

async function startServer() {
  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader(
              'Cache-Control',
              'no-cache, no-store, must-revalidate'
            );
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader(
              'Cache-Control',
              'public, max-age=31536000, immutable'
            );
          }
        },
      })
    );
    app.use((req, res, next) => {
      if (
        (req.method === 'GET' || req.method === 'HEAD') &&
        !req.path.startsWith('/api/') &&
        !req.path.startsWith('/assets/') &&
        !path.extname(req.path)
      ) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(path.join(distPath, 'index.html'));
        return;
      }
      next();
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Holistic Life Map Workbench server running (${isDev ? 'dev' : 'prod'}) on http://0.0.0.0:${PORT}`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
