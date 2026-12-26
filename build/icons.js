const fs = require('node:fs')
const sharp = require('sharp')
const { execFileSync } = require('node:child_process')
async function main() {
  const crest = fs
    .readFileSync('renderer/assets/crest.svg', 'utf8')
    .replace('<svg ', '<svg x="115" y="79" width="794" height="866" ')
  const svg =
    '<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg"><rect x="30" y="30" width="964" height="964" rx="222" fill="#101615" stroke="#b59866" stroke-width="18"/>' +
    crest +
    '</svg>'
  await sharp(Buffer.from(svg)).png().toFile('build/icon.png')
  const dir = '.local/bellorn.iconset'
  fs.mkdirSync(dir, { recursive: true })
  for (const size of [16, 32, 128, 256, 512])
    for (const scale of [1, 2]) {
      await sharp('build/icon.png')
        .resize(size * scale)
        .toFile(dir + '/icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png')
    }
  execFileSync('iconutil', ['-c', 'icns', dir, '-o', 'build/icon.icns'])
}
main()
