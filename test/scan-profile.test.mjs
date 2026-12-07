import assert from 'node:assert/strict'
import test from 'node:test'
import { pagesForPreset } from '../src/scan-profile.mjs'

test('quick preset uses requested or configured pages', () => {
  const config = { pages: ['/about', '/catalog'], crawl: { enabled: false } }
  assert.deepEqual(
    pagesForPreset({ preset: 'quick', requestedPages: ['/chosen'], config }),
    { pages: ['/chosen'], discover: false, seeds: [] },
  )
  assert.deepEqual(
    pagesForPreset({ preset: 'quick', requestedPages: [], config }),
    { pages: ['/about', '/catalog'], discover: false, seeds: [] },
  )
})

test('quick preset scans the implicit entry only', () => {
  const config = { pages: ['/entry'], crawl: { enabled: true } }
  assert.deepEqual(
    pagesForPreset({ preset: 'quick', requestedPages: [], config }),
    { pages: ['/entry'], discover: false, seeds: [] },
  )
})

test('default preset preserves current discovery behavior', () => {
  assert.deepEqual(
    pagesForPreset({ preset: 'default', requestedPages: [], config: { pages: ['/entry'], crawl: { enabled: true } } }),
    { pages: ['/entry'], discover: true, seeds: ['/entry'] },
  )
  assert.deepEqual(
    pagesForPreset({ preset: 'default', requestedPages: ['/manual'], config: { pages: ['/entry'], crawl: { enabled: true } } }),
    { pages: ['/manual'], discover: false, seeds: [] },
  )
  assert.deepEqual(
    pagesForPreset({ preset: 'default', requestedPages: [], config: { pages: ['/a', '/b'], crawl: { enabled: false } } }),
    { pages: ['/a', '/b'], discover: false, seeds: [] },
  )
  assert.deepEqual(
    pagesForPreset({ preset: 'default', requestedPages: [], config: { pages: ['/a', '/b'], crawl: { enabled: true } } }),
    { pages: ['/a'], discover: true, seeds: ['/a'] },
  )
})

test('deep preset uses requested or configured seeds', () => {
  const config = { pages: ['/a', '/b'], crawl: { enabled: false } }
  assert.deepEqual(
    pagesForPreset({ preset: 'deep', requestedPages: ['/x', '/y'], config }),
    { pages: ['/x', '/y'], discover: true, seeds: ['/x', '/y'] },
  )
  assert.deepEqual(
    pagesForPreset({ preset: 'deep', requestedPages: [], config }),
    { pages: ['/a', '/b'], discover: true, seeds: ['/a', '/b'] },
  )
})
