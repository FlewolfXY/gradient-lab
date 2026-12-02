/* The four side sheets: choose a painting, the shelf of kept pieces, reading notes, and taking the piece away. */
import * as db from '../store/db.js';
import { READINGS } from '../core/field.js';
import { FUNCTION_INFO } from '../core/harmony.js';
import { SOUND_WORLDS } from '../audio/voices.js';
import { explainPiece, castRows, escapeHtml, formatTime } from './explain.js';
import { thumbnailDataUrl } from './images.js';
import { download, safeName, midiBytes, wavBlob, shareUrl, projectBlob, readProject, postcardBlob, recordVideo, videoSupport } from './exporters.js';

const sheet = () => document.getElementById('sheet');
function show(title, build) {
  const dialog = sheet(), body = document.getElementById('sheetBody');
  document.getElementById('sheetTitle').textContent = title;
  body.replaceChildren();
  build(body);
  if (!dialog.open) dialog.showModal();
  body.scrollTop = 0;
}
function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}
function button(label, className, run) {
  const node = el('button', className);
  node.textContent = label;
  node.addEventListener('click', run);
  return node;
}

// ---------- choose a painting ----------

export function openGallery(api) {
  show('换一幅画', body => {
    body.appendChild(el('p', '', '每一幅画里都藏着一支只属于它的小乐队。挑一幅，或者带一幅你自己的来。'));
    const grid = el('div', 'grid2');
    const current = api.state.piece?.image;
    for (const painting of api.GALLERY) {
      const item = el('button', 'thumb' + (current?.kind === 'gallery' && current.id === painting.id ? ' active' : ''));
      item.innerHTML = `<img src="${painting.file}" alt="" loading="lazy"><span>${escapeHtml(painting.title)}<small>${escapeHtml(painting.by)}</small></span>`;
      item.addEventListener('click', () => { sheet().close(); api.openGalleryPainting(painting.id); });
      grid.appendChild(item);
    }
    body.appendChild(grid);
    body.appendChild(button('＋ 用我自己的画或照片', 'big-btn line', () => document.getElementById('fileInput').click()));
    body.appendChild(el('p', 'fine', '也可以把图片拖进窗口，或直接粘贴。图片只在这台设备上读，不会上传到任何地方。画廊里的画均为 Flewolf 本人作品。'));
  });
}

// ---------- the shelf ----------

