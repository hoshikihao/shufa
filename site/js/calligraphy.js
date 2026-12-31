import { needsKai, localGaps } from './kai-coverage.js';
import { decorations, decorationId, typefaces, typefaceId, imageDigest } from './work-data.js';
// 选诗与自写共用：本站字体、本机竖排、PNG 导出。
const fonts = new Map();
let fallback, localKai = false;
const slices = new Map();

function loadFallback() {
  // 样张中主字 82px、补字 65px。只调用设备已有的楷体粗体。
  if (!fallback) {
    const face = new FontFace('writer-kai', 'local("STKaitiTC-Bold"), local("Kaiti TC Bold")');
    fallback = face.load().then(font => {
      document.fonts.add(font);
      localKai = true;
    }).catch(() => {
      // 设备没有这款字体，或浏览器限制访问本机字体时，改用本站正楷切片。
    });
  }
  return fallback;
}

function loadSlice(page) {
  if (!slices.has(page)) {
    const face = new FontFace('writer-tw', `url("fonts/tw-kai-${page}.woff2")`, {
      unicodeRange: `U+${page}00-${page}FF`
    });
    slices.set(page, face.load().then(font => document.fonts.add(font)).catch(() => {
      slices.delete(page);
      throw new Error('正楷补字载入失败，请重试');
    }));
  }
  return slices.get(page);
}

function missingGlyph(ch, edition, typeface) {
  // 两款精修简体比默认字库少一个汉字。
  return (ch === '脩' && edition === 'simp' && ['ChuBanJingXiu', 'SanTieJingXiu'].includes(typeface))
    || needsKai(ch.codePointAt(0), edition);
}

async function loadMissing({ edition, typeface, title = '', author = '', text = '' }) {
  const missing = new Set();
  for (const ch of title + author + text) {
    if (missingGlyph(ch, edition, typeface)) missing.add(ch);
  }
  if (!missing.size) return;
  await loadFallback();
  // 正楷切片只收录默认小楷缺少的字，「脩」可直接用默认简体补齐。
  if (missing.delete('脩') && !localKai) await cachedPrimary('', edition);
  const pages = new Set();
  for (const ch of missing) {
    if (!localKai || localGaps.includes(ch)) pages.add((ch.codePointAt(0) >> 8).toString(16));
  }
  await Promise.all([...pages].map(loadSlice));
}

const files = new Map();
const fileName = (id, edition) => `LiuChunlin-${id || 'AI-XiaoKai'}-${edition === 'trad' ? 'Trad' : 'Simp'}-PersonalFree.ttf`;
const family = (id, edition) => id ? `writer-${id}-${edition}` : `writer-${edition}`;

export function mountTypefaces() {
  const panel = document.getElementById('typefaces');
  const input = panel.querySelector('input[type=file]');
  const note = panel.querySelector('[role=status]');
  for (const [id, name] of Object.entries(typefaces)) {
    const label = document.createElement('label'), radio = document.createElement('input');
    Object.assign(radio, { type: 'radio', name: 'typeface', className: 'sr', value: id, checked: !id });
    label.append(radio, name);
    panel.querySelector('div').append(label);
  }
  input.addEventListener('input', () => {
    for (const file of input.files) {
      if (files.has(file.name)) {
        fonts.get(file.name)?.then(font => document.fonts.delete(font), () => {});
        fonts.delete(file.name);
      }
      files.set(file.name, file);
    }
  });
  return (id, edition) => {
    panel.querySelector('summary span').textContent = typefaces[id];
    const name = fileName(id, edition);
    if (id && !files.has(name)) {
      panel.open = true;
      note.textContent = '请选择 ' + name;
      return false;
    }
    note.textContent = id ? '已选择 ' + name : '';
    return true;
  };
}

async function loadPrimary(id, edition) {
  const name = fileName(id, edition);
  let source = `url("fonts/${name}")`;
  if (id) {
    const file = files.get(name);
    if (!file) throw new Error('请在「字款」中选择对应的本机字体文件');
    source = await file.arrayBuffer();
    // 原典精修与旧版同名，避免把本站 v5.0 当作新版。
    if (id === 'AI-XiaoKai' && [
      'ff93032f7598f901f7413034bd98b52a6d7737f42bab2a4c99c42b1462189918',
      '6040fa433ea547a8eb473929adeb9974d9f294931594470834d7f09fdaf590f0'
    ].includes(await imageDigest(source))) throw new Error('这是默认小楷，请选择原典精修版');
  }
  const font = await new FontFace(family(id, edition), source).load();
  document.fonts.add(font);
  return font;
}

function cachedPrimary(id, edition) {
  const key = id ? fileName(id, edition) : edition;
  if (!fonts.has(key)) {
    const pending = loadPrimary(id, edition).catch(error => {
      if (fonts.get(key) === pending) fonts.delete(key);
      if (id && error.name === 'Error') throw error;
      throw new Error(`${edition === 'trad' ? '繁体' : '简体'}字体载入失败，请重试`);
    });
    fonts.set(key, pending);
  }
  return fonts.get(key);
}

