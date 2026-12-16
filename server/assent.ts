// The worker receives only the draft. An endorsement needs a decision in the draft itself.
const advice = /\b(?:your|cue's|the|that|this|their) (?:(?:earlier|previous|original|last|first|second|initial|latest) )?(?:advice|recommendations?|suggestions?|proposals?|recommended|suggested|proposed|preferred)\b/;
const pointer = /\b(?:your|cue's|that|this) (?:(?:earlier|previous|original|last|first|second|best) )?(?:approach|plan|idea|pick|choice|option|call|judgment|judgement|lead|way|preference|one|route|path|solution)\b/;
const indirect = /\b(?:(?:what(?:ever)?|whichever|as|like|the one|the option|the approach|the way) (?:you(?:'d)? |cue |we )?(?:would |just |previously )?(?:recommend\w*|suggest\w*|advis\w*|propos\w*|said|discussed|think|prefer|chose|picked|decided)|(?:defer to|agree with|trust|leave it to) (?:you|cue)|you (?:choose|decide|pick))\b/;
const assent = /\b(?:works|makes sense|sounds|looks|seems|go ahead|go with|move forward|proceed|do (?:it|that)|let's do|agreed?|approved?|i'm in|fine|good|happy|sure|yes|okay|ok|yep|yeah|great|perfect|alright|absolutely|excellent|cool)\b/g;
const filler = /\b(?:i'm|let's|that's|it's|i|we|you|me|us|my|our|it|this|that|one|so|then|now|for|by|with|on|to|and|please|thanks|thank|just|really|right|best|reasonable|well|too|ahead|do|use|follow|go|run|send|accept|work|will|would|should|is|all|absolutely)\b/g;

function hasContent(clause: string) {
  return /[\p{L}\d]/u.test(clause.replace(assent, '').replace(filler, ''));
}

export function unspecifiedAssent(text: string) {
  const clauses = text.normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').split(/[,;:.!–—]|\s-\s/);
  let endorsement = false;
  for (const clause of clauses) {
    const reference = indirect.exec(clause) ?? advice.exec(clause) ?? pointer.exec(clause);
    if (reference) {
      endorsement = true;
      // A named choice can precede attribution or follow it as an explicit instruction.
      if (/^(?:as|like) /.test(reference[0]) && hasContent(clause.slice(0, reference.index))) return false;
      const rest = clause.slice(reference.index + reference[0].length);
      if (rest.startsWith(' to ') && hasContent(rest)) return false;
      continue;
    }
    if (/^\s*(?:thanks for|thank you for|i appreciate)\b/.test(clause)) continue;
    if (hasContent(clause)) return false;
    if (clause.search(assent) >= 0) endorsement = true;
  }
  return endorsement;
}
