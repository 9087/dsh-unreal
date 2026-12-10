/** Unit tests for the host path helpers. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isAbsolutePath, lastSegment, trimTrailingSeparators } from '../src/paths.ts'

describe('isAbsolutePath', () => {
  it('accepts drive, UNC and posix roots', () => {
    assert.equal(isAbsolutePath('C:\\Projects\\Petridish'), true)
    assert.equal(isAbsolutePath('c:/Projects/Petridish'), true)
    assert.equal(isAbsolutePath('\\\\server\\share\\x'), true)
    assert.equal(isAbsolutePath('/usr/local'), true)
  })

  it('rejects engine-relative paths', () => {
    assert.equal(isAbsolutePath('../../../../../../PROJECTS/Petridish'), false)
    assert.equal(isAbsolutePath('Foo/Bar'), false)
  })
})

describe('trimTrailingSeparators', () => {
  it('drops trailing separators but keeps roots', () => {
    assert.equal(trimTrailingSeparators('C:\\Projects\\Petridish\\'), 'C:\\Projects\\Petridish')
    assert.equal(trimTrailingSeparators('C:/Projects/Petridish//'), 'C:/Projects/Petridish')
    assert.equal(trimTrailingSeparators('/'), '/')
  })
})

describe('lastSegment', () => {
  it('returns the final name of either separator style', () => {
    assert.equal(lastSegment('C:\\Projects\\Petridish\\'), 'Petridish')
    assert.equal(lastSegment('C:/Projects/Petridish'), 'Petridish')
    assert.equal(lastSegment(''), '')
  })
})
