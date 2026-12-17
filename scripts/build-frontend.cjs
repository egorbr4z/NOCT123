const fs = require('node:fs');
const dist = 'frontend/';
const read = file => fs.readFileSync(dist + file, 'utf8').replace(/\r/g, '');
const artwork = {};
for (const name of fs.readdirSync(dist + 'assets').filter(name => name.endsWith('.webp'))) {
  const data = fs.readFileSync(dist + 'assets/' + name);
  if (data.toString('ascii', 8, 12) !== 'WEBP') throw new Error(name);
  artwork[name.slice(0, -5)] = 'data:image/webp;base64,' + data.toString('base64');
}
const embedded = read('app.js').replace(/const officialArtwork = .*?;/, () =>
  'const artwork = ' + JSON.stringify(artwork) + ';\nconst officialArtwork = slug => artwork[slug];');
new (require('node:vm').Script)(embedded);
const html = read('index.html')
  .replace(/<link rel="stylesheet" href="(noct-tokens\.css|noct-ui\.css|style\.css)">/g,
    (_link, file) => '<style>\n' + read(file) + '</style>')
  .replace('  <script src="app.js" defer></script>\n', '')
  .replace('</body>', () => '<script>\n' + embedded + '</script>\n</body>');
if (Object.keys(artwork).length !== 8 || html.includes('assets/')) throw new Error('Missing artwork');
fs.writeFileSync('NOCT.html', html);
