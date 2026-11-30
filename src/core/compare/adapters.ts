import type { CommentSeverity } from './types.ts';

export interface Adapted {
  /** Cleaned text used ONLY in memory for categorisation. */
  text: string;
  severity?: CommentSeverity;
  /** Extra category hint text from the product's own labels. */
  hint?: string;
  /** True for walkthroughs, summaries, status chatter and other non-findings. */
  skip: boolean;
}

/** Removes HTML comments, images, collapsible blocks (e.g. "Prompt for AI agents") and collapses whitespace. */
export function stripBoilerplate(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<details[\s\S]*?<\/details>/gi, ' ')
    .replace(/<picture[\s\S]*?<\/picture>/gi, ' ')
    .replace(/<img[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SKIP_META =
  /(summarize by coderabbit|auto-generated reply|action performed|review skipped|walkthrough|unable to review|actionable comments posted|reviewed (\d+ )?files?|pre-merge checks|check name|docstring coverage)/i;

type Adapter = (body: string) => Adapted;

/** CodeRabbit inline: `**<picture>..</picture> Minor** · **Category** · **Quick win**`. Severity = Critical|Major|Minor|Trivial|Nitpick. */
const coderabbit: Adapter = (body) => {
  const sev = /(Critical|Major|Minor|Trivial|Nitpick)\s*\*\*/i
    .exec(body.replace(/<picture[\s\S]*?<\/picture>/gi, ' '))?.[1]
    ?.toLowerCase();
  const labels = [
    ...body.replace(/<picture[\s\S]*?<\/picture>/gi, ' ').matchAll(/\*\*([^*\n]{2,60})\*\*/g),
  ].map((m) => m[1] ?? '');
  const severity: CommentSeverity | undefined =
    sev === 'critical'
      ? 'critical'
      : sev === 'major'
        ? 'high'
        : sev === 'minor'
          ? 'medium'
          : sev
            ? 'low'
            : undefined;
  const text = stripBoilerplate(body);
  return {
    text,
    severity,
    hint: labels.slice(1, 3).join(' '),
    skip: SKIP_META.test(text.slice(0, 200)),
  };
};

/** Gemini Code Assist inline: leading `![medium](https://www.gstatic.com/codereviewagent/medium-priority.svg)`. */
const gemini: Adapter = (body) => {
  const sev = /!\[(critical|high|medium|low)\]\(https?:\/\/www\.gstatic\.com\/codereviewagent\//i
    .exec(body)?.[1]
    ?.toLowerCase() as CommentSeverity | undefined;
  return { text: stripBoilerplate(body), severity: sev, skip: false };
};

/** Copilot inline: optional leading `[Tag]` label (e.g. `[Standards]`); no severity markers. */
const copilot: Adapter = (body) => {
  const tag = /^\s*\[([^\]]{2,40})\]/.exec(body)?.[1];
  const text = stripBoilerplate(body);
  return { text, hint: tag, severity: 'medium', skip: SKIP_META.test(text.slice(0, 160)) };
};

/** Greptile inline: `<img alt="P0|P1|P2|P3" ...>` badge before a bold title. */
const greptile: Adapter = (body) => {
  const p = /alt="(P[0-3])"/i.exec(body)?.[1]?.toUpperCase();
  const severity: CommentSeverity =
    p === 'P0' ? 'critical' : p === 'P1' ? 'high' : p === 'P3' ? 'low' : 'medium';
  return {
    text: stripBoilerplate(body).replace(/Note: If this suggestion[\s\S]*$/i, ''),
    severity,
    skip: false,
  };
};

/** Graphite inline: trailing `*Spotted by [Graphite](...)*` footer. */
const graphite: Adapter = (body) => ({
  text: stripBoilerplate(body.replace(/\*Spotted by[\s\S]*$/i, '')),
  severity: 'medium',
  skip: false,
});

/** Claude review bot inline: leading emoji + bold label such as `🟡 **Nit**`. */
const claude: Adapter = (body) => {
  const label = /\*\*(Critical|Major|Bug|Warning|Suggestion|Nit|Minor)\*\*/i
    .exec(body)?.[1]
    ?.toLowerCase();
  const severity: CommentSeverity | undefined =
    label === 'critical'
      ? 'critical'
      : label === 'major' || label === 'bug'
        ? 'high'
        : label === 'nit' || label === 'minor' || label === 'suggestion'
          ? 'low'
          : label
            ? 'medium'
            : undefined;
  return { text: stripBoilerplate(body), severity, skip: false };
};

const generic: Adapter = (body) => {
  const text = stripBoilerplate(body);
  return { text, skip: SKIP_META.test(text.slice(0, 200)) };
};

const BY_ID: Record<string, Adapter> = { coderabbit, copilot, gemini, graphite, greptile, claude };

export function adaptAiComment(productId: string, body: string): Adapted {
  const a = (BY_ID[productId] ?? generic)(body);
  // Empty after stripping (HTML-only comments, bare badges) means there is nothing to compare.
  return a.text.length < 15 ? { ...a, skip: true } : a;
}
