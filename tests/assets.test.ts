import { describe, expect, it } from 'vitest'
import { MAIL_CSS } from '@/styles/mailStyles'

describe('mail css asset', () => {
  it('?raw 导入取到完整样式文本', () => {
    expect(MAIL_CSS).toContain('.mail-body')
    expect(MAIL_CSS).toContain('.mail-button')
  })
})
