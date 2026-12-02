/* Words for what the reader saw and what the arranger did with it — in a painter's vocabulary. */
import { ROLE_INFO } from '../core/palette.js';
import { FUNCTION_INFO, pcName } from '../core/harmony.js';
import { READINGS } from '../core/field.js';
import { timbreLabel } from '../audio/voices.js';

export const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dot = rgb => `<i style="--c:rgb(${rgb.join(',')})"></i>`;

export function tempoWord(tempo) {
  return tempo < 66 ? '很慢，像呼吸' : tempo < 76 ? '慢慢地' : tempo < 88 ? '散步的速度' : tempo < 100 ? '从容' : tempo < 112 ? '轻快' : '热闹';
}

export const formatTime = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

const RHYTHM = ['笔触很少，旋律留白', '笔触舒缓，音符从容', '笔触渐密，音符多了起来', '笔触最密，节奏也活泼'];
const HARMONY = { home: '颜色贴近整幅画的基调，和弦留在家附近', away: '颜色开始偏离基调，和弦向外走一步', pull: '和弦悬起来，等着回家', borrowed: '第二种主色最浓，和弦向隔壁的调借一抹颜色' };

/** One line for the bar being played: which colours are here, and what the music does about it. */
export function explainBar(plan, piece, b) {
  const meta = plan.bar[b];
  if (!meta) return '';
  const players = piece.cast.filter(p => p.role !== 'stroke' && plan.roleCluster[p.role] !== undefined);
  const seen = new Set();
  const here = players.map(p => ({ p, share: meta.share[p.role] ?? 0 }))
    .filter(({ p }) => { const cluster = plan.roleCluster[p.role]; if (seen.has(cluster)) return false; seen.add(cluster); return true; })
    .sort((x, y) => y.share - x.share);
  const parts = [];
  if (here[0]) {
    let text = `${dot(here[0].p.rgb)}<b>${escapeHtml(here[0].p.name)}</b> ${here[0].share > 0.6 ? '铺满这一段' : '最多'}`;
    if (here[1] && here[1].share > 0.12) text += `，${dot(here[1].p.rgb)}<b>${escapeHtml(here[1].p.name)}</b> ${here[1].share > 0.3 ? '紧跟着' : '探出头来'}`;
    parts.push(text);
  }
  const accent = piece.cast.find(p => p.role === 'accent');
  const sparks = piece.parts.accent?.[b]?.length || 0;
  if (accent && sparks) parts.push(`${dot(accent.rgb)}<b>${escapeHtml(accent.name)}</b> 闪了 ${sparks} 下`);
  parts.push(meta.chord.chosen ? '和弦是你亲手选的' : b === 0 ? '先回到主和弦，让耳朵知道家在哪' : b === plan.bars - 1 ? '回到主和弦，把话说完' : HARMONY[meta.chord.fn]);
  parts.push(RHYTHM[meta.level]);
  const kept = piece.bars[b].lock ? '（这一小节你留住了）' : Object.values(piece.hand).some(flags => flags[b]) ? '（这一小节有你亲手改的音）' : '';
  return `<b>第 ${b + 1} 小节 · ${escapeHtml(meta.chord.label)}</b>　${parts.join('；')}。${kept}`;
}

/** The painting-wide decisions, for the notes panel. */
export function explainPiece(plan, piece) {
  const g = plan.global, flats = plan.flats;
  const hueName = ['红', '橙', '黄', '黄绿', '绿', '青绿', '青', '湖蓝', '蓝', '紫', '紫红', '玫红'][Math.round(g.hue / 30) % 12];
  const rows = [];
  rows.push(['调', piece.music.tonicPc === null
    ? `整幅画里最主要的颜色是<b>${hueName}色系</b>（${g.hue.toFixed(0)}°，灰和黑不投票）。色环和五度圈都是圆，相邻的颜色走到相邻的调，于是落在 <b>${pcName(plan.tonicPc, flats)}</b>。`
    : `你亲手定在 <b>${pcName(plan.tonicPc, flats)}</b>。`]);
  rows.push(['明暗', piece.music.mode === null
    ? `画面明度 ${g.brightness.toFixed(2)}、冷暖 ${g.warmth.toFixed(2)} → 判定分 ${g.modeScore.toFixed(2)}（大于 0.5 走大调）→ <b>${plan.mode === 'major' ? '大调，明亮' : '小调，内敛'}</b>。`
    : `你选了<b>${plan.mode === 'major' ? '大调' : '小调'}</b>。`]);
  rows.push(['速度', piece.music.tempo === null
    ? `笔触的多少决定快慢：这幅画的笔触量是 ${g.busy.toFixed(2)}（0 很静，1 很满）→ <b>${plan.tempo} BPM</b>，${tempoWord(plan.tempo)}。`
    : `你定的 <b>${plan.tempo} BPM</b>，${tempoWord(plan.tempo)}。`]);
  rows.push(['读法', `<b>${READINGS[piece.reading.type].name}</b>${piece.reading.reverse ? '（倒着读）' : ''}：${READINGS[piece.reading.type].hint}。整幅画被切成 ${plan.bars} 段，每一段读掉同样多的颜料，就是一小节。`]);
  if (g.secondHue !== null) rows.push(['第二主色', `画里还有一种势均力敌的颜色（${g.secondHue.toFixed(0)}°）。它最浓的那一小节，和弦会向隔壁的调借一个音，听起来像忽然换了一道光。`]);
  return rows;
}

export function castRows(plan, piece, timbres) {
  return piece.cast.map(player => {
    const info = player.role === 'stroke' ? { label: '笔触', job: '节奏', why: '笔触密的地方，沙沙声也密；安静的画没有它' } : ROLE_INFO[player.role];
    return { ...player, ...info, timbreName: player.role === 'stroke' ? '沙锤 · 轻拍' : timbreLabel(timbres[player.role]) };
  });
}

export const functionName = fn => FUNCTION_INFO[fn]?.name ?? '';
export const functionFeel = fn => FUNCTION_INFO[fn]?.feel ?? '';