export function openShelf(api) {
  const draw = async () => {
    const S = api.state;
    let entries = [];
    let failed = false;
    try { entries = await db.listPieces(); } catch { failed = true; }
    show('小曲集', body => {
      const field = el('label', 'field', '<span>这首小曲的名字</span>');
      const input = el('input');
      input.type = 'text'; input.maxLength = 120; input.value = S.piece.title;
      input.addEventListener('change', () => api.rename(input.value.trim()));
      field.appendChild(input);
      body.appendChild(field);
      const existing = entries.find(entry => entry.id === S.piece.id && !entry.auto);
      const save = async asCopy => {
        const piece = asCopy ? { ...S.piece, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, createdAt: Date.now() } : S.piece;
        try {
          await db.savePiece({ id: piece.id, piece, image: piece.image.kind === 'upload' ? S.src : null, thumb: thumbnailDataUrl(S.element), savedAt: Date.now() });
          if (!asCopy) api.markKept();
          api.toast(asCopy ? '另存了一份。原来那首没有变。' : existing ? '已更新小曲集里的这一首。' : '收进小曲集了。它只存在这台设备的浏览器里。');
          draw();
        } catch (error) { api.toast(error.message, { error: true }); }
      };
      body.appendChild(button(existing ? '更新小曲集里的这一首' : '把现在这首收进小曲集', 'big-btn', () => save(false)));
      if (existing) body.appendChild(button('另存一份（保留原来那首）', 'big-btn line', () => save(true)));

      body.appendChild(el('h3', '', `已经留下的 ${entries.length ? `· ${entries.length} 首` : ''}`));
      if (failed) body.appendChild(el('p', '', '这个浏览器没有开放本机存储，小曲集暂时不可用。仍然可以用下面的工程文件把作品带走。'));
      else if (!entries.length) body.appendChild(el('p', '', '这里还空着。喜欢哪一版，就把它收进来；同一幅画换一条读法，就是另一首。'));
      const grid = el('div', 'grid2');
      for (const entry of entries) {
        const piece = entry.piece, item = el('div', 'thumb' + (entry.id === S.piece.id ? ' active' : ''));
        item.tabIndex = 0; item.setAttribute('role', 'button');
        const info = piece.info ? `${piece.info.key} · ${piece.info.tempo}` : '';
        item.innerHTML = `<img src="${entry.thumb}" alt="" loading="lazy"><span>${escapeHtml(piece.title)}<small>${entry.auto ? '自动留下的 · ' : ''}${escapeHtml(info)} · ${READINGS[piece.reading.type]?.name || ''} · ${new Date(entry.savedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}</small></span>`;
        const open = async () => { sheet().close(); const opened = await api.openStored(entry, { onShelf: true }); if (opened && !opened.kept) api.toast(`打开了《${piece.title}》。`); };
        item.addEventListener('click', open);
        item.addEventListener('keydown', event => { if (event.key === 'Enter') open(); });
        const remove = el('button', 'x'); remove.textContent = '×'; remove.title = '从小曲集删除'; remove.setAttribute('aria-label', `删除《${piece.title}》`);
        remove.addEventListener('click', async event => {
          event.stopPropagation();
          try {
            await db.deletePiece(entry.id);
            api.toast(`删掉了《${piece.title}》。`, { action: { label: '撤销', run: async () => { await db.savePiece(entry); draw(); } }, ms: 6000 });
            draw();
          } catch (error) { api.toast(error.message, { error: true }); }
        });
        item.appendChild(remove);
        grid.appendChild(item);
      }
      body.appendChild(grid);

      body.appendChild(el('h3', '', '搬家'));
      body.appendChild(el('p', '', '小曲集只在这个浏览器里。换设备、换浏览器，或想留一份保险，就用工程文件：它包含每一个音符、你的改动，和这幅画本身。'));
      body.appendChild(button('导出这首的工程文件', 'big-btn line', () => {
        download(projectBlob(S.piece, S.src), `${safeName(S.piece.title)}.gradientlab.json`);
        api.toast('工程文件已交给浏览器保存。');
      }));
      body.appendChild(button('打开一个工程文件', 'big-btn line', () => document.getElementById('pieceInput').click()));
    });
  };
  const input = document.getElementById('pieceInput');
  input.onchange = async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const entry = await readProject(file);
      sheet().close();
      const opened = await api.openStored(entry);
      if (opened && !opened.kept) api.toast(`打开了《${entry.piece.title}》。想留在这台设备上，记得收进小曲集。`);
    } catch (error) { api.toast(error.message, { error: true }); }
  };
  draw();
}

// ---------- reading notes ----------

