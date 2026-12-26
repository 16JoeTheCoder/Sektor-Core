import { Fragment, type ReactNode } from "react";

/** Inline: `code`, **bold**, *em* and [text](https://…). Anything else stays plain text (no HTML is ever injected). */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    if (match.index > last) out.push(text.slice(last, match.index));
    const k = `${key}-${match.index}`;
    if (token.startsWith("`")) out.push(<code key={k} className="agent-code">{token.slice(1, -1)}</code>);
    else if (token.startsWith("**")) out.push(<strong key={k} className="font-semibold text-ink">{token.slice(2, -2)}</strong>);
    else if (token.startsWith("[")) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token) ?? [];
      out.push(<a key={k} href={href} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">{label}</a>);
    } else out.push(<em key={k}>{token.slice(1, -1)}</em>);
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A small, safe Markdown subset for agent replies: headings, lists, quotes, fenced code, paragraphs. */
export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const blocks: ReactNode[] = [];
  const parts = text.split(/^```/m);
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const [lang = "", ...rest] = part.split("\n");
      blocks.push(
        <figure key={`c${i}`} className="agent-pre">
          {lang.trim() && <figcaption className="num text-2xs text-dim">{lang.trim()}</figcaption>}
          <pre className="num overflow-x-auto text-xs leading-5">{rest.join("\n").replace(/\n$/, "")}</pre>
        </figure>,
      );
      return;
    }
    let list: { ordered: boolean; items: string[] } | null = null;
    let para: string[] = [];
    const flush = (key: string) => {
      if (para.length) { blocks.push(<p key={`p${key}`}>{inline(para.join(" "), key)}</p>); para = []; }
      if (list) {
        const items = list.items.map((item, n) => <li key={n}>{inline(item, `${key}-${n}`)}</li>);
        blocks.push(list.ordered ? <ol key={`l${key}`} className="list-decimal pl-5">{items}</ol> : <ul key={`l${key}`} className="list-disc pl-5">{items}</ul>);
        list = null;
      }
    };
    part.split("\n").forEach((line, n) => {
      const key = `${i}-${n}`;
      const heading = /^(#{1,3})\s+(.+)$/.exec(line);
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
      const number = /^\s*\d+[.)]\s+(.+)$/.exec(line);
      if (!line.trim()) { flush(key); return; }
      if (heading) { flush(key); blocks.push(<p key={`h${key}`} className="font-display font-semibold text-ink">{inline(heading[2]!, key)}</p>); return; }
      if (line.startsWith("> ")) { flush(key); blocks.push(<blockquote key={`q${key}`} className="border-l-2 border-line pl-3 text-soft">{inline(line.slice(2), key)}</blockquote>); return; }
      if (bullet || number) {
        const ordered = !!number;
        if (para.length || (list && list.ordered !== ordered)) flush(key);
        list ??= { ordered, items: [] };
        list.items.push((bullet ?? number)![1]!);
        return;
      }
      if (list) flush(key);
      para.push(line);
    });
    flush(`${i}-end`);
  });
  return <div className="agent-md grid gap-2.5">{blocks.map((block, i) => <Fragment key={i}>{block}</Fragment>)}{streaming && <span className="agent-caret" aria-hidden />}</div>;
}
