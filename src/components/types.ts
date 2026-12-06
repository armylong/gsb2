import type { ValidationCode } from '../number-engine'

/** DecimalInput 向父表单广播的校验状态 */
export interface InputStatePayload {
  name: string
  code: ValidationCode | 'incomplete' | 'invalid' | 'ambiguous' | 'empty'
  message: string
  valid: boolean
}