export function openNotes(api) {
  const S = api.state, plan = S.ctx.plan, piece = S.piece;
  show('读画笔记', body => {
    body.appendChild(el('p', '', '这不是把像素变成音符的戏法，是把画面翻译成<b>音乐上的决定</b>。每一条都能用画画的人已经懂的话说清楚。'));
    body.appendChild(el('h3', '', `《${escapeHtml(piece.title)}》被读成了什么`));
    const list = el('dl', 'kv');
    for (const [term, text] of explainPiece(plan, piece)) { list.appendChild(el('dt', '', term)); list.appendChild(el('dd', '', text)); }
    body.appendChild(list);

    body.appendChild(el('h3', '', '颜色怎么分的工'));
    const cast = el('table', 'table');
    cast.innerHTML = '<thead><tr><th>颜色</th><th>在画里</th><th>在曲里</th><th>为什么</th></tr></thead>';
    const castBody = el('tbody');
    for (const row of castRows(plan, piece, api.timbresNow())) {
      const tr = el('tr');
      tr.innerHTML = `<td><span class="sw" style="background:rgb(${row.rgb.join(',')})"></span><b>${escapeHtml(row.name)}</b></td><td class="keep">${row.label}</td><td class="keep">${row.job}<br>${escapeHtml(row.timbreName)}</td><td>${row.why}</td>`;
      castBody.appendChild(tr);
    }
    cast.appendChild(castBody); body.appendChild(cast);
    body.appendChild(el('p', 'fine', '光扫到哪种颜色，那件乐器就响；那一段里这种颜色越多，它越靠前。声音的左右，也跟着颜色在画面上的左右。'));

    body.appendChild(el('h3', '', '一小节一小节地看'));
    const table = el('table', 'table');
    table.innerHTML = '<thead><tr><th>#</th><th>这一段的颜色</th><th>和弦</th><th>为什么</th></tr></thead>';
    const tbody = el('tbody');
    const playing = Math.floor(api.engine.beat / 4);
    plan.bar.forEach((meta, b) => {
      const seen = new Set();
      const here = piece.cast.filter(p => p.role !== 'stroke').filter(p => { const c = plan.roleCluster[p.role]; if (seen.has(c)) return false; seen.add(c); return true; })
        .map(p => ({ p, share: meta.share[p.role] ?? 0 })).sort((x, y) => y.share - x.share).slice(0, 2).filter(x => x.share > 0.08);
      const tr = el('tr', b === playing && api.engine.beat > 0 ? 'now' : '');
      const state = piece.bars[b].lock ? ' · 留住了' : Object.values(piece.hand).some(flags => flags[b]) ? ' · 你改过' : '';
      tr.innerHTML = `<td>${b + 1}</td><td>${here.map(({ p, share }) => `<span class="sw" style="background:rgb(${p.rgb.join(',')})"></span>${escapeHtml(p.name)} ${Math.round(share * 100)}%`).join('<br>')}</td>
        <td class="keep"><b>${escapeHtml(meta.chord.label)}</b><br>${meta.chord.degree} · ${FUNCTION_INFO[meta.chord.fn].name}</td><td>${escapeHtml(meta.chord.reason)}${meta.chord.tension ? '；' + meta.chord.tension : ''}${state}</td>`;
      tbody.appendChild(tr);
    });
    table.appendChild(tbody); body.appendChild(table);

    body.appendChild(el('h3', '', '翻译的规则'));
    const rules = el('table', 'table');
    rules.innerHTML = `<thead><tr><th>画面</th><th>音乐</th><th>直觉</th></tr></thead><tbody>
      <tr><td>最主要的色相</td><td>调</td><td>色环和五度圈都是圆，相邻的颜色是相邻的调</td></tr>
      <tr><td>明度与冷暖</td><td>大调 / 小调</td><td>亮的画很少是小调</td></tr>
      <tr><td>笔触的多少</td><td>速度、节奏的密度</td><td>笔触密的地方，音也密</td></tr>
      <tr><td>调色盘的每一种颜色</td><td>一件乐器</td><td>主角唱旋律，底色托低音，色块铺长音，点睛闪一下，过渡拨和弦</td></tr>
      <tr><td>读画的路</td><td>时间</td><td>涟漪、卷轴、瀑布、你画的视线、追着光走——每一段读掉同样多的颜料</td></tr>
      <tr><td>主角颜色的高低</td><td>旋律的高低</td><td>在画面上方、更亮的地方，旋律也往上走</td></tr>
      <tr><td>离整幅画基调的远近</td><td>和弦：安定 → 走远 → 想回家</td><td>像基调就是在家，偏得远就想回家</td></tr>
      <tr><td>颜色的浓淡</td><td>和弦的层数（七音、九音）</td><td>颜色越浓，和声越厚</td></tr>
      <tr><td>画面上相似的区域</td><td>相似的乐句</td><td>看起来像的地方，唱起来也像</td></tr>
    </tbody>`;
    body.appendChild(rules);
    body.appendChild(el('p', '', '先用硬规则保证在调上：第一和最后一小节回到主和弦，每四小节把和弦悬起来等下一句；所有和弦音都在调里；旋律在强拍踩和弦音，相邻两个音不超过五度。在这之上，才让画面去决定表达。同一幅画、同一条读法，永远读出同一首曲子。'));
    body.appendChild(el('p', 'fine', '这些是为创作设计的对应关系，不是颜色与声音之间唯一或客观的真理。它给你一个能听懂的起点，喜欢什么由你决定：留住的小节和亲手改的音，之后怎么换读法都不会被重写。'));

    body.appendChild(el('h3', '', '可以这样玩'));
    const play = el('dl', 'kv');
    for (const [term, text] of [
      ['画面', '「听」：点哪里，从哪里听；暂停时拖动，像拨弦一样扫过画面。「点色」：点或划，留下会响的笔迹。'],
      ['读法', '再点一次「涟漪」重选起点；「视线」是在画上画一条线；⇄ 倒着读。'],
      ['乐队', '点圆点让它休息，点名字看它住在哪里，「主」让它唱主旋律，「独」只听它。'],
      ['乐谱', '点小节选中，Shift 或拖动选一段，双击从那里听。L 留住，R 换个说法，← → 换小节，Esc 放开。'],
      ['音符', '先点「细看」。拖动改高低和先后，拖右端改长短，双击空白添一个，Delete 删掉，方向键微调。按住 Alt 可以离开调内音。'],
      ['随时', '空格播放 / 暂停，Ctrl+Z 撤销，Ctrl+Shift+Z 重做。把图片拖进来或直接粘贴，就换成你的画。'],
    ]) { play.appendChild(el('dt', '', term)); play.appendChild(el('dd', '', text)); }
    body.appendChild(play);
  });
}

