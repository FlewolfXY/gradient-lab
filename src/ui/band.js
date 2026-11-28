/* The band panel: one row per colour family of the painting, each with its job, timbre and fader. */
import { ROLE_INFO } from '../core/palette.js';
import { SOUND_WORLDS, TIMBRE_SHELF, timbreLabel } from '../audio/voices.js';
import { escapeHtml } from './explain.js';

/**
 * @param handlers {world(id), mute(role), solo(role), volume(role, value, done), timbre(role, id|null), focus(role|null), pick(role), popover(anchor, build)}
 */
export function renderBand(root, { piece, timbres, solo, activeRole }, handlers) {
  root.replaceChildren();
  const head = document.createElement('div');
  head.className = 'band-head';
  head.innerHTML = '<h2>这幅画的乐队</h2><span>颜色即乐手</span>';
  root.appendChild(head);

  const worlds = document.createElement('div');
  worlds.className = 'world-row';
  worlds.setAttribute('role', 'group');
  worlds.setAttribute('aria-label', '声音滤镜');
  for (const [id, world] of Object.entries(SOUND_WORLDS)) {
    const button = document.createElement('button');
    button.className = 'world' + (piece.world === id ? ' active' : '');
    button.textContent = world.name; button.title = world.desc;
    button.setAttribute('aria-pressed', String(piece.world === id));
    button.addEventListener('click', () => handlers.world(id));
    worlds.appendChild(button);
  }
  root.appendChild(worlds);

  // On small screens the worlds live behind one chip.
  const chip = document.createElement('button');
  chip.className = 'world-chip';
  chip.textContent = `滤镜 · ${SOUND_WORLDS[piece.world].name}`;
  chip.addEventListener('click', () => handlers.popover(chip, panel => {
    panel.innerHTML = '<h5>声音滤镜 · 同一副骨架换一个世界</h5>';
    for (const [id, world] of Object.entries(SOUND_WORLDS)) {
      const item = document.createElement('button');
      item.className = 'item' + (piece.world === id ? ' active' : '');
      item.innerHTML = `<span>${world.name}</span><small>${world.desc}</small>`;
      item.addEventListener('click', () => { handlers.world(id); handlers.popover(null); });
      panel.appendChild(item);
    }
  }));
  root.appendChild(chip);

  for (const player of piece.cast) {
    const stroke = player.role === 'stroke';
    const info = stroke ? { label: '笔触', job: '节奏' } : ROLE_INFO[player.role];
    const row = document.createElement('div');
    row.className = `player${player.mute ? ' muted' : ''}${stroke ? ' stroke' : ''}${activeRole === player.role ? ' focus' : ''}`;
    row.dataset.role = player.role;
    row.style.setProperty('--c', `rgb(${player.rgb.join(',')})`);
    const timbreName = stroke ? '沙锤' : timbreLabel(timbres[player.role]);
    row.innerHTML = `
      <button class="dot" title="${player.mute ? '让它回来' : '让它休息'}" aria-label="${escapeHtml(player.name)}：${player.mute ? '已静音，点一下恢复' : '点一下静音'}" aria-pressed="${player.mute}"></button>
      <button class="who" title="看看这个颜色住在画的哪里"><b>${escapeHtml(player.name)}</b><small>${info.label} · ${info.job}</small></button>
      ${stroke ? '<span></span>' : `<button class="timbre" aria-haspopup="menu">${escapeHtml(timbreName)}</button>`}
      <div class="mix"><input type="range" min="0" max="150" value="${Math.round(player.volume * 100)}" aria-label="${escapeHtml(player.name)}的音量">${
  stroke ? '' : player.role === 'lead'
    ? (piece.lead !== null ? '<button class="solo star active" data-lead="" title="主角是你选的。点一下交还给画来决定">主</button>' : '')
    : '<button class="solo star" data-lead="1" title="让这个颜色当主角，唱主旋律">主</button>'
}<button class="solo${solo === player.role ? ' active' : ''}" data-solo title="只听它" aria-pressed="${solo === player.role}">独</button></div>`;
    row.querySelector('.dot').addEventListener('click', () => handlers.mute(player.role));
    const who = row.querySelector('.who');
    who.addEventListener('click', () => {
      handlers.pick(player.role);
      // Small screens have no room for the fader row: tapping the name opens it.
      if (getComputedStyle(row.querySelector('.mix')).display === 'none') handlers.popover(row, panel => mixerPopover(panel, player, timbres, solo, handlers, piece));
    });
    row.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') handlers.focus(player.role); });
    row.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') handlers.focus(null); });
    const slider = row.querySelector('input');
    slider.addEventListener('input', () => handlers.volume(player.role, slider.value / 100, false));
    slider.addEventListener('change', () => handlers.volume(player.role, slider.value / 100, true));
    row.querySelector('[data-solo]').addEventListener('click', () => handlers.solo(player.role));
    row.querySelector('[data-lead]')?.addEventListener('click', event => handlers.lead(event.currentTarget.dataset.lead ? player.role : null));
    row.querySelector('.timbre')?.addEventListener('click', e => handlers.popover(e.currentTarget, panel => timbreMenu(panel, player, timbres, handlers)));
    root.appendChild(row);
  }
  const note = document.createElement('p');
  note.className = 'band-note';
  note.textContent = '光扫到哪种颜色，哪件乐器就响；颜色越多，声音越近。点圆点让它休息，点名字看它住在画的哪里，点「主」让它来唱主旋律。';
  root.appendChild(note);
}

