import type { Scene } from '../../core/src/index.ts';
const escape = (s: unknown) => String(s ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
const n = (v: unknown, fallback = 0) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const paint = (v: unknown, fallback: string) => typeof v === 'string' && /^(#[a-f0-9]{3,8}|[a-z]+|(?:rgb|hsl)a?\([0-9.,%\s+-]+\))$/i.test(v) ? v : fallback;
/** Safe schematic preview, deliberately independent of browser/Excalidraw rendering. */
export function renderSvg(scene: Scene): string {
  const elements = scene.elements.filter(e => !e.isDeleted);
  const left = Math.min(0,...elements.map(e => n(e.x))), top = Math.min(0,...elements.map(e => n(e.y)));
  const right = Math.max(100,...elements.map(e => n(e.x)+Math.abs(n(e.width)))), bottom = Math.max(100,...elements.map(e => n(e.y)+Math.abs(n(e.height))));
  const shapes = elements.map(e => {
    const x=n(e.x), y=n(e.y), w=Math.abs(n(e.width)), h=Math.abs(n(e.height));
    const style = `stroke="${paint(e.strokeColor,'#222')}" fill="${paint(e.backgroundColor,'transparent')}" stroke-width="${n(e.strokeWidth,2)}" opacity="${n(e.opacity,100)/100}"`;
    let body: string;
    if (e.type === 'text') body = `<text x="${x}" y="${y+n(e.fontSize,20)}" fill="${paint(e.strokeColor,'#222')}" font-size="${n(e.fontSize,20)}">${String(e.text ?? '').split('\n').map((line,i) => `<tspan x="${x}" dy="${i ? n(e.fontSize,20)*1.25 : 0}">${escape(line)}</tspan>`).join('')}</text>`;
    else if (e.type === 'ellipse') body = `<ellipse cx="${x+w/2}" cy="${y+h/2}" rx="${w/2}" ry="${h/2}" ${style}/>`;
    else if (e.type === 'diamond') body = `<polygon points="${x+w/2},${y} ${x+w},${y+h/2} ${x+w/2},${y+h} ${x},${y+h/2}" ${style}/>`;
    else if (['line','arrow','freedraw'].includes(String(e.type))) { const points = Array.isArray(e.points) ? e.points : []; body = `<polyline points="${points.filter(p => Array.isArray(p)).map(p => `${x+n(p[0])},${y+n(p[1])}`).join(' ')}" ${style.replace(/fill="[^"]*"/,'fill="none"')}${e.type === 'arrow' ? ' marker-end="url(#arrow)"' : ''}/>`; }
    else body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${style}/>${e.type === 'image' ? `<text x="${x+4}" y="${y+20}">[image]</text>` : ''}`;
    return `<g transform="rotate(${n(e.angle)*180/Math.PI} ${x+w/2} ${y+h/2})">${body}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left-20} ${top-20} ${right-left+40} ${bottom-top+40}" role="img"><title>Clawdraw schematic preview</title><defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6" fill="#222"/></marker></defs><rect x="${left-20}" y="${top-20}" width="100%" height="100%" fill="${paint(scene.appState.viewBackgroundColor,'#fff')}"/>${shapes}</svg>`;
}
