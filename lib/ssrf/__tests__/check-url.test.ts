import { describe, it, expect } from 'vitest'
import { isSafeUrl } from '@/lib/ssrf/check-url'

describe('isSafeUrl', () => {
  it('allows valid https URL', () => {
    expect(isSafeUrl('https://example.com/image.png')).toBe(true)
  })
  it('allows valid http URL', () => {
    expect(isSafeUrl('http://example.com/image.png')).toBe(true)
  })
  it('blocks localhost', () => {
    expect(isSafeUrl('http://localhost/image.png')).toBe(false)
  })
  it('blocks 127.0.0.1', () => {
    expect(isSafeUrl('http://127.0.0.1/image.png')).toBe(false)
  })
  it('blocks 192.168.x.x', () => {
    expect(isSafeUrl('http://192.168.1.1/image.png')).toBe(false)
  })
  it('blocks 10.x.x.x', () => {
    expect(isSafeUrl('http://10.0.0.1/image.png')).toBe(false)
  })
  it('blocks 172.16.x.x', () => {
    expect(isSafeUrl('http://172.16.0.1/image.png')).toBe(false)
  })
  it('blocks 0.0.0.0', () => {
    expect(isSafeUrl('http://0.0.0.0/image.png')).toBe(false)
  })
  it('blocks non-http schemes', () => {
    expect(isSafeUrl('ftp://example.com/image.png')).toBe(false)
  })
  it('blocks malformed URL', () => {
    expect(isSafeUrl('not-a-url')).toBe(false)
  })
  it('blocks octal IP 0177.0.0.1', () => {
    expect(isSafeUrl('http://0177.0.0.1/image.png')).toBe(false)
  })
  it('blocks hex IP 0x7f000001', () => {
    expect(isSafeUrl('http://0x7f000001/image.png')).toBe(false)
  })
  it('blocks decimal integer IP 2130706433', () => {
    expect(isSafeUrl('http://2130706433/image.png')).toBe(false)
  })
})
