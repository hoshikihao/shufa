// 选诗与自写共用：本站字体、本机竖排、PNG 导出。
const fonts = new Map();

export function loadFont(edition) {
  if (!fonts.has(edition)) {
    const variant = edition === 'trad' ? 'Trad' : 'Simp';
    const face = new FontFace(`writer-${edition}`, `url("fonts/LiuChunlin-AI-XiaoKai-${variant}-PersonalFree.ttf")`);
    const pending = face.load().then((font) => {
      document.fonts.add(font);
      return font;
    }).catch(() => {
      fonts.delete(edition);
      throw new Error(`${edition === 'trad' ? '繁体' : '简体'}字体载入失败，请重试`);
    });
    fonts.set(edition, pending);
  }
  return fonts.get(edition);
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
export function drawSheet(canvas, options) {
  const { rows, cols, hasBody } = layoutText(options);
  const row = 100, col = 120, margin = 130;
  const width = margin * 2 + Math.max(1, cols.length) * col, height = margin * 2 + rows * row;
  // 限制画布边长，长文在手机上也能导出；正文全部保留。
  const scale = Math.min(1, 4096 / width, 4096 / height);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#f6f1e4';
  ctx.fillRect(0, 0, width, height);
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
  ctx.font = `82px "writer-${options.edition}"`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  cols.forEach((chars, i) => chars.forEach((ch, j) => {
    if (ch) ctx.fillText(ch, width - margin - col * (i + 0.5), margin + row * (j + 0.5));
  }));
  return { rows, cols, hasBody };
}

export function exportPng(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('图片导出失败，请缩短正文后重试'));
  }, 'image/png'));
}
