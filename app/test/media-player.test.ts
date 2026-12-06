import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatMediaTime, isWebmUrl, mediaTitleFromUrl } from '../src/renderer/src/mediaPlayer.ts'

test('formatMediaTime handles normal, long, and non-finite durations', () => {
  assert.equal(formatMediaTime(0), '0:00')
  assert.equal(formatMediaTime(2.9), '0:02')
  assert.equal(formatMediaTime(65), '1:05')
  assert.equal(formatMediaTime(3661), '1:01:01')
  assert.equal(formatMediaTime(Number.NaN), '0:00')
  assert.equal(formatMediaTime(Number.POSITIVE_INFINITY), '0:00')
  assert.equal(formatMediaTime(-5), '0:00')
})

test('isWebmUrl matches .webm ignoring query and hash', () => {
  assert.equal(isWebmUrl('bedrock-file://vault/%D0%97%D0%B0%D0%BF%D0%B8%D1%81%D1%8C.webm'), true)
  assert.equal(isWebmUrl('bedrock-file://vault/clip.WEBM?v=1#t=2'), true)
  assert.equal(isWebmUrl('bedrock-file://vault/clip.mp4'), false)
  assert.equal(isWebmUrl('bedrock-file://vault/voice.mp3'), false)
})

test('mediaTitleFromUrl decodes basename without extension', () => {
  assert.equal(
    mediaTitleFromUrl('bedrock-file://vault/Notes/%D0%97%D0%B0%D0%BF%D0%B8%D1%81%D1%8C%202026-12-06.webm'),
    'Запись 2026-12-06',
  )
  assert.equal(mediaTitleFromUrl('bedrock-file://vault/clip.mp4#t=10'), 'clip')
  assert.equal(mediaTitleFromUrl('bedrock-file://vault/bad%E0%A4%A.mp3'), 'bad%E0%A4%A')
})
