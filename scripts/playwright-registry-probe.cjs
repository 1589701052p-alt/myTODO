const assert = require('node:assert/strict')
const { existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { registry } = require('playwright-core/lib/coreBundle').registry

const ffmpeg = registry.findExecutable('ffmpeg')
const supportDirectory = resolve(process.env.PLAYWRIGHT_BROWSERS_PATH)
assert.equal(ffmpeg.directory, join(supportDirectory, `ffmpeg-${ffmpeg.revision}`))
assert.ok(ffmpeg.executablePath() && existsSync(ffmpeg.executablePath()), 'FFmpeg must exist in the fresh support directory')
console.log(`Registry selected FFmpeg before test load: ${ffmpeg.executablePath()}`)