export async function loadFont(options) {
  await Promise.all([cachedPrimary(typefaceId(options.typeface), options.edition), loadMissing(options)]);
}

export function layoutText({ text = '', title = '', author = '', rows: requestedRows, strip = true }) {
  const clean = (value) => [...(strip ? value.replace(/[\p{P}\p{S}]/gu, '') : value).replace(/\s/g, '')];
  const lines = text.split('\n').map(clean).filter((line) => line.length);
  const heading = clean(title), signature = clean(author);
  const total = lines.reduce((sum, line) => sum + line.length, 0);
  const longest = Math.max(0, ...lines.map((line) => line.length));
  const automatic = longest <= 16 ? longest : Math.min(18, Math.max(8, Math.ceil(Math.sqrt(total * 1.4))));
  const rows = Math.max(3, Math.min(40, Math.floor(Number(requestedRows) || automatic)));
  const cols = [];
  const append = (chars) => {
    for (let i = 0; i < chars.length; i += rows) cols.push(chars.slice(i, i + rows));
  };
  if (heading.length + signature.length > 0 && heading.length + signature.length + 1 <= rows) {
    cols.push([...heading, ...Array(rows - heading.length - signature.length).fill(''), ...signature]);
  } else {
    append(heading);
    append(signature);
  }
  for (const line of lines) append(line);
  return { rows, cols, hasBody: total > 0 };
}

// 调用方先等待 loadFont，避免把替代字体写进作品。
export function drawSheet(canvas, options, image) {
  const { rows, cols, hasBody } = layoutText(options);
  const row = 100, col = 120, id = decorationId(options.decoration);
  const unit = Math.min(1.12, Math.max(.65, Math.min(260 + cols.length*col, 260 + rows*row) / 1500));
  const margin = frames[id] ? 80 + Math.ceil(110 * unit) : id ? 185 : 130;
  const width = margin * 2 + Math.max(1, cols.length) * col, height = margin * 2 + rows * row;
  // 限制画布边长，长文在手机上也能导出；正文全部保留。
  const scale = Math.min(1, 4096 / width, 4096 / height);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  drawPaper(ctx, id, image, width, height, unit);
  if (options.style === 'zhalan') {
    ctx.strokeStyle = 'rgba(60,42,30,.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(margin, margin - 30, width - margin * 2, height - margin * 2 + 60);
    ctx.beginPath();
    for (let i = 1; i < cols.length; i++) {
      const x = margin + i * col;
      ctx.moveTo(x, margin - 30);
      ctx.lineTo(x, height - margin + 30);
    }
    ctx.stroke();
  }
  ctx.fillStyle = '#1c1a17';
  const primary = `82px "${family(typefaceId(options.typeface), options.edition)}"`;
  ctx.font = primary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  cols.forEach((chars, i) => chars.forEach((ch, j) => {
    if (!ch) return;
    // 浏览器自动回退会沿用主字体的基线，显式切换让补字在格内居中。
    const missing = missingGlyph(ch, options.edition, options.typeface);
    if (missing) {
      if (localKai && !localGaps.includes(ch)) ctx.font = '65px writer-kai';
      else ctx.font = ch === '脩' ? '82px writer-simp' : '66px writer-tw';
    }
    ctx.fillText(ch, width - margin - col * (i + 0.5), margin + row * (j + 0.5));
    if (missing) ctx.font = primary;
  }));
  return { rows, cols, hasBody };
}

export function exportPng(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('图片导出失败，请缩短正文后重试'));
  }, 'image/png'));
}

const frames = { meander: '#98553f', ruyi: '#55746d', ice: '#736951' };
const paintings = new Map();

export function loadPainting(id) {
  if (!decorationId(id) || frames[id]) return;
  if (!paintings.has(id)) {
    const image = new Image();
    image.src = new URL('../assets/' + id + '.webp', import.meta.url);
    paintings.set(id, image.decode().then(() => image).catch(() => {
      paintings.delete(id);
      throw new Error(decorations[id] + '笺饰载入失败，请重试');
    }));
  }
  return paintings.get(id);
}

