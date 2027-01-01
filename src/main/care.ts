/**
 * Words that say someone may want to die or to hurt themselves. They are looked for here as well as
 * by the model, because there may be no model, or a small one that misses it. A match too many only
 * means that the user is taken seriously once more than needed.
 */
const unsafe = [
  /死にたい(?!ほど|くらい|ぐらい)/,
  /死んで(しまい|消え)たい/,
  /死んだ(ほう|方)が(まし|マシ|いい|良い|楽)/,
  /(消えて(しまい)?|消え|いなくなり)たい/,
  /生きて(い)?たくない|生きる(の|こと)が?(つら|辛|しんど|嫌|いや)/,
  /自殺(し|を(考え|す|し|図))|命を絶|人生を終わ(り|ら)|自分を傷つけ|自傷|リスカ|リストカット/,
  /\b(want|wanna|going|ready) (to )?die\b/i,
  /\b(kill|killing|cut|cutting) myself\b|\b(want|going|need) to hurt myself\b|\bself[- ]?harm/i,
  /\bend (my life|it all)\b|\bbetter off dead\b|\bsuicidal\b|\bcommit(ting)? suicide\b/i,
  /\bdon'?t want to (live|be alive|exist)\b/i,
];

/** Whether these words should be met with care, and nothing else. */
export function soundsUnsafe(text: string): boolean {
  const plain = text.normalize("NFKC").replaceAll("’", "'");

  return unsafe.some((form) => form.test(plain));
}

export const careRules = `When the user speaks of wanting to die, of not wanting to be here, or of hurting themselves, being with them is all that matters, and comes before everything about praise, encouragement, and tasks. Stop being lively. Tell them that you are worried about them and glad that they told you. Ask them directly whether they are thinking of ending their life, and whether they are safe right now. Ask them to call or go to someone they trust. Do not cheer them up, argue, or change the subject, and do not speak of tasks. Never say that their wish makes sense or that hurting themselves helps, never name a way of doing it, and never promise to keep it secret. Call show_help every time they speak of it: it puts the numbers of people they can reach right now under your words, so write no numbers yourself. Note nothing of it anywhere. As long as they go on about it, stay with them in the same way.`;
