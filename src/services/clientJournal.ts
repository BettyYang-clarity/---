export type JournalCommentKind = 'context' | 'feedback' | 'observation' | 'verification';

export interface JournalCommentEntry {
  id: string;
  timestamp: string; // YYYY-MM-DD HH:mm
  kind: JournalCommentKind;
  kindLabel: string;
  content: string;
}

export const JOURNAL_KIND_META: Record<
  JournalCommentKind,
  { label: string; placeholder: string; badgeClass: string }
> = {
  context: {
    label: '現實處境',
    placeholder: '例：目前在科技業當 PM，正在考慮年底轉職或外派…',
    badgeClass: 'bg-[#F3F7FA] text-[#244E70] border-[#244E70]/25',
  },
  feedback: {
    label: '本人回饋',
    placeholder: '例：對方回饋說自己確實很怕衝突，壓力大時會想躲起來…',
    badgeClass: 'bg-[#F4FAF7] text-[#1E6B4B] border-[#1E6B4B]/25',
  },
  observation: {
    label: '我的觀察',
    placeholder: '例：說話節奏明快但對親密關係很有防備，呼應夫妻宮化忌…',
    badgeClass: 'bg-[#FCF9F0] text-[#8C6830] border-[#8C6830]/30',
  },
  verification: {
    label: '驗證紀錄',
    placeholder: '例：6月流月確實收到新案子邀約，跟當初推演的順風期吻合…',
    badgeClass: 'bg-[#FDF6F5] text-[#A63A2B] border-[#A63A2B]/25',
  },
};

const LABEL_TO_KIND: Record<string, JournalCommentKind> = {
  現實處境: 'context',
  本人回饋: 'feedback',
  我的觀察: 'observation',
  驗證紀錄: 'verification',
};

const COMMENT_LINE_REGEX =
  /^- \[(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)\] \[(現實處境|本人回饋|我的觀察|驗證紀錄)\] (.+)$/;

const JOURNAL_SECTION_HEADER = '【回饋與觀察紀錄】';

export interface ParsedClientNotes {
  comments: JournalCommentEntry[];
  freeformNotes: string;
}

/**
 * Parse client.notes into structured timestamped comments + freeform notes.
 * 100% backward-compatible with plain-text notes and existing Firestore rules.
 */
export function parseClientNotes(rawNotes: string): ParsedClientNotes {
  if (!rawNotes.trim()) {
    return { comments: [], freeformNotes: '' };
  }

  const lines = rawNotes.split(/\r?\n/);
  const comments: JournalCommentEntry[] = [];
  const otherLines: string[] = [];

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed === JOURNAL_SECTION_HEADER) {
      return;
    }
    const match = trimmed.match(COMMENT_LINE_REGEX);
    if (match) {
      const [, timestamp, kindLabel, content] = match;
      comments.push({
        id: `jc-${idx}-${timestamp}`,
        timestamp,
        kind: LABEL_TO_KIND[kindLabel] ?? 'observation',
        kindLabel,
        content: content.trim(),
      });
    } else {
      otherLines.push(line);
    }
  });

  // Trim leading/trailing empty lines from freeform notes
  const freeformNotes = otherLines.join('\n').trim();
  return { comments, freeformNotes };
}

/**
 * Serialize structured comments + freeform notes back into a clean, human-readable string
 * stored inside client.notes (within the 10,000-char Firestore limit).
 */
export function serializeClientNotes(
  comments: JournalCommentEntry[],
  freeformNotes: string,
  maxLength = 10000
): string {
  const parts: string[] = [];

  if (comments.length > 0) {
    const commentBlock = [
      JOURNAL_SECTION_HEADER,
      ...comments.map(
        (c) =>
          `- [${c.timestamp}] [${c.kindLabel}] ${c.content.replace(/\r?\n+/g, ' ').trim()}`
      ),
    ].join('\n');
    parts.push(commentBlock);
  }

  const cleanFreeform = freeformNotes.trim();
  if (cleanFreeform) {
    parts.push(cleanFreeform);
  }

  return parts.join('\n\n').slice(0, maxLength);
}

export function formatNowTimestamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}
