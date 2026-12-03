import { BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

export interface StoryCard { image: string; shot: string; file: string; frame: number }
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

export async function writeStoryboard(directory: string, scene: string, cards: StoryCard[], output: string, signal: AbortSignal) {
  const pages: string[] = []
  for (let i = 0; i < cards.length; i += 2) {
    const panels = cards.slice(i, i+2).map(c => '<article><img src="'+c.image+'"><header><b>'+escapeHtml(c.shot)+'</b><span>Кадр '+c.frame+'</span></header><small>'+escapeHtml(c.file)+'</small></article>').join('')
    pages.push('<section><h1>'+escapeHtml(scene)+'</h1>'+panels+'<footer>PreviewV · Раскадровка<span>'+ (pages.length+1)+' / '+Math.ceil(cards.length/2)+'</span></footer></section>')
  }
  const html = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\'; style-src \'unsafe-inline\'"><style>'+
    '@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;color:#182927;font:12pt Arial,sans-serif}section{position:relative;height:296mm;padding:12mm 15mm;break-after:page}section:last-child{break-after:auto}h1{font-size:18pt;margin:0 0 6mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}article{margin-bottom:6mm}img{display:block;width:100%;height:97mm;object-fit:contain;background:#171918}header,footer{display:flex;justify-content:space-between;gap:8px}header{margin:2mm 0 1mm}b,small{overflow-wrap:anywhere}small{display:block;color:#46514f;font-size:9pt}footer{position:absolute;bottom:8mm;left:15mm;right:15mm;font-size:9pt;color:#475b58;border-top:1px solid #becac7;padding-top:2mm}</style><body>'+pages.join('')+'</body></html>'
  const file = join(directory,'storyboard.html')
  await fs.writeFile(file,html)
  signal.throwIfAborted()
  const window = new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,javascript:false}})
  const destroy = () => { if (!window.isDestroyed()) window.destroy() }
  signal.addEventListener('abort',destroy,{once:true})
  try {
    await window.loadFile(file)
    const pdf = await window.webContents.printToPDF({printBackground:true,preferCSSPageSize:true})
    signal.throwIfAborted()
    await fs.writeFile(output,pdf)
  } finally { signal.removeEventListener('abort',destroy); destroy() }
}