function drawFrame(ctx, id, width, height, unit) {
  ctx.scale(unit, unit);
  const w = width / unit, h = height / unit;
  ctx.strokeStyle = frames[id];
  function line(path, weight) {
    ctx.lineWidth = weight;
    ctx.stroke(new Path2D(path));
  }
  function rect(d, weight) {
    ctx.lineWidth = weight;
    ctx.strokeRect(d, d, w - 2*d, h - 2*d);
  }
  if (id === 'ruyi') {
    rect(50, 2); rect(61, 4); rect(106, 1.8);
    for (const x of [0,w]) for (const y of [0,h]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(x ? -1 : 1, y ? -1 : 1);
      line('M60 294V190q0-40 31-40c29 0 27 33 8 33q-14 0-10-12 M294 60H190q-40 0-40 31c0 29 33 27 33 8q0-14-12-10 M62 62Q71 90 104 95C127 65 153 103 132 122Q124 136 126 143Q104 136 95 125C85 115 85 105 95 98Z', 4);
      line('M82 82Q104 102 113 113M60 247Q99 229 100 200M247 60Q229 99 200 100', 2);
      ctx.restore();
    }
    return;
  }
  if (id === 'meander') {
    rect(47, 2); rect(55, 4); rect(104, 2);
  } else {
    rect(44, 2); rect(52, 4); rect(110, 3); rect(118, 1.5);
  }
  // 沿四边分别铺排，转角和线宽不随长宽比拉伸。
  for (const edge of [w,h,w,h]) {
    const length = edge - 160;
    if (id === 'meander') {
      const count = Math.round(length / 60), step = length / count;
      ctx.save();
      ctx.translate(80, 95);
      ctx.scale(step / 60, 1);
      for (let i = 0; i < count; i++) line('M' + i*60 + ' 0h49v-30h-38v20h27v-10h-16', 4);
      ctx.restore();
    } else {
      let seed = 713 + Math.round(length);
      const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      line('M52 52L80 80L110 110', 2.6);
      ctx.beginPath();
      ctx.moveTo(80, 80);
      for (let x = 80, k = 0; edge - 80 - x >= 85; k++) {
        x += Math.round(29 + random()*35);
        const y = 67 + Math.floor(random()*25);
        ctx.lineTo(x, y);
        ctx.lineTo(x + Math.round((random()-.5)*44), k%2 ? 52 : 110);
        ctx.moveTo(x, y);
      }
      ctx.lineTo(edge - 80, 80);
      ctx.lineWidth = 2.7;
      ctx.stroke();
    }
    ctx.translate(edge, 0);
    ctx.rotate(Math.PI / 2);
  }
}

function drawPainting(ctx, id, image, width, height) {
  const size = Math.min(width, height * 1.04, 1900);
  const plum = id === 'plum', bamboo = id === 'bamboo', mountains = id === 'mountains';
  const w = mountains ? width : size * (plum ? .45 : bamboo ? .33 : .32);
  const h = Math.min(height * .56, 660, w * image.height / image.width);
  const x = mountains ? 0 : plum ? width - w + .01*size : size * (bamboo ? -.02 : .008);
  const y = plum ? -.007*size : height - h + size * (mountains ? .02 : bamboo ? .01 : 0);
  ctx.translate(x, y);
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = plum ? .84 : 1;
  ctx.drawImage(image, 0, 0, w, h);
  // 用纸色渐淡原画，最后再落墨。
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const fade = mountains ? ctx.createLinearGradient(0,h,0,0) : plum ? ctx.createLinearGradient(0,0,0,h)
    : bamboo ? ctx.createLinearGradient(0,h*.4,w,h*.52) : ctx.createLinearGradient(0,h*.75,w,h*.44);
  const stops = mountains ? [[.31,0],[.49,.6],[.63,1]] : plum ? [[.31,0],[.58,.8]]
    : bamboo ? [[.23,0],[.48,.73],[1,.87]] : [[.21,0],[.42,.67],[1,.8]];
  for (const [offset, alpha] of stops) fade.addColorStop(offset, 'rgba(246,241,228,' + alpha + ')');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, w, h);
}

function drawPaper(ctx, id, image, width, height, unit) {
  ctx.save();
  ctx.fillStyle = '#f6f1e4';
  ctx.fillRect(0, 0, width, height);
  if (frames[id]) drawFrame(ctx, id, width, height, unit);
  else if (id) drawPainting(ctx, id, image, width, height);
  ctx.restore();
}

export function mountDecorations() {
  const group = document.getElementById('decorations');
  for (const [id, name] of Object.entries(decorations)) {
    const label = document.createElement('label'), radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'decoration';
    radio.className = 'sr';
    radio.value = id;
    radio.checked = !id;
    const sample = document.createElement('canvas');
    sample.width = 300;
    sample.height = 210;
    sample.setAttribute('aria-hidden', 'true');
    label.append(radio, sample, name);
    group.append(label);
    // 缩略图只取水墨所在的角，手机上也能看清花叶。
    const paint = image => {
      const ctx = sample.getContext('2d');
      if (!image) return drawPaper(ctx, id, image, 300, 210, .32);
      const size = id === 'mountains' ? 540 : 740;
      if (id === 'plum') ctx.translate(300 - size, 0);
      else ctx.translate(0, 210 - size);
      drawPaper(ctx, id, image, size, size, 1);
    };
    Promise.resolve(loadPainting(id)).then(paint).catch(() => { label.title = '预览载入失败，选择后重试'; });
  }
}
