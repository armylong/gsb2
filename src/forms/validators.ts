/** 通用校验器：返回错误文案，null 表示通过。value 用 any 以兼容各类控件值。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Validator<T = any> = (value: any, form: T) => string | null

export function required(message = '此项为必填项'): Validator {
  return (value) => {
    if (value === undefined || value === null) return message
    if (typeof value === 'string' && value.trim() === '') return message
    if (Array.isArray(value) && value.length === 0) return message
    if (typeof value === 'boolean' && value === false) return message
    return null
  }
}

export function minLength(n: number, message?: string): Validator {
  return (value) =>
    typeof value === 'string' && value.trim().length < n
      ? message ?? `至少需要 ${n} 个字符`
      : null
}

export function maxLength(n: number, message?: string): Validator {
  return (value) =>
    typeof value === 'string' && value.trim().length > n
      ? message ?? `最多 ${n} 个字符`
      : null
}

export function pattern(re: RegExp, message: string): Validator {
  return (value) =>
    typeof value === 'string' && value.length > 0 && !re.test(value) ? message : null
}

export const phoneCN = (message = '请输入正确的 11 位手机号'): Validator =>
  pattern(/^1[3-9]\d{9}$/, message)

export const emailFormat = (message = '请输入正确的邮箱地址，例如 name@example.com'): Validator =>
  pattern(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, message)
