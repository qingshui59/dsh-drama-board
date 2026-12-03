import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createApp, PREFIX } from '../host/app.js'

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

async function close(server) {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
}

test('engine image and voice tests save playable assets without a project', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-engine-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64')
  const audio = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32)])
  const calls = []
  const provider = http.createServer(async (req, res) => {
    for await (const chunk of req) { /* consume the generation request */ }
    calls.push(req.url)
    if (req.url === '/v1/images/generations') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }))
    } else if (req.url === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' })
      res.end(audio)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  const providerUrl = await listen(provider)
  t.after(() => close(provider))
  await fs.writeFile(path.join(root, 'settings.json'), JSON.stringify({
    image: { vendor: 'custom', model: 'test-image', baseUrl: `${providerUrl}/v1` },
    tts: { vendor: 'custom', model: 'test-voice', baseUrl: `${providerUrl}/v1` },
  }))
  const app = createApp({ root })
  const server = http.createServer(app.handle)
  const base = `${await listen(server)}${PREFIX}`
  t.after(async () => { app.dispose(); await close(server) })

  for (const [capability, expected, mime] of [
    ['image', image, 'image/png'], ['tts', audio, 'audio/mpeg'],
  ]) {
    await t.test(capability, async () => {
      const response = await fetch(`${base}/settings/test`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ capability }),
      })
      const payload = await response.json()
      assert.equal(response.status, 200, JSON.stringify(payload))
      assert.equal(payload.ok, true)
      const { asset } = payload
      // The browser accepts only IDs beginning with a letter or digit.
      assert.match(asset.pid, /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/)
      const saved = await fetch(`${base}/media/${asset.pid}/${asset.file}`)
      assert.equal(saved.status, 200)
      assert.equal(saved.headers.get('content-type'), mime)
      assert.deepEqual(Buffer.from(await saved.arrayBuffer()), expected)
      const index = JSON.parse(await fs.readFile(path.join(root, 'media', asset.pid, 'index.json'), 'utf8'))
      assert.ok(index.some((item) => item.file === asset.file))
    })
  }
  assert.deepEqual(calls, ['/v1/images/generations', '/v1/audio/speech'])
  await assert.rejects(fs.access(app.stateFile), { code: 'ENOENT' })
})