function timbreMenu(panel, player, timbres, handlers) {
  panel.innerHTML = `<h5>${escapeHtml(player.name)} 换一件乐器</h5>`;
  const auto = document.createElement('button');
  auto.className = 'item' + (player.timbre ? '' : ' active');
  auto.innerHTML = '<span>跟着滤镜</span><small>默认</small>';
  auto.addEventListener('click', () => { handlers.timbre(player.role, null); handlers.popover(null); });
  panel.appendChild(auto);
  for (const id of TIMBRE_SHELF[player.role] || []) {
    const item = document.createElement('button');
    item.className = 'item' + (player.timbre === id ? ' active' : '');
    item.innerHTML = `<span>${timbreLabel(id)}</span>${!player.timbre && timbres[player.role] === id ? '<small>现在</small>' : ''}`;
    item.addEventListener('click', () => { handlers.timbre(player.role, id); handlers.popover(null); });
    panel.appendChild(item);
  }
}

function mixerPopover(panel, player, timbres, solo, handlers, piece) {
  const stroke = player.role === 'stroke';
  const info = stroke ? { label: '笔触', job: '节奏' } : ROLE_INFO[player.role];
  panel.innerHTML = `<h5>${escapeHtml(player.name)} · ${info.label} · ${info.job}</h5>
    <div class="pad"><label><span>音量 <b>${Math.round(player.volume * 100)}%</b></span><input type="range" min="0" max="150" value="${Math.round(player.volume * 100)}"></label></div>`;
  const slider = panel.querySelector('input'), read = panel.querySelector('b');
  slider.addEventListener('input', () => { read.textContent = `${slider.value}%`; handlers.volume(player.role, slider.value / 100, false); });
  slider.addEventListener('change', () => handlers.volume(player.role, slider.value / 100, true));
  const add = (label, hint, run, active = false) => {
    const item = document.createElement('button');
    item.className = 'item' + (active ? ' active' : '');
    item.innerHTML = `<span>${label}</span><small>${hint}</small>`;
    item.addEventListener('click', () => { run(); handlers.popover(null); });
    panel.appendChild(item);
  };
  add(player.mute ? '让它回来' : '让它休息', '静音', () => handlers.mute(player.role), player.mute);
  add('只听它', '独奏', () => handlers.solo(player.role), solo === player.role);
  if (!stroke && player.role !== 'lead') add('让它当主角', '唱主旋律', () => handlers.lead(player.role));
  if (player.role === 'lead' && piece.lead !== null) add('主角交还给画', '听画的', () => handlers.lead(null));
  if (!stroke) {
    const heading = document.createElement('h5');
    heading.textContent = '换一件乐器';
    panel.appendChild(heading);
    add('跟着滤镜', '默认', () => handlers.timbre(player.role, null), !player.timbre);
    for (const id of TIMBRE_SHELF[player.role] || []) add(timbreLabel(id), !player.timbre && timbres[player.role] === id ? '现在' : '', () => handlers.timbre(player.role, id), player.timbre === id);
  }
}

/** Flash a voice's dot when it plays. */
export function hitDot(root, role) {
  const dotEl = root.querySelector(`.player[data-role="${role}"] .dot`);
  if (!dotEl) return;
  dotEl.classList.add('hit');
  clearTimeout(dotEl._hit);
  dotEl._hit = setTimeout(() => dotEl.classList.remove('hit'), 90);
}
