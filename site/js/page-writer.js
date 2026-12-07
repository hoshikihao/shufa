// 自写诗文：使用共用排版，文字和图片只留在访问者浏览器。
import { loadFont, drawSheet, exportPng } from './calligraphy.js';

const $ = (id) => document.getElementById(id);
const canvas = $('sheet');
const status = $('status'), download = $('download'), retry = $('retry');
const value = (name) => document.querySelector(`input[name=${name}]:checked`).value;
let revision = 0;

async function draw() {
  const current = ++revision, edition = value('edition');
  download.disabled = true;
  retry.hidden = true;
  status.textContent = `正在载入${edition === 'trad' ? '繁体' : '简体'}字体，首次打开请稍候……`;
  try {
    await loadFont(edition);
    // 快速切换时只画最后一次选择，旧字体加载不覆盖新预览。
    if (current !== revision) return;
    const { hasBody } = drawSheet(canvas, {
      text: $('text').value, title: $('title').value, author: $('author').value,
      rows: $('rows').value, strip: $('strip').checked, edition, style: value('style')
    });
    download.disabled = !hasBody;
    status.textContent = hasBody ? '' : '写下正文后即可下载';
    canvas.setAttribute('aria-label', `自写诗文预览：${$('title').value || '无题'}`);
  } catch (err) {
    if (current !== revision) return;
    status.textContent = err.message;
    retry.hidden = false;
  }
}

download.addEventListener('click', async () => {
  if (download.disabled) return;
  download.disabled = true;
  try {
    const blob = await exportPng(canvas);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${($('title').value.trim() || '自写').replace(/[\\/:*?"<>|]/g, '')}_星树书房.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    draw();
  } catch (err) {
    download.disabled = false;
    status.textContent = err.message;
  }
});

for (const input of document.querySelectorAll('input, textarea')) input.addEventListener('input', draw);
retry.addEventListener('click', draw);
draw();
