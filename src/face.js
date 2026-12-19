// Agent faces, the same drawings as the phone (assets/faces/look, made by its scripts/gen-faces.js): a hood with
// glowing eyes. The look rules match the phone's src/assistants/look.ts so an agent looks the same on both.
const HOOD_SHAPES = ['classic', 'peak', 'round', 'mantle', 'droop', 'twin', 'square', 'crown'];
const EYE_STYLES = ['pill', 'dots', 'happy', 'visor', 'big', 'sleepy', 'one'];
const HOOD_COLORS = ['grey', 'red', 'orange', 'gold', 'green', 'teal', 'blue', 'purple', 'pink', 'white'];
const GLOWS = ['white', 'cyan', 'mint', 'cream', 'peach', 'lilac', 'rose', 'lime'];
const LEGACY = {
  writer: { hood: 'droop', eyes: 'happy', color: 'red', glow: 'peach' },
  research: { hood: 'mantle', eyes: 'big', color: 'teal', glow: 'mint' },
  tutor: { hood: 'round', eyes: 'dots', color: 'gold', glow: 'cream' },
  coder: { hood: 'square', eyes: 'visor', color: 'blue', glow: 'cyan' },
  plain: { hood: 'classic', eyes: 'pill', color: 'grey', glow: 'white' },
};
const BY_ID = {
  'starter-planner': { hood: 'twin', eyes: 'pill', color: 'purple', glow: 'lilac' },
  'starter-coach': { hood: 'crown', eyes: 'one', color: 'orange', glow: 'white' },
};

function parse(look) {
  try {
    const o = typeof look === 'string' ? JSON.parse(look) : look;
    if (o && HOOD_SHAPES.includes(o.hood) && EYE_STYLES.includes(o.eyes) && HOOD_COLORS.includes(o.color) && GLOWS.includes(o.glow)) return o;
  } catch {}
  return null;
}

// Same hash as the phone's lookFromId, so an old agent gets the same look everywhere.
function fromId(id) {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const step = (n) => {
    const v = h % n;
    h = Math.floor(h / n) || 2654435761;
    return v;
  };
  return { hood: HOOD_SHAPES[step(HOOD_SHAPES.length)], eyes: EYE_STYLES[step(EYE_STYLES.length)], color: HOOD_COLORS[step(HOOD_COLORS.length)], glow: GLOWS[step(GLOWS.length)] };
}

export function lookOf(agent) {
  return parse(agent.look) ?? BY_ID[agent.id] ?? LEGACY[agent.face] ?? fromId(agent.id);
}

// The eyes glance around and blink on their own timing (CSS in styles.css); a random delay keeps faces out of step.
export function face(agent, size = 28) {
  const l = lookOf(agent);
  const d = (-Math.random() * 9).toFixed(2);
  return `<span class="face" style="width:${size}px;height:${size}px" aria-hidden="true"><img src="faces/hood-${l.hood}-${l.color}.svg" alt=""><span class="eyes" style="animation-delay:${d}s"><img src="faces/eyes-${l.eyes}-${l.glow}.svg" alt="" style="animation-delay:${d}s"></span></span>`;
}
