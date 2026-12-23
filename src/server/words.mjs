// What an agent does or asks to do, in words: Telegram shows no code.

const file = p => String(p).split(/[\\/]/).filter(Boolean).slice(-2).join('/');
const line = s => String(s).replace(/\s+/g, ' ').trim().slice(0, 300);
const site = u => { try { return new URL(u).hostname; } catch { return 'a web page'; } };

/** "Read the file src/a.js". `input` may be the JSON text Codex keeps. */
export function inWords(tool, input) {
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = { input }; } }
  input ??= {};
  const name = String(tool || 'a tool'), path = input.file_path || input.notebook_path;
  if (input.command || input.cmd || /^(bash|powershell|shell|exec_command)$/i.test(name)) return typeof input.description === 'string' && input.description.trim() ? line(input.description) : 'Run a command';
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(name) && path) return `Change the file ${file(path)}`;
  if (name === 'Write' && path) return `Write the file ${file(path)}`;
  if (name === 'Read' && path) return `Read the file ${file(path)}`;
  if (name === 'apply_patch') return 'Change files';
  if (/^(Grep|Glob|LS)$/.test(name)) return 'Search the files';
  if (name === 'WebFetch') return `Open ${site(input.url)}`;
  if (name === 'WebSearch') return `Search the web: ${line(input.query || '')}`;
  if (/^(Task|Agent)$/.test(name)) return `Start a helper: ${line(input.description || 'a task')}`;
  if (name === 'Skill') return `Use the skill ${line(input.skill || '')}`;
  if (name === 'TodoWrite' || name === 'update_plan') return 'Update the plan';
  if (name === 'AskUserQuestion') return 'Ask you a question';
  if (name === 'ExitPlanMode') return 'Show you the plan';
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  return mcp ? `Use ${mcp[2].replace(/_/g, ' ')} (${mcp[1].replace(/_/g, ' ')})` : `Use ${name}`;
}

/** Programs in a command that delete, send or change what is hard to undo: the agent's own description may not say. */
export function risks(command) {
  const found = String(command || '').match(/\b(rm|rmdir|unlink|shred|dd|mkfs\S*|sudo|chmod|chown|kill|killall|pkill|curl|wget|ssh|scp|rsync|truncate|del|Remove-Item|git\s+(?:push|reset|clean|checkout|restore|rebase)|(?:npm|pnpm|yarn)\s+publish|gh\s+\w+|docker|kubectl|terraform|aws)\b/g) || [];
  return [...new Set(found.map(x => x.replace(/\s+/g, ' ')))].slice(0, 6);
}

/** Markdown without its blocks of code. One line of code is kept, as plain words. */
export function prose(md) {
  let gone = 0;
  const out = String(md).replace(/^[ \t]*```[^\n]*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/gm, (_, code) => {
    if (code.trim() && !code.trim().includes('\n')) return code.trim();
    gone++;
    return '\0';
  });
  const text = out.replace(/\n*\0(\s*\0)*\n*/g, '\n\n').trim();
  return gone ? `${text}${text ? '\n\n' : ''}(The code is in the chat on the computer.)` : text;
}
