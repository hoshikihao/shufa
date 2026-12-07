// 自写诗文：按需载入本站原版字体，在浏览器竖排并导出 PNG。
const $ = (id) => document.getElementById(id);
const canvas = $('sheet'), ctx = canvas.getContext('2d');
const status = $('status'), download = $('download'), retry = $('retry');
const fonts = new Map(), errors = new Map();
const value = (name) => document.querySelector(`input[name=${name}]:checked`).value;
const label = (edition) => edition === 'trad' ? '繁体' : '简体';

function loadFont(edition) {
  if (fonts.has(edition)) return;
  errors.delete(edition);
  const variant = edition === 'trad' ? 'Trad' : 'Simp';
  const face = new FontFace(`writer-${edition}`, `url("fonts/LiuChunlin-AI-XiaoKai-${variant}-PersonalFree.ttf")`);
  fonts.set(edition, face);
  const pending = face.load().then((font) => {
    document.fonts.add(font);
    return font;
  }).catch(() => {
    fonts.delete(edition);
    errors.set(edition, `${label(edition)}字体载入失败，请重试`);
  }).finally(draw);
  draw();
  return pending;
}

function layout() {
  const clean = (text) => [...($('strip').checked ? text.replace(/[\p{P}\p{S}]/gu, '') : text).replace(/\s/g, '')];
  const lines = $('text').value.split('\n').map(clean).filter((line) => line.length);
  const title = clean($('title').value), author = clean($('author').value);
  const total = lines.reduce((sum, line) => sum + line.length, 0);
  const longest = Math.max(0, ...lines.map((line) => line.length));
  const automatic = longest <= 16 ? longest : Math.min(18, Math.max(8, Math.ceil(Math.sqrt(total * 1.4))));
  const rows = Math.max(3, Math.min(40, Math.floor(Number($('rows').value) || automatic)));
  const cols = [];
  const append = (chars) => {
    for (let i = 0; i < chars.length; i += rows) cols.push(chars.slice(i, i + rows));
  };
  if (title.length + author.length > 0 && title.length + author.length + 1 <= rows) {
    cols.push([...title, ...Array(rows - title.length - author.length).fill(''), ...author]);
  } else {
    append(title);
    append(author);
  }
  for (const line of lines) append(line);
  return { rows, cols, hasBody: total > 0 };
}

function draw() {
  const edition = value('edition'), { rows, cols, hasBody } = layout();
  const row = 100, col = 120, margin = 130;
  const width = margin * 2 + Math.max(1, cols.length) * col, height = margin * 2 + rows * row;
  // 限制画布边长与像素总量，长文在手机上也能导出。
  const scale = Math.min(1, 4096 / width, 4096 / height);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  ctx.scale(scale, scale);
  ctx.fillStyle = '#f6f1e4';
  ctx.fillRect(0, 0, width, height);
  if (value('style') === 'zhalan') {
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
  const loaded = fonts.get(edition)?.status === 'loaded';
  if (loaded) {
    ctx.fillStyle = '#1c1a17';
    ctx.font = `82px "writer-${edition}"`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    cols.forEach((chars, i) => chars.forEach((ch, j) => {
      if (ch) ctx.fillText(ch, width - margin - col * (i + 0.5), margin + row * (j + 0.5));
    }));
  }
  download.disabled = !loaded || !hasBody;
  retry.hidden = !errors.has(edition);
  status.textContent = errors.get(edition) || (!loaded ? `正在载入${label(edition)}字体，首次打开请稍候……` : !hasBody ? '写下正文后即可下载' : '');
  canvas.setAttribute('aria-label', `自写诗文预览：${$('title').value || '无题'}`);
}

download.addEventListener('click', () => {
  if (download.disabled) return;
  download.disabled = true;
  canvas.toBlob((blob) => {
    if (!blob) {
      draw();
      status.textContent = '图片导出失败，请缩短正文后重试';
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${($('title').value.trim() || '自写').replace(/[\\/:*?"<>|]/g, '')}_星树书房.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    draw();
  }, 'image/png');
});

for (const input of document.querySelectorAll('input, textarea')) input.addEventListener('input', () => {
  if (input.name === 'edition') loadFont(value('edition'));
  draw();
});
retry.addEventListener('click', () => loadFont(value('edition')));
loadFont(value('edition'));