// ---------- take it away ----------

export function openTake(api) {
  const S = api.state, piece = S.piece, ctx = S.ctx, name = safeName(piece.title);
  const galleryTitle = api.GALLERY.find(p => p.id === piece.image.id)?.title;
  const seconds = piece.bars.length * 4 * 60 / ctx.plan.tempo;
  let abort = null;
  show('带走', body => {
    body.appendChild(el('p', '', `《${escapeHtml(piece.title)}》· ${escapeHtml(ctx.plan.key)} · 一遍 ${formatTime(seconds)} · ${SOUND_WORLDS[piece.world].name}。带走的都是你现在听到的这一版，连同你的改动和笔迹。`));
    const card = (title, text) => {
      const node = el('div', 'take');
      node.appendChild(el('h4', '', title)); node.appendChild(el('p', '', text));
      body.appendChild(node);
      return node;
    };

    // video
    const video = card('一段会唱歌的画 · 视频', videoSupport() ? `把画面亮起来的样子和声音一起录成视频，适合发给朋友。录制要完整播放一遍（约 ${formatTime(seconds + 4)}），请保持这个页面在前台。` : '这个浏览器不支持录制视频，可以改用下面的声音或明信片。');
    if (videoSupport()) {
      const go = button('录一遍', 'act', async () => {
        if (abort) { abort.abort(); return; }
        abort = new AbortController();
        go.textContent = '停止';
        const bar = el('progress'); bar.max = 1; bar.value = 0;
        video.querySelectorAll('progress, video, .row').forEach(n => n.remove());
        video.appendChild(bar);
        api.setBusy(true);
        try {
          const result = await recordVideo(api, { onProgress: value => { bar.value = value; }, signal: abort.signal });
          const url = URL.createObjectURL(result.blob);
          const preview = el('video'); preview.controls = true; preview.playsInline = true; preview.src = url;
          const row = el('div', 'row');
          row.appendChild(button(`保存视频（${result.extension.toUpperCase()} · ${(result.blob.size / 1048576).toFixed(1)} MB）`, 'act on', () => download(result.blob, `${name}.${result.extension}`)));
          video.append(preview, row);
        } catch (error) {
          if (error.name !== 'AbortError') api.toast(error.message, { error: true });
        } finally { bar.remove(); abort = null; go.textContent = '再录一遍'; api.setBusy(false); }
      });
      video.appendChild(go);
    }

    // audio
    const audio = card('声音 · WAV', '不用任何软件就能播放，也能放进视频剪辑里。和你听到的是同一套音色与混音。');
    const row = el('div', 'row');
    const render = async (label, options) => {
      audio.querySelectorAll('audio, progress, .saved').forEach(n => n.remove());
      const bar = el('progress'); audio.appendChild(bar);
      try {
        const result = await wavBlob(piece, ctx, options);
        const url = URL.createObjectURL(result.blob);
        const player = el('audio'); player.controls = true; player.src = url;
        const saved = el('div', 'row saved');
        saved.appendChild(button(`保存${label}（${Math.round(result.duration)} 秒 · ${(result.blob.size / 1048576).toFixed(1)} MB）`, 'act on', () => download(result.blob, `${name}-${label}.wav`)));
        if (result.pianoFallback) saved.appendChild(el('p', 'fine', '钢琴采样没能加载，这份声音里的琴用了合成音色。'));
        audio.append(player, saved);
      } catch (error) { api.toast(`声音没有做好：${error.message}`, { error: true }); } finally { bar.remove(); }
    };
    row.appendChild(button('完整一遍', 'act', () => render('完整一遍', { loops: 1 })));
    row.appendChild(button('连播两遍', 'act', () => render('两遍', { loops: 2 })));
    row.appendChild(button('开头 30 秒', 'act', () => render('30秒', { seconds: 30 })));
    audio.appendChild(row);

    // midi
    const midi = card('乐谱 · MIDI', '每种颜色一条轨，拖进 GarageBand、Logic、Ableton 可以继续编。节奏在第 10 通道。');
    const stems = el('div', 'row');
    const save = (only, label) => {
      try { download(midiBytes(piece, ctx, api.timbresNow(), only), `${name}${only ? '-' + safeName(label) : ''}.mid`, 'audio/midi'); } catch (error) { api.toast(error.message, { error: true }); }
    };
    stems.appendChild(button('全部声部', 'act on', () => save(null)));
    for (const player of piece.cast) if (piece.parts[player.role]?.some(notes => notes.length)) stems.appendChild(button(player.name, 'act quiet', () => save(player.role, player.name)));
    if (piece.marks.length) stems.appendChild(button('我的笔迹', 'act quiet', () => save('marks', '笔迹')));
    midi.appendChild(stems);

    // postcard
    const post = card('明信片 · PNG', '画、它的乐队，和这首小曲独一无二的颜料条。');
    post.appendChild(button('做一张', 'act', async () => {
      try {
        const blob = await postcardBlob({ piece, ctx, element: S.element, timbres: api.timbresNow() });
        post.querySelectorAll('img, .row').forEach(n => n.remove());
        const image = el('img'); image.src = URL.createObjectURL(blob); image.alt = '明信片预览';
        image.style.cssText = 'grid-column:1/-1;width:100%;border-radius:8px;margin-top:8px';
        const saved = el('div', 'row');
        saved.appendChild(button('保存明信片', 'act on', () => download(blob, `${name}-明信片.png`)));
        post.append(image, saved);
      } catch (error) { api.toast(error.message, { error: true }); }
    }));

    // link
    const url = shareUrl(piece, galleryTitle);
    const link = card('一条链接', url ? '打开就是这一版：读法、调、每小节的改动和笔迹都在里面。链接里没有声音文件，由对方的浏览器重新读出来。' : '你自己的画只留在这台设备上，所以没法放进链接。可以发视频，或导出工程文件给对方打开。');
    if (url) link.appendChild(button('复制链接', 'act', async () => {
      history.replaceState(null, '', url);
      try { await navigator.clipboard.writeText(url); api.toast('链接复制好了。'); } catch { api.toast('没能自动复制，链接已经在地址栏里了。'); }
    }));

    const project = card('工程文件', '完整的一份：每个音符、你的改动和这幅画。可以在别的设备上用「小曲集 → 打开一个工程文件」接着改。');
    project.appendChild(button('导出', 'act', () => download(projectBlob(piece, S.src), `${name}.gradientlab.json`)));
  });
  sheet().addEventListener('close', () => abort?.abort(), { once: true });
}
