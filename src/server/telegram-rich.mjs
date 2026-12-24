// How an answer reads in Telegram: what it comes to at the top, the rest under headings that open with a tap, and at the
// end what it closes with, which is often a question to the user.

import { blocks, escHtml, html, inline } from './telegram-blocks.mjs';
import { prose } from './words.mjs';

const SHORT = 500;                        // shown as it is: nothing to fold
const CLOSING = 400, MAX_TITLE = 120;
const MAX_CHARS = 30_000, MAX_BLOCKS = 450;     // Telegram takes 32768 characters and 500 blocks
const TOO_LONG = '<p><i>Too long for Telegram. The rest is in the chat itself.</i></p>';

export const fold = (title, body, open) => `<details${open ? ' open' : ''}><summary>${title}</summary>${body}</details>`;

const LABEL = /^\*\*([^*\n]+?)(:?)\*\*(:?)\s*(?:[-–—]\s+)?([\s\S]*)$/;
/** "**Label:** words" as its two parts, or null. */
function labelled({ blocks: [first, ...rest] }) {
  const m = first?.kind === 'text' && first.text.match(LABEL);
  if (!m || !(m[2] || m[3]) || !(m[4] || rest.length)) return null;
  return { title: m[1], body: [...(m[4] ? [{ kind: 'text', text: m[4] }] : []), ...rest] };
}
/** The parts under a title of their own; what stands between them goes under "More". */
function parts(list) {
  const out = [];
  let under = null;
  const add = (title, body) => {
    under = { title, body };
    out.push(under);
  };
  for (const b of list) {
    const own = b.kind === 'list' && !under?.head ? b.items.map(labelled) : [];
    if (b.kind === 'head') {
      add(b.text.replace(/\*\*/g, ''), []);
      under.head = true;
    } else if (own.length > 1 && own.every(Boolean)) {
      own.forEach(x => add(x.title, x.body));
      under = null;
    } else if (under) under.body.push(b);
    else add('More', [b]);
  }
  return out;
}
const isText = b => b?.kind === 'text';

/** The first sentence of a long paragraph, and what is left of it. */
function firstWords(text) {
  if (text.length <= SHORT) return [text, ''];
  const end = text.slice(40).search(/[.!?…](?=\s)/);
  return end < 0 ? [text, ''] : [text.slice(0, end + 41), text.slice(end + 41).trim()];
}
function folded(all) {
  const list = [...all];
  const top = list[0]?.kind === 'head' ? html(list.shift()) : '';
  const [lead, left] = isText(list[0]) ? firstWords(list.shift().text) : ['', ''];
  if (left) list.unshift({ kind: 'text', text: left });
  const last = list.length > 1 && isText(list.at(-1)) && list.at(-1).text.length <= CLOSING ? html(list.pop()) : '';
  const rest = parts(list).map(p => (p.body.length ? fold(inline(p.title.slice(0, MAX_TITLE)), p.body.map(html).join(''))
    : `<h4>${inline(p.title)}</h4>`));
  return [top, lead && `<p>${inline(lead)}</p>`, ...rest, last].filter(Boolean);
}
const countOf = part => part.match(/<(p|li|tr|h4|details|table|ul|ol|blockquote)\b/g)?.length || 0;
/** As many whole parts as Telegram takes, and what stands below them. */
function fitting(list, foot) {
  const out = [];
  let chars = foot.join('').length, count = countOf(foot.join(''));
  for (const part of list) {
    chars += part.length;
    count += countOf(part);
    if (chars > MAX_CHARS || count > MAX_BLOCKS) return [...out, TOO_LONG, ...foot].join('');
    out.push(part);
  }
  return [...out, ...foot].join('');
}

/** An answer of an agent. @param note what stands small below it. said: what it wrote on the way to it */
export function answerHtml(md, { note, said = [] } = {}) {
  const text = prose(md), all = blocks(text), way = said.flatMap(blocks).map(html).join('');
  const kept = way && way.length < MAX_CHARS / 3 && countOf(way) < MAX_BLOCKS / 3 ? [fold('On the way', way)] : [];
  const foot = [...kept, ...(note ? [`<footer>${inline(note)}</footer>`] : [])];
  return fitting(text.length <= SHORT ? all.map(html) : folded(all), foot);
}
/** Lines as they are, in one width. */
export const blockOf = text => `<pre>${escHtml(text)}</pre>`;
// "fold", what the user asked to see, and "said", what they typed: the frames of telegram-text.mjs.
const FRAMES = /^(```(?:fold|said)\n[\s\S]*?\n```)$/m;
const words = text => escHtml(text).replace(/\n/g, '<br>');
const frame = p => (p.startsWith('```fold') ? fold('Details', blockOf(p.slice(8, -4)), true)
  : `<blockquote${p.length > SHORT ? ' expandable' : ''}>${words(p.slice(8, -4))}</blockquote>`);
/** Any other message of the bot, unfolded. */
export const richOf = md => md.split(FRAMES).map((p, i) => (i % 2 ? frame(p) : blocks(prose(p)).map(html).join(''))).join('');

/** An answer while it is being written, unfolded. @param steps what the agent did last, in words */
export function draftHtml(md, steps = []) {
  const text = prose(md).slice(-MAX_CHARS / 2), open = text.split('**').length % 2 === 0;       // a bold word that is not closed yet
  const at = open ? text.lastIndexOf('**') : -1, shown = at < 0 ? text : text.slice(0, at) + text.slice(at + 2);
  return `<tg-thinking>${inline(steps.at(-1) || 'Working')}</tg-thinking>${blocks(shown).slice(-MAX_BLOCKS / 5).map(html).join('')}`;
}
