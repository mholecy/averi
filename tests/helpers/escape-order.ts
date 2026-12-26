export function remedyThenEscape(reply: string): { remedies: number; escapeLast: boolean } {
  const escape = reply.indexOf('tap by coordinates');
  if (escape < 0) throw new Error(`no coordinate escape: ${reply}`);
  const end = reply.indexOf('). ', escape);
  const sentence = end < 0 ? reply : reply.slice(0, end + 2);
  const at = (re: RegExp) => [...sentence.matchAll(re)].map((m) => m.index!);
  const remedies = [/dismiss it first/g, /scroll_until it/g, /scroll again/g].flatMap(at);
  if (remedies.some((i) => i > escape)) throw new Error(`a remedy after the coordinate escape: ${reply}`);
  const rest = sentence.slice(escape + 'tap by coordinates'.length);
  return { remedies: remedies.length, escapeLast: /^\)+(?:; nothing was tapped|\.)?$/.test(rest) };
}
