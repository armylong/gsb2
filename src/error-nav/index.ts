/**
 * error-nav 复用包入口：把这套「错误摘要 + 稳定锚点定位」搬到别的表单时，
 * 只需要：
 *   1. createErrorHub() 每个表单一个实例，挂到表单根元素；
 *   2. 字段控件加 data-field-key="<稳定身份>"，必要时 hub.registerAnchor(...)
 *      注册步骤切换 / 折叠展开钩子；
 *   3. 用 FormErrorController 接你的 validate(state) 与 buildAsyncTasks(state)；
 *   4. 模板里放 <ErrorSummary :hub>、每个字段下 <FieldError> 与
 *      <NextIssueButton>，输入事件里调 controller.notifyChange(key)。
 */
export { ErrorHub, createErrorHub } from './ErrorHub'
export { AsyncGate, delay } from './AsyncGate'
export { FormErrorController } from './FormErrorController'
export type { AsyncTaskSpec, IssueDraft, FormErrorControllerOptions } from './FormErrorController'
export { ERROR_HUB_KEY, fieldDomId } from './types'
export type { Issue, FieldAnchor, LocateResult, StepNavigator, IssueSource } from './types'
